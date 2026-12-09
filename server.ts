import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { createApiApp, ensureAppInitialized } from './server/app.ts';
import { closeDatabase } from './server/db.ts';
import { setupWebSocket } from './server/realtime.ts';
import { runAutoAbsenceJob } from './server/pointsAndAttendance.ts';
import { runScheduledTelegramCron } from './server/telegram.ts';
import {
  disconnectWhatsApp,
  startWhatsAppScheduler,
  stopWhatsAppScheduler,
} from './server/whatsapp.ts';

async function bootstrap() {
  await ensureAppInitialized();
  startWhatsAppScheduler(async () => {
    await runAutoAbsenceJob({ forceRun: false });
    await runScheduledTelegramCron().catch(() => undefined);
  });
  const app = createApiApp();

  const server = http.createServer(app);
  setupWebSocket(server);

  const isProd =
    process.env.NODE_ENV === 'production' &&
    fs.existsSync(path.resolve(process.cwd(), 'dist/index.html'));

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        maxAge: '7d',
        setHeaders: (res, filePath) => {
          const baseName = path.basename(filePath);
          if (
            baseName === 'sw.js' ||
            baseName === 'registerSW.js' ||
            baseName === 'manifest.webmanifest' ||
            baseName === 'index.html' ||
            /^workbox-.*\.js$/i.test(baseName)
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(`Dar Al-Quran dedicated server listening on http://0.0.0.0:${port}`);
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down cleanly...`);
    stopWhatsAppScheduler();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 4000);
    });
    await disconnectWhatsApp(false).catch(() => undefined);
    await closeDatabase().catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void gracefulShutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void gracefulShutdown('SIGINT');
  });
}

bootstrap().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
