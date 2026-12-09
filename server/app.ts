import 'dotenv/config';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { initDatabase } from './db.ts';
import { registerRoutes } from './routes.ts';
import { runAutoAbsenceJob } from './pointsAndAttendance.ts';
import { runDueWhatsAppJobs } from './whatsapp.ts';
import { runScheduledTelegramCron } from './telegram.ts';

let initPromise: Promise<void> | null = null;
let cachedApp: Express | null = null;
let lastAutoCheckAt = 0;

export function ensureAppInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = initDatabase().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export function createApiApp(): Express {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '10mb' }));

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      status: 'healthy',
      runtime: process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME ? 'serverless' : 'dedicated',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.use((_req, _res, next) => {
    ensureAppInitialized().then(() => next(), next);
  });

  const isServerless = Boolean(
    process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME
  );
  if (isServerless) {
    app.use((req, _res, next) => {
      if (req.path === '/api/cron/run' || req.path === '/api/admin/whatsapp/cron-tick' || req.path === '/api/telegram/webhook') {
        next();
        return;
      }
      const now = Date.now();
      if (now - lastAutoCheckAt >= 60_000) {
        lastAutoCheckAt = now;
        const jobPromise = Promise.allSettled([
          runAutoAbsenceJob({ forceRun: false }),
          runDueWhatsAppJobs(),
          runScheduledTelegramCron(),
        ]);
        try {
          const ctxSymbol = Symbol.for('@vercel/request-context');
          const vercelCtx = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } }>)[ctxSymbol]?.get?.();
          vercelCtx?.waitUntil?.(jobPromise);
        } catch {
          // Fallback silently if request context waitUntil is unavailable
        }
      }
      next();
    });
  }

  registerRoutes(app);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled API error:', err);
    if (!res.headersSent) {
      res.status(500).json({
        error: 'حدث خطأ غير متوقع في الخادم. يرجى المحاولة مرة أخرى.',
      });
    }
  });

  return app;
}

export function getApiApp(): Express {
  if (!cachedApp) {
    cachedApp = createApiApp();
  }
  return cachedApp;
}
