import type { Express, Request, Response, NextFunction, RequestHandler } from 'express';
import crypto from 'node:crypto';
import {
  db,
  getActivePostgresEnvName,
  getDatabaseHealthStatus,
  isPersistentStorageReady,
  isPostgresMode,
  isServerlessRuntime,
  logAudit,
  logTechnical,
} from './db.ts';
import {
  generateOpaqueToken,
  getAcademyDateString,
  hashSecret,
  hashToken,
  normalizeArabicName,
  normalizePhone,
  signSessionToken,
  verifySecret,
  verifySessionToken,
} from './security.ts';
import {
  createNotification,
  getStudentPointsSummary,
  markStudentAttendance,
  runAutoAbsenceJob,
} from './pointsAndAttendance.ts';
import { broadcastCommunityEvent, broadcastSupportEvent } from './realtime.ts';
import {
  TourAudioError,
  askQuranAssistant,
  generatePlatformTourScript,
  synthesizeArabicSpeech,
  synthesizeTourSceneAudio,
  transcribeArabicVoice,
  type TourFocusRole,
} from './ai.ts';
import {
  buildWeeklyStudentReport,
  disconnectWhatsApp,
  fetchSheikhWhatsAppGroups,
  getGreenApiInstanceState,
  getWaMeQuickSendData,
  getWhatsAppSettings,
  getWhatsAppStatusPayload,
  hasGreenApiCredentials,
  isValidWhatsAppPhone,
  logWaMeQuickSend,
  logoutAndFetchGreenApiQr,
  logoutAndRequestGreenApiPairingCode,
  normalizeGreenApiInstanceId,
  normalizeGreenApiUrl,
  normalizeWhatsAppPhone,
  runScheduledWhatsAppCron,
  sendDailyAbsenceReportToGroup,
  sendGroupSelectionPromptToSheikhWhatsApp,
  sendImmediateDetailedReportToStudent,
  sendWeeklyReportsToParents,
  sendWhatsAppMessage,
  startWhatsAppConnection,
  validateWebhookUrl,
} from './whatsapp.ts';
import {
  configureTelegramBotAndWebhook,
  createStudentTelegramStartToken,
  getEffectiveTelegramBotToken,
  handleTelegramWebhookUpdate,
  runScheduledTelegramCron,
  sendTelegramDailyAbsenceReports,
  sendTelegramMessage,
  sendTelegramWeeklyReportsToParents,
  verifyTelegramWebhookSecret,
} from './telegram.ts';

interface AuthContext {
  kind: 'team' | 'user';
  role: 'team' | 'sheikh' | 'teacher' | 'student';
  userId?: number;
  teamSessionId?: number;
  label: string;
  user?: {
    id: number;
    student_code: string | null;
    role: 'sheikh' | 'teacher' | 'student';
    full_name: string;
    phone: string | null;
    username: string | null;
    status: string;
    specialization: string | null;
    experience_years: number | null;
    age: number | null;
    memorization_level: string | null;
    is_khatem?: number;
    group_id: number | null;
    avatar_url: string | null;
    must_attend: number;
    parent_whatsapp?: string | null;
    parent_relation?: string | null;
    parent_whatsapp_linked?: number;
  };
  impersonation?: {
    sessionId: number;
    studentId: number;
    studentName: string;
  };
}

interface AuthenticatedRequest extends Request {
  auth?: AuthContext;
  rawSessionToken?: string;
}

const SESSION_COOKIE_NAME = 'dar_alquran_sid';

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return proto === 'https';
}

function parseCookieToken(req: Request): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader || typeof cookieHeader !== 'string') return null;
  const prefix = `${SESSION_COOKIE_NAME}=`;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        const val = decodeURIComponent(trimmed.slice(prefix.length));
        return val || null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function setSessionCookie(req: Request, res: Response, token: string, maxAgeSeconds: number): void {
  const https = isHttpsRequest(req);
  const attrs = https
    ? `Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=None; Partitioned`
    : `Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax`;
  res.append('Set-Cookie', `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; ${attrs}`);
}

function clearSessionCookie(req: Request, res: Response): void {
  const https = isHttpsRequest(req);
  const attrs = https
    ? 'Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned'
    : 'Path=/; Max-Age=0; HttpOnly; SameSite=Lax';
  res.append('Set-Cookie', `${SESSION_COOKIE_NAME}=; ${attrs}`);
}

function verifyCookieMutationOrigin(req: Request): boolean {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    return true;
  }
  const xrw = req.headers['x-requested-with'];
  if (typeof xrw === 'string' && xrw.trim().length > 0) {
    return true;
  }
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (typeof origin === 'string' && host) {
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  return false;
}

function ah(
  fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as AuthenticatedRequest, res, next)).catch(next);
  };
}

function getBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || 'unknown';
}

async function isPlatformMaintenanceActive(): Promise<boolean> {
  const row = await db.get<{ maintenance_mode: number }>(
    'SELECT maintenance_mode FROM platform_settings WHERE id = 1'
  );
  return Boolean(row?.maintenance_mode);
}

const MAINTENANCE_ERROR_PAYLOAD = {
  error: 'المنصة مغلقة حالياً وقت التحديثات من قِبل فريق العمل. سيتم فتحها فور الانتهاء.',
  code: 'MAINTENANCE_MODE',
};

async function attachImpersonationIfPresent(req: Request, auth: AuthContext, teamSessionId: number): Promise<void> {
  const impHeader = req.headers['x-impersonate-session'];
  if (typeof impHeader === 'string' && impHeader.trim()) {
    const impId = Number(impHeader);
    if (Number.isInteger(impId)) {
      const imp = await db.get<{ id: number; student_id: number; full_name: string }>(
        `SELECT i.id, i.student_id, u.full_name
         FROM account_impersonation_sessions i
         JOIN users u ON u.id = i.student_id
         WHERE i.id = ? AND i.team_session_id = ? AND i.ended_at IS NULL`,
        impId,
        teamSessionId
      );

      if (imp) {
        auth.impersonation = {
          sessionId: imp.id,
          studentId: imp.student_id,
          studentName: imp.full_name,
        };
      }
    }
  }
}

const authenticate = ah(async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  const bearerToken = getBearerToken(req);
  const cookieToken = bearerToken ? null : parseCookieToken(req);
  const token = bearerToken || cookieToken;
  if (!token) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
    return;
  }

  if (!bearerToken && cookieToken && !verifyCookieMutationOrigin(req)) {
    res.status(403).json({ error: 'طلب غير مصرح به.' });
    return;
  }

  const tokenHash = hashToken(token);
  const now = new Date().toISOString();

  // Check team session
  const teamSess = await db.get<{
    id: number;
    session_label: string;
    revoked_at: string | null;
    expires_at: string;
  }>(
    `SELECT id, session_label, revoked_at, expires_at FROM team_sessions WHERE token_hash = ?`,
    tokenHash
  );

  if (teamSess) {
    if (teamSess.revoked_at || teamSess.expires_at <= now) {
      res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول.' });
      return;
    }

    const auth: AuthContext = {
      kind: 'team',
      role: 'team',
      teamSessionId: teamSess.id,
      label: teamSess.session_label,
    };
    await attachImpersonationIfPresent(req, auth, teamSess.id);
    req.auth = auth;
    req.rawSessionToken = token;
    next();
    return;
  }

  // Check user session
  const userSess = await db.get<
    NonNullable<AuthContext['user']> & { revoked_at: string | null; expires_at: string }
  >(
    `SELECT s.revoked_at, s.expires_at,
            u.id, u.student_code, u.role, u.full_name, u.phone, u.username, u.status,
            u.specialization, u.experience_years, u.age, u.memorization_level,
            u.is_khatem, u.group_id, u.avatar_url, u.must_attend,
            u.parent_whatsapp, u.parent_relation, u.parent_whatsapp_linked
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
    tokenHash
  );

  if (userSess) {
    if (userSess.revoked_at || userSess.expires_at <= now) {
      res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول.' });
      return;
    }

    if (userSess.status !== 'active') {
      res.status(403).json({ error: 'هذا الحساب غير نشط حالياً.' });
      return;
    }

    if (req.path !== '/api/auth/logout' && req.path !== '/api/auth/me' && (await isPlatformMaintenanceActive())) {
      res.status(503).json(MAINTENANCE_ERROR_PAYLOAD);
      return;
    }

    const { revoked_at: _rev, expires_at: _exp, ...safeUser } = userSess;
    req.auth = {
      kind: 'user',
      role: safeUser.role,
      userId: safeUser.id,
      label: safeUser.full_name,
      user: safeUser,
    };
    req.rawSessionToken = token;
    next();
    return;
  }

  // Fallback for signed v2 tokens when session row is absent (e.g., server restart or multi-instance replica)
  const verified = verifySessionToken(token);
  if (!verified) {
    res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول.' });
    return;
  }

  const verifiedExpiresAt = new Date(verified.exp).toISOString();

  if (verified.kind === 'team') {
    const teamAccess = await db.get<{ is_enabled: number }>('SELECT is_enabled FROM team_access_settings WHERE id = 1');
    if (!teamAccess || !teamAccess.is_enabled) {
      res.status(403).json({ error: 'تم تعطيل رمز دخول فريق التطوير مؤقتاً من قِبل مالك المنصة.' });
      return;
    }

    await db.run(
      `INSERT INTO team_sessions (token_hash, session_label, ip_address, user_agent, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(token_hash) DO NOTHING`,
      tokenHash,
      verified.label || 'فريق التطوير والدعم الفني',
      getClientIp(req),
      String(req.headers['user-agent'] || '').slice(0, 200),
      verifiedExpiresAt,
      now
    );

    const rehydratedTeam = await db.get<{ id: number; session_label: string; revoked_at: string | null }>(
      'SELECT id, session_label, revoked_at FROM team_sessions WHERE token_hash = ?',
      tokenHash
    );
    if (!rehydratedTeam || rehydratedTeam.revoked_at) {
      res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول.' });
      return;
    }

    const auth: AuthContext = {
      kind: 'team',
      role: 'team',
      teamSessionId: rehydratedTeam.id,
      label: rehydratedTeam.session_label,
    };
    await attachImpersonationIfPresent(req, auth, rehydratedTeam.id);
    req.auth = auth;
    req.rawSessionToken = token;
    next();
    return;
  }

  let userRow = await db.get<NonNullable<AuthContext['user']>>(
    `SELECT id, student_code, role, full_name, phone, username, status,
            specialization, experience_years, age, memorization_level,
            is_khatem, group_id, avatar_url, must_attend,
            parent_whatsapp, parent_relation, parent_whatsapp_linked
     FROM users
     WHERE id = ? AND role = ?`,
    verified.userId,
    verified.role
  );

  if (!userRow && verified.username) {
    userRow = await db.get<NonNullable<AuthContext['user']>>(
      `SELECT id, student_code, role, full_name, phone, username, status,
              specialization, experience_years, age, memorization_level,
              is_khatem, group_id, avatar_url, must_attend,
              parent_whatsapp, parent_relation, parent_whatsapp_linked
       FROM users
       WHERE username = ? AND role = ?`,
      verified.username,
      verified.role
    );
  }

  if (!userRow && verified.role === 'sheikh' && verified.phone) {
    userRow = await db.get<NonNullable<AuthContext['user']>>(
      `SELECT id, student_code, role, full_name, phone, username, status,
              specialization, experience_years, age, memorization_level,
              is_khatem, group_id, avatar_url, must_attend,
              parent_whatsapp, parent_relation, parent_whatsapp_linked
       FROM users
       WHERE role = 'sheikh' AND phone = ?`,
      verified.phone
    );
  }

  if (!userRow) {
    if (isServerlessRuntime() && !isPostgresMode()) {
      res.status(503).json({
        error:
          'قاعدة البيانات الحالية مؤقتة ولا تحفظ الحسابات والجلسات بين الطلبات السحابية. يرجى ربط PostgreSQL (STORAGE_URL أو DATABASE_URL) في إعدادات الاستضافة.',
        code: 'EPHEMERAL_STORAGE',
      });
      return;
    }
    res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول.' });
    return;
  }

  if (userRow.status !== 'active') {
    res.status(403).json({ error: 'هذا الحساب غير نشط حالياً.' });
    return;
  }

  if (req.path !== '/api/auth/logout' && req.path !== '/api/auth/me' && (await isPlatformMaintenanceActive())) {
    res.status(503).json(MAINTENANCE_ERROR_PAYLOAD);
    return;
  }

  await db.run(
    `INSERT INTO user_sessions (token_hash, user_id, device_profile_id, expires_at, created_at)
     VALUES (?, ?, NULL, ?, ?)
     ON CONFLICT(token_hash) DO NOTHING`,
    tokenHash,
    userRow.id,
    verifiedExpiresAt,
    now
  );

  req.auth = {
    kind: 'user',
    role: userRow.role,
    userId: userRow.id,
    label: userRow.full_name,
    user: userRow,
  };
  req.rawSessionToken = token;
  next();
});

function requireRoles(...roles: Array<'team' | 'sheikh' | 'teacher' | 'student'>) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.auth || !roles.includes(req.auth.role)) {
      res.status(403).json({ error: 'ليس لديك صلاحية لتنفيذ هذا الإجراء.' });
      return;
    }
    next();
  };
}

async function generateUniqueUsername(prefix: 'tch' | 'std'): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const num = crypto.randomInt(100000, 999999);
    const candidate = `${prefix}_${num}`;
    const exists = await db.get('SELECT id FROM users WHERE username = ?', candidate);
    if (!exists) return candidate;
  }
  return `${prefix}_${Date.now().toString().slice(-6)}`;
}

async function generateUniqueStudentCode(): Promise<string> {
  const row = await db.get<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE role = 'student'");
  const count = Number(row?.c || 0);
  let seq = 1001 + count;
  for (let i = 0; i < 50; i++) {
    const code = `STD-${seq + i}`;
    const exists = await db.get('SELECT id FROM users WHERE student_code = ?', code);
    if (!exists) return code;
  }
  return `STD-${Date.now().toString().slice(-5)}`;
}

async function issueUserSession(userId: number, deviceProfileId?: string | null): Promise<string> {
  const user = await db.get<{
    id: number;
    role: 'sheikh' | 'teacher' | 'student';
    full_name: string;
    username: string | null;
    phone: string | null;
  }>('SELECT id, role, full_name, username, phone FROM users WHERE id = ?', userId);

  const ttlMs = 30 * 24 * 60 * 60 * 1000;
  const expMs = Date.now() + ttlMs;
  const expiresAt = new Date(expMs).toISOString();
  const token = user
    ? signSessionToken({
        kind: 'user',
        role: user.role,
        userId: user.id,
        label: user.full_name,
        username: user.username,
        phone: user.phone,
        exp: expMs,
      })
    : generateOpaqueToken();

  await db.run(
    `INSERT INTO user_sessions (token_hash, user_id, device_profile_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    hashToken(token),
    userId,
    deviceProfileId ?? null,
    expiresAt,
    new Date().toISOString()
  );
  return token;
}

function validateAttachment(
  att: unknown
): { fileName: string; mimeType: string; dataUrl: string; sizeBytes: number } | null {
  if (!att || typeof att !== 'object') return null;
  const a = att as Record<string, unknown>;
  const fileName = typeof a.fileName === 'string' ? a.fileName.slice(0, 120) : 'screenshot.png';
  const mimeType = typeof a.mimeType === 'string' ? a.mimeType : '';
  const dataUrl = typeof a.dataUrl === 'string' ? a.dataUrl : '';
  const allowedMimes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'];
  if (!allowedMimes.includes(mimeType)) return null;
  if (!dataUrl.startsWith(`data:${mimeType};base64,`)) return null;
  const sizeBytes = Math.floor((dataUrl.length * 3) / 4);
  if (sizeBytes > 3 * 1024 * 1024) return null;
  return { fileName, mimeType, dataUrl, sizeBytes };
}

function validateImageDataUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,[A-Za-z0-9+/=]+$/i.exec(trimmed);
  if (!match) return null;
  const sizeBytes = Math.floor((trimmed.length * 3) / 4);
  if (sizeBytes > 2.5 * 1024 * 1024) return null;
  return trimmed;
}

function addOneDayToDateStr(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) {
    const dt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    return dt.toISOString().slice(0, 10);
  }
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  return dt.toISOString().slice(0, 10);
}

export function registerRoutes(app: Express): void {
  // ---------------------------------------------------------------------------
  // HEALTH & PUBLIC BOOTSTRAP
  // ---------------------------------------------------------------------------
  app.get(
    '/api/health',
    ah(async (_req, res) => {
      try {
        const health = await getDatabaseHealthStatus();
        res.json({
          ok: true,
          status: health.integrityCheck === 'ok' ? 'healthy' : 'warning',
          engine: health.engine,
          persistentDbConfigured: isPersistentStorageReady(),
          connectionEnvVar: getActivePostgresEnvName(),
          serverlessRuntime: isServerlessRuntime(),
          timestamp: new Date().toISOString(),
        });
      } catch (err) {
        res.status(503).json({
          ok: false,
          status: 'error',
          engine: isPostgresMode() ? 'postgresql' : 'sqlite',
          persistentDbConfigured: isPersistentStorageReady(),
          connectionEnvVar: getActivePostgresEnvName(),
          serverlessRuntime: isServerlessRuntime(),
          error: err instanceof Error ? err.message : 'تعذر الاتصال بقاعدة البيانات.',
        });
      }
    })
  );

  app.get(
    '/api/public/bootstrap',
    ah(async (_req, res) => {
      const sheikh = await db.get("SELECT id FROM users WHERE role = 'sheikh' LIMIT 1");
      const settings = await db.get<Record<string, unknown>>(`
        SELECT academy_name, student_registration_open, teacher_registration_open, maintenance_mode, ai_enabled
        FROM platform_settings WHERE id = 1
      `);
      const teamAccess = await db.get<{ is_enabled: number }>('SELECT is_enabled FROM team_access_settings WHERE id = 1');
      const groups = await db.all('SELECT id, name, schedule_days FROM groups ORDER BY id ASC');

      res.json({
        sheikhExists: Boolean(sheikh),
        academyName: settings?.academy_name || 'إدارة مكتب الشيخ عماره السعدني رحمه الله',
        studentRegistrationOpen: Boolean(settings?.student_registration_open),
        teacherRegistrationOpen: Boolean(settings?.teacher_registration_open),
        maintenanceMode: Boolean(settings?.maintenance_mode),
        aiEnabled: Boolean(settings?.ai_enabled),
        teamAccessEnabled: Boolean(teamAccess?.is_enabled),
        persistentDbConfigured: isPersistentStorageReady(),
        dbEngine: isPostgresMode() ? 'postgresql' : 'sqlite',
        groups,
      });
    })
  );

  const publicCronHandler = ah(async (req, res) => {
    const cronSecret = process.env.CRON_SECRET?.trim();
    if (cronSecret) {
      const authHeader = String(req.headers.authorization || '').trim();
      const querySecret = typeof req.query.secret === 'string' ? req.query.secret.trim() : '';
      const headerSecret = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
      if (headerSecret !== cronSecret && querySecret !== cronSecret) {
        res.status(401).json({ ok: false, error: 'Unauthorized cron request.' });
        return;
      }
    }

    const autoAbsence = await runAutoAbsenceJob({ forceRun: false });
    const [whatsapp, telegram] = await Promise.all([
      runScheduledWhatsAppCron(),
      runScheduledTelegramCron(),
    ]);

    res.json({
      ok: true,
      timestamp: new Date().toISOString(),
      autoAbsence,
      whatsapp,
      telegram,
    });
  });

  app.get('/api/cron/run', publicCronHandler);
  app.post('/api/cron/run', publicCronHandler);

  app.post(
    '/api/telegram/webhook',
    ah(async (req, res) => {
      const secretHeader =
        typeof req.headers['x-telegram-bot-api-secret-token'] === 'string'
          ? req.headers['x-telegram-bot-api-secret-token']
          : undefined;
      const valid = await verifyTelegramWebhookSecret(secretHeader);
      if (!valid) {
        res.status(401).json({ ok: false, error: 'Unauthorized Telegram webhook request.' });
        return;
      }

      try {
        await handleTelegramWebhookUpdate(req.body);
      } catch (err) {
        console.error('Telegram webhook processing error:', err);
        await logTechnical(
          'error',
          'telegram_webhook',
          'خطأ أثناء معالجة رسالة بوت تليجرام',
          err instanceof Error ? err.message : String(err)
        ).catch(() => undefined);
      }
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/admin/whatsapp/cron-tick',
    authenticate,
    requireRoles('sheikh', 'team', 'teacher'),
    ah(async (req: AuthenticatedRequest, res) => {
      const autoAbsence = await runAutoAbsenceJob({ forceRun: false });
      const [whatsapp, telegram] = await Promise.all([
        runScheduledWhatsAppCron(),
        runScheduledTelegramCron(),
      ]);
      const canViewWa = req.auth!.role === 'sheikh' || req.auth!.role === 'team';
      res.json({
        ok: true,
        timestamp: new Date().toISOString(),
        autoAbsence,
        whatsapp,
        telegram,
        ...(canViewWa ? await getWhatsAppStatusPayload() : {}),
      });
    })
  );

  // ---------------------------------------------------------------------------
  // AUTHENTICATION: SHEIKH, TEACHER, STUDENT, TEAM
  // ---------------------------------------------------------------------------
  // Block non-team authentication and device switching while platform is locked for updates
  app.use(
    [
      '/api/auth/sheikh',
      '/api/auth/teacher',
      '/api/auth/student',
      '/api/student-devices/add-account',
      '/api/student-devices/switch',
    ],
    ah(async (_req, res, next) => {
      if (await isPlatformMaintenanceActive()) {
        res.status(503).json(MAINTENANCE_ERROR_PAYLOAD);
        return;
      }
      next();
    })
  );

  app.post(
    '/api/auth/sheikh/register',
    ah(async (req, res) => {
      const { fullName, phone, password, confirmPassword } = req.body || {};
      if (typeof fullName !== 'string' || fullName.trim().length < 3) {
        res.status(400).json({ error: 'يرجى إدخال الاسم الكامل للشيخ (3 أحرف على الأقل).' });
        return;
      }
      if (typeof phone !== 'string' || normalizePhone(phone).length < 7) {
        res.status(400).json({ error: 'يرجى إدخال رقم هاتف صحيح.' });
        return;
      }
      if (typeof password !== 'string' || password.length < 6) {
        res.status(400).json({ error: 'يجب أن تتكون كلمة المرور من 6 أحرف على الأقل.' });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'كلمة المرور وتأكيد كلمة المرور غير متطابقتين.' });
        return;
      }

      const existingSheikh = await db.get("SELECT id FROM users WHERE role = 'sheikh' LIMIT 1");
      if (existingSheikh) {
        res.status(403).json({ error: 'حساب الشيخ المالك مسجل بالفعل. المنصة تسمح بحساب مالك واحد فقط.' });
        return;
      }

      const now = new Date().toISOString();
      const cleanPhone = normalizePhone(phone);
      try {
        const info = await db.run(
          `INSERT INTO users (role, full_name, phone, username, password_hash, status, created_at, updated_at)
           VALUES ('sheikh', ?, ?, NULL, ?, 'active', ?, ?)`,
          fullName.trim(),
          cleanPhone,
          hashSecret(password),
          now,
          now
        );

        const userId = Number(info.lastInsertRowid);
        const token = await issueUserSession(userId);
        const user = await db.get('SELECT id, role, full_name, phone, status FROM users WHERE id = ?', userId);

        await logAudit({
          actorType: 'sheikh',
          actorId: userId,
          actorLabel: fullName.trim(),
          action: 'sheikh_owner_registered',
          targetType: 'user',
          targetId: userId,
          details: 'تسجيل حساب الشيخ المالك للمنصة',
        });

        setSessionCookie(req, res, token, 30 * 24 * 60 * 60);
        res.status(201).json({ token, user });
      } catch (err) {
        await logTechnical('error', 'auth_sheikh_register', 'فشل تسجيل الشيخ', String(err));
        res.status(409).json({ error: 'تعذر تسجيل حساب الشيخ، قد يكون الحساب مسجلاً بالفعل.' });
      }
    })
  );

  app.post(
    '/api/auth/sheikh/login',
    ah(async (req, res) => {
      const { identifier, fullName, phone, password } = req.body || {};
      const rawIdentifier =
        typeof identifier === 'string' && identifier.trim()
          ? identifier.trim()
          : typeof phone === 'string' && phone.trim()
          ? phone.trim()
          : typeof fullName === 'string' && fullName.trim()
          ? fullName.trim()
          : '';

      if (!rawIdentifier || typeof password !== 'string' || !password) {
        res.status(400).json({ error: 'يرجى إدخال رقم الهاتف أو الاسم الكامل للشيخ مع كلمة المرور.' });
        return;
      }

      const sheikh = await db.get<{
        id: number;
        role: string;
        full_name: string;
        phone: string;
        password_hash: string;
        status: string;
      }>(
        `SELECT id, role, full_name, phone, password_hash, status
         FROM users
         WHERE role = 'sheikh'
         LIMIT 1`
      );

      if (!sheikh) {
        res.status(404).json({
          code: 'NO_SHEIKH_REGISTERED',
          error: 'لم يتم إنشاء حساب الشيخ المالك بعد على هذه المنصة. يرجى تسجيل حساب الشيخ أولاً.',
        });
        return;
      }

      const storedPhone = normalizePhone(sheikh.phone || '');
      const phoneCandidates = [
        typeof phone === 'string' ? normalizePhone(phone) : '',
        normalizePhone(rawIdentifier),
      ].filter(Boolean);

      const phoneMatches = phoneCandidates.some((cand) => {
        if (!cand || !storedPhone) return false;
        if (cand === storedPhone) return true;
        if (cand.length >= 10 && storedPhone.length >= 10) {
          return cand.slice(-10) === storedPhone.slice(-10);
        }
        return false;
      });

      const storedNameNorm = normalizeArabicName(sheikh.full_name || '');
      const nameCandidates = [
        typeof fullName === 'string' ? normalizeArabicName(fullName) : '',
        normalizeArabicName(rawIdentifier),
      ].filter(Boolean);

      const nameMatches = nameCandidates.some(
        (cand) => cand === storedNameNorm || (cand.length >= 4 && storedNameNorm.includes(cand))
      );

      if ((!phoneMatches && !nameMatches) || !verifySecret(password, sheikh.password_hash)) {
        res.status(401).json({
          error: 'بيانات دخول الشيخ غير صحيحة (تأكد من رقم الهاتف أو الاسم الكامل وكلمة المرور).',
        });
        return;
      }

      const token = await issueUserSession(sheikh.id);
      await logAudit({
        actorType: 'sheikh',
        actorId: sheikh.id,
        actorLabel: sheikh.full_name,
        action: 'sheikh_login',
        targetType: 'user',
        targetId: sheikh.id,
      });

      setSessionCookie(req, res, token, 30 * 24 * 60 * 60);
      res.json({
        token,
        user: {
          id: sheikh.id,
          role: sheikh.role,
          full_name: sheikh.full_name,
          phone: sheikh.phone,
          status: sheikh.status,
        },
      });
    })
  );

  app.post(
    '/api/auth/teacher/register',
    ah(async (req, res) => {
      const settings = await db.get<{ teacher_registration_open: number }>(
        'SELECT teacher_registration_open FROM platform_settings WHERE id = 1'
      );
      if (!settings?.teacher_registration_open) {
        res.status(403).json({ error: 'تسجيل المعلمين الجدد مغلق حالياً من قِبل الإدارة.' });
        return;
      }

      const { fullName, phone, specialization, experienceYears, password, confirmPassword } = req.body || {};
      if (typeof fullName !== 'string' || fullName.trim().length < 3) {
        res.status(400).json({ error: 'يرجى إدخال الاسم الكامل للمعلم.' });
        return;
      }
      if (typeof phone !== 'string' || normalizePhone(phone).length < 7) {
        res.status(400).json({ error: 'يرجى إدخال رقم هاتف صحيح.' });
        return;
      }
      if (typeof password !== 'string' || password.length < 6) {
        res.status(400).json({ error: 'يجب أن تتكون كلمة المرور من 6 أحرف على الأقل.' });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'كلمة المرور وتأكيدها غير متطابقتين.' });
        return;
      }

      const username = await generateUniqueUsername('tch');
      const now = new Date().toISOString();
      const info = await db.run(
        `INSERT INTO users (
          role, full_name, phone, username, password_hash, status,
          specialization, experience_years, created_at, updated_at
        ) VALUES ('teacher', ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
        fullName.trim(),
        normalizePhone(phone),
        username,
        hashSecret(password),
        typeof specialization === 'string' && specialization.trim() ? specialization.trim() : 'تحفيظ وتجويد',
        Number(experienceYears) || 1,
        now,
        now
      );

      const teacherId = Number(info.lastInsertRowid);
      const sheikh = await db.get<{ id: number }>("SELECT id FROM users WHERE role = 'sheikh' LIMIT 1");
      if (sheikh) {
        await createNotification({
          userId: sheikh.id,
          targetRole: 'sheikh',
          title: 'طلب تسجيل معلم جديد',
          body: `تقدّم المعلم ${fullName.trim()} بطلب انضمام (${username}) وبانتظار اعتمادكم.`,
          type: 'info',
        });
      }

      await logAudit({
        actorType: 'teacher',
        actorId: teacherId,
        actorLabel: fullName.trim(),
        action: 'teacher_registered_pending',
        targetType: 'user',
        targetId: teacherId,
        details: `اسم المستخدم التلقائي: ${username}`,
      });

      broadcastCommunityEvent('platform:data_changed', { reason: 'teacher_registered', teacherId });

      res.status(201).json({
        message: 'تم إنشاء حساب المعلم بنجاح. حسابك بانتظار موافقة الشيخ أو فريق التطوير.',
        username,
        status: 'pending',
      });
    })
  );

  app.post(
    '/api/auth/teacher/login',
    ah(async (req, res) => {
      const { username, password } = req.body || {};
      if (typeof username !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: 'يرجى إدخال اسم المستخدم وكلمة المرور.' });
        return;
      }

      const teacher = await db.get<{
        id: number;
        role: string;
        full_name: string;
        phone: string;
        username: string;
        password_hash: string;
        status: string;
        specialization: string;
        experience_years: number;
      }>(
        `SELECT id, role, full_name, phone, username, password_hash, status, specialization, experience_years
         FROM users WHERE role = 'teacher' AND username = ?`,
        username.trim()
      );

      if (!teacher || !verifySecret(password, teacher.password_hash)) {
        res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة.' });
        return;
      }

      if (teacher.status === 'pending') {
        res.status(403).json({ error: 'حساب المعلم قيد المراجعة وبانتظار موافقة الشيخ أو فريق التطوير.' });
        return;
      }
      if (teacher.status === 'suspended') {
        res.status(403).json({ error: 'تم تعليق هذا الحساب. تواصل مع إدارة المنصة.' });
        return;
      }

      const token = await issueUserSession(teacher.id);
      setSessionCookie(req, res, token, 30 * 24 * 60 * 60);
      res.json({
        token,
        user: {
          id: teacher.id,
          role: teacher.role,
          full_name: teacher.full_name,
          phone: teacher.phone,
          username: teacher.username,
          status: teacher.status,
          specialization: teacher.specialization,
          experience_years: teacher.experience_years,
        },
      });
    })
  );

  app.post(
    '/api/auth/student/register',
    ah(async (req, res) => {
      const settings = await db.get<{ student_registration_open: number }>(
        'SELECT student_registration_open FROM platform_settings WHERE id = 1'
      );
      if (!settings?.student_registration_open) {
        res.status(403).json({ error: 'تسجيل الطلاب الجدد مغلق حالياً من قِبل الإدارة.' });
        return;
      }

      const {
        fullName,
        phone,
        parentWhatsapp,
        parentRelation,
        age,
        memorizationLevel,
        isKhatem,
        groupId,
        password,
        confirmPassword,
        deviceProfileId,
        deviceSecret,
      } = req.body || {};

      if (typeof fullName !== 'string' || fullName.trim().length < 3) {
        res.status(400).json({ error: 'يرجى إدخال اسم الطالب الكامل.' });
        return;
      }
      if (typeof phone !== 'string' || normalizePhone(phone).length < 7) {
        res.status(400).json({ error: 'يرجى إدخال رقم هاتف ولي الأمر أو الطالب.' });
        return;
      }
      if (typeof password !== 'string' || password.length < 6) {
        res.status(400).json({ error: 'يجب أن تتكون كلمة المرور من 6 أحرف على الأقل.' });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'كلمة المرور وتأكيدها غير متطابقتين.' });
        return;
      }

      const rawParentWa = typeof parentWhatsapp === 'string' ? parentWhatsapp.trim() : '';
      let normalizedParentWa: string | null = null;
      let cleanParentRelation: string | null = null;
      let parentWaLinked = 0;
      if (rawParentWa) {
        if (!isValidWhatsAppPhone(rawParentWa)) {
          res.status(400).json({ error: 'رقم واتساب الأب أو الأم غير صالح. يرجى إدخال رقم صحيح (مثال: 010xxxxxxxx).' });
          return;
        }
        normalizedParentWa = normalizeWhatsAppPhone(rawParentWa);
        cleanParentRelation =
          typeof parentRelation === 'string' && ['الأب', 'الأم', 'ولي الأمر'].includes(parentRelation.trim())
            ? parentRelation.trim()
            : 'ولي الأمر';
        parentWaLinked = 1;
      }

      const username = await generateUniqueUsername('std');
      const studentCode = await generateUniqueStudentCode();
      const now = new Date().toISOString();
      const parsedGroupId = groupId ? Number(groupId) : null;
      const khatemFlag =
        typeof isKhatem === 'boolean'
          ? isKhatem
            ? 1
            : 0
          : typeof memorizationLevel === 'string' && memorizationLevel.includes('خاتم') && !memorizationLevel.includes('غير')
          ? 1
          : 0;
      const levelText =
        khatemFlag === 1
          ? 'خاتم للقرآن الكريم'
          : typeof memorizationLevel === 'string' && memorizationLevel.trim()
          ? memorizationLevel.trim()
          : 'غير خاتم';

      const info = await db.run(
        `INSERT INTO users (
          student_code, role, full_name, phone, username, password_hash, status,
          age, memorization_level, is_khatem, group_id, must_attend,
          parent_whatsapp, parent_relation, parent_whatsapp_linked, created_at, updated_at
        ) VALUES (?, 'student', ?, ?, ?, ?, 'active', ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        studentCode,
        fullName.trim(),
        normalizePhone(phone),
        username,
        hashSecret(password),
        Number(age) || 12,
        levelText,
        khatemFlag,
        parsedGroupId,
        normalizedParentWa,
        cleanParentRelation,
        parentWaLinked,
        now,
        now
      );

      const studentId = Number(info.lastInsertRowid);
      const token = await issueUserSession(studentId, typeof deviceProfileId === 'string' ? deviceProfileId : null);

      if (typeof deviceProfileId === 'string' && deviceProfileId && typeof deviceSecret === 'string' && deviceSecret) {
        const profile = await db.get<{ id: string; device_secret_hash: string }>(
          'SELECT id, device_secret_hash FROM student_device_profiles WHERE id = ?',
          deviceProfileId
        );
        if (profile && verifySecret(deviceSecret, profile.device_secret_hash)) {
          try {
            await db.run(
              `INSERT INTO student_device_accounts (device_profile_id, student_id, added_at, last_switched_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(device_profile_id, student_id) DO UPDATE SET last_switched_at = excluded.last_switched_at`,
              deviceProfileId,
              studentId,
              now,
              now
            );
          } catch {
            // Ignore duplicate or constraint errors
          }
        }
      }

      await createNotification({
        userId: studentId,
        title: 'أهلاً بك في إدارة مكتب الشيخ عماره السعدني رحمه الله',
        body: `تم تفعيل حسابك فوراً. رقم الطالب: ${studentCode} · اسم المستخدم: ${username}`,
        type: 'success',
      });

      const sheikh = await db.get<{ id: number }>("SELECT id FROM users WHERE role = 'sheikh' LIMIT 1");
      if (sheikh) {
        await createNotification({
          userId: sheikh.id,
          targetRole: 'sheikh',
          title: 'انضمام طالب جديد (تفعيل فوري)',
          body: `سجّل الطالب ${fullName.trim()} (${studentCode} · ${username}) وتم تفعيل حسابه تلقائياً.`,
          type: 'info',
        });
      }

      await logAudit({
        actorType: 'student',
        actorId: studentId,
        actorLabel: fullName.trim(),
        action: 'student_registered_instant_active',
        targetType: 'user',
        targetId: studentId,
        details: `رقم الطالب: ${studentCode} | اسم المستخدم: ${username}`,
      });

      const user = await db.get(
        `SELECT id, student_code, role, full_name, phone, username, status, age, memorization_level,
                is_khatem, group_id, avatar_url, parent_whatsapp, parent_relation, parent_whatsapp_linked
         FROM users WHERE id = ?`,
        studentId
      );

      broadcastCommunityEvent('platform:data_changed', { reason: 'student_registered', studentId });

      setSessionCookie(req, res, token, 30 * 24 * 60 * 60);
      res.status(201).json({
        message: 'تم إنشاء وتفعيل حساب الطالب فوراً بنجاح.',
        token,
        username,
        studentCode,
        user,
      });
    })
  );

  app.post(
    '/api/auth/student/login',
    ah(async (req, res) => {
      const { username, password } = req.body || {};
      if (typeof username !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: 'يرجى إدخال اسم المستخدم وكلمة المرور.' });
        return;
      }

      const loginIdent = username.trim();
      const phoneCand = normalizePhone(loginIdent);
      const candidates = await db.all<{
        id: number;
        student_code: string;
        role: string;
        full_name: string;
        phone: string;
        username: string;
        password_hash: string;
        status: string;
        age: number;
        memorization_level: string;
        is_khatem: number;
        group_id: number | null;
        avatar_url: string | null;
        parent_whatsapp: string | null;
        parent_relation: string | null;
        parent_whatsapp_linked: number;
      }>(
        `SELECT id, student_code, role, full_name, phone, username, password_hash, status,
                age, memorization_level, is_khatem, group_id, avatar_url,
                parent_whatsapp, parent_relation, parent_whatsapp_linked
         FROM users
         WHERE role = 'student'
           AND (LOWER(username) = LOWER(?) OR LOWER(student_code) = LOWER(?) OR full_name = ? OR phone = ?)`,
        loginIdent,
        loginIdent,
        loginIdent,
        phoneCand || loginIdent
      );

      const student = candidates.find((c) => verifySecret(password, c.password_hash));

      if (!student) {
        res.status(401).json({ error: 'بيانات الدخول أو كلمة المرور غير صحيحة.' });
        return;
      }

      if (student.status === 'suspended') {
        res.status(403).json({ error: 'تم إيقاف هذا الحساب مؤقتاً من قِبل الإدارة.' });
        return;
      }

      const token = await issueUserSession(student.id);
      setSessionCookie(req, res, token, 30 * 24 * 60 * 60);
      broadcastCommunityEvent('platform:data_changed', { reason: 'student_login', studentId: student.id });
      const { password_hash: _ph, ...safeUser } = student;
      res.json({ token, user: safeUser });
    })
  );

  async function issueVerifiedTeamSession(req: Request, res: Response, accessCode: unknown) {
    if (typeof accessCode !== 'string' || accessCode.trim().length === 0) {
      res.status(400).json({ error: 'يرجى إدخال رمز الدخول الخاص بفريق التطوير.' });
      return null;
    }

    const ip = getClientIp(req);
    const now = new Date();
    const nowIso = now.toISOString();

    const attempt = await db.get<{ failed_count: number; locked_until: string | null }>(
      'SELECT failed_count, locked_until FROM team_login_attempts WHERE ip_address = ?',
      ip
    );

    if (attempt?.locked_until && new Date(attempt.locked_until) > now) {
      const remainingMins = Math.ceil((new Date(attempt.locked_until).getTime() - now.getTime()) / 60000);
      res.status(429).json({
        error: `تم حظر محاولات الدخول مؤقتاً بسبب تكرار المحاولات الخاطئة. يرجى الانتظار ${remainingMins} دقيقة.`,
      });
      return null;
    }

    const settings = await db.get<{ access_code_hash: string; is_enabled: number }>(
      'SELECT access_code_hash, is_enabled FROM team_access_settings WHERE id = 1'
    );

    if (!settings || !settings.is_enabled) {
      res.status(403).json({ error: 'تم تعطيل رمز دخول فريق التطوير مؤقتاً من قِبل مالك المنصة.' });
      return null;
    }

    if (!verifySecret(accessCode.trim(), settings.access_code_hash)) {
      const nextCount = (attempt?.failed_count || 0) + 1;
      const shouldLock = nextCount >= 5;
      const lockedUntil = shouldLock ? new Date(now.getTime() + 15 * 60 * 1000).toISOString() : null;

      await db.run(
        `INSERT INTO team_login_attempts (ip_address, failed_count, locked_until, last_attempt_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(ip_address) DO UPDATE SET
           failed_count = excluded.failed_count,
           locked_until = excluded.locked_until,
           last_attempt_at = excluded.last_attempt_at`,
        ip,
        shouldLock ? 0 : nextCount,
        lockedUntil,
        nowIso
      );

      await logTechnical('warn', 'team_login', 'محاولة دخول فاشلة لرمز فريق التطوير', `IP: ${ip} | المحاولة رقم ${nextCount}`);
      await logAudit({
        actorType: 'system',
        actorLabel: 'بوابة فريق التطوير',
        action: 'team_login_failed',
        details: `محاولة دخول برمز غير صحيح من IP: ${ip}`,
      });

      res.status(shouldLock ? 429 : 401).json({
        error: shouldLock
          ? 'تم تجاوز الحد الأقصى للمحاولات الخاطئة. تم حظر الدخول لمدة 15 دقيقة.'
          : `رمز الدخول غير صحيح. المحاولات المتبقية قبل الحظر المؤقت: ${5 - nextCount}.`,
      });
      return null;
    }

    await db.run('DELETE FROM team_login_attempts WHERE ip_address = ?', ip);

    const expMs = now.getTime() + 12 * 60 * 60 * 1000;
    const token = signSessionToken({
      kind: 'team',
      role: 'team',
      label: 'فريق التطوير والدعم الفني',
      exp: expMs,
    });
    const expiresAt = new Date(expMs).toISOString();
    const ua = String(req.headers['user-agent'] || '').slice(0, 200);

    const info = await db.run(
      `INSERT INTO team_sessions (token_hash, session_label, ip_address, user_agent, expires_at, created_at)
       VALUES (?, 'فريق التطوير والدعم الفني', ?, ?, ?, ?)`,
      hashToken(token),
      ip,
      ua,
      expiresAt,
      nowIso
    );

    await logAudit({
      actorType: 'team',
      actorId: Number(info.lastInsertRowid),
      actorLabel: 'فريق التطوير والدعم الفني',
      action: 'team_login_success',
      details: `تسجيل دخول ناجح إلى لوحة الفريق (${ip})`,
    });

    setSessionCookie(req, res, token, 12 * 60 * 60);
    return {
      token,
      role: 'team' as const,
      label: 'فريق التطوير والدعم الفني',
      sessionId: Number(info.lastInsertRowid),
      nowIso,
    };
  }

  app.post(
    '/api/auth/team/login',
    ah(async (req, res) => {
      const { accessCode, deviceProfileId, deviceSecret } = req.body || {};
      const result = await issueVerifiedTeamSession(req, res, accessCode);
      if (!result) return;

      let linkedAccounts: Awaited<ReturnType<typeof getDeviceAccountsList>> | undefined;
      if (typeof deviceProfileId === 'string' && deviceProfileId && typeof deviceSecret === 'string' && deviceSecret) {
        const profile = await db.get<{ id: string; device_secret_hash: string }>(
          'SELECT id, device_secret_hash FROM student_device_profiles WHERE id = ?',
          deviceProfileId
        );
        if (profile && verifySecret(deviceSecret, profile.device_secret_hash)) {
          await db.run(
            `UPDATE student_device_profiles
             SET team_linked = 1,
                 team_linked_at = COALESCE(team_linked_at, ?),
                 team_last_switched_at = ?
             WHERE id = ?`,
            result.nowIso,
            result.nowIso,
            deviceProfileId
          );
          linkedAccounts = await getDeviceAccountsList(deviceProfileId);
        }
      }

      res.json({
        token: result.token,
        role: result.role,
        label: result.label,
        sessionId: result.sessionId,
        ...(linkedAccounts ? { accounts: linkedAccounts } : {}),
      });
    })
  );

  app.post(
    '/api/auth/logout',
    ah(async (req, res) => {
      const token = getBearerToken(req) || parseCookieToken(req);
      if (token) {
        const tokenHash = hashToken(token);
        const now = new Date().toISOString();
        const teamSess = await db.get<{ id: number }>('SELECT id FROM team_sessions WHERE token_hash = ?', tokenHash);
        if (teamSess) {
          await db.run('UPDATE team_sessions SET revoked_at = ? WHERE token_hash = ?', now, tokenHash);
          await db.run(
            'UPDATE account_impersonation_sessions SET ended_at = ? WHERE team_session_id = ? AND ended_at IS NULL',
            now,
            teamSess.id
          );
        } else {
          await db.run('UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ?', now, tokenHash);
        }
      }
      clearSessionCookie(req, res);
      res.json({ ok: true });
    })
  );

  app.get('/api/auth/me', authenticate, (req: AuthenticatedRequest, res) => {
    res.json({
      kind: req.auth!.kind,
      role: req.auth!.role,
      label: req.auth!.label,
      user: req.auth!.user || null,
      impersonation: req.auth!.impersonation || null,
      token: req.rawSessionToken || null,
    });
  });

  // ---------------------------------------------------------------------------
  // MULTIPLE ACCOUNTS PER DEVICE (STUDENT / TEACHER / SHEIKH / TEAM)
  // ---------------------------------------------------------------------------
  async function getDeviceAccountsList(deviceProfileId: string) {
    const userAccounts = await db.all<{
      id: number;
      student_code: string | null;
      role: 'student' | 'teacher' | 'sheikh' | 'team';
      full_name: string;
      phone: string | null;
      username: string | null;
      avatar_url: string | null;
      status: string;
      group_name: string | null;
      added_at: string;
      last_switched_at: string;
    }>(
      `SELECT u.id, u.student_code, u.role, u.full_name, u.phone, u.username, u.avatar_url, u.status,
              g.name as group_name, sda.added_at, sda.last_switched_at
       FROM student_device_accounts sda
       JOIN users u ON u.id = sda.student_id
       LEFT JOIN groups g ON g.id = u.group_id
       WHERE sda.device_profile_id = ?
       ORDER BY sda.last_switched_at DESC`,
      deviceProfileId
    );

    const profile = await db.get<{
      team_linked: number | null;
      team_linked_at: string | null;
      team_last_switched_at: string | null;
    }>(
      `SELECT team_linked, team_linked_at, team_last_switched_at
       FROM student_device_profiles
       WHERE id = ?`,
      deviceProfileId
    );

    if (profile?.team_linked) {
      const teamSettings = await db.get<{ is_enabled: number; rotated_at: string | null }>(
        'SELECT is_enabled, rotated_at FROM team_access_settings WHERE id = 1'
      );
      const rotationValid =
        !teamSettings?.rotated_at ||
        (Boolean(profile.team_linked_at) && profile.team_linked_at! >= teamSettings.rotated_at);

      if (teamSettings?.is_enabled && rotationValid) {
        const now = new Date().toISOString();
        userAccounts.push({
          id: -1,
          student_code: 'TEAM',
          role: 'team',
          full_name: 'فريق التطوير والدعم الفني',
          phone: null,
          username: 'فريق العمل',
          avatar_url: null,
          status: 'active',
          group_name: 'لوحة الإدارة والدعم الفني',
          added_at: profile.team_linked_at || now,
          last_switched_at: profile.team_last_switched_at || profile.team_linked_at || now,
        });
      }
    }

    return userAccounts.sort((a, b) =>
      String(b.last_switched_at || '').localeCompare(String(a.last_switched_at || ''))
    );
  }

  async function linkUserToDeviceProfile(deviceProfileId: string, userId: number): Promise<void> {
    const now = new Date().toISOString();
    const existing = await db.get<{ id: number }>(
      `SELECT id FROM student_device_accounts WHERE device_profile_id = ? AND student_id = ?`,
      deviceProfileId,
      userId
    );
    if (existing) {
      await db.run(
        `UPDATE student_device_accounts SET last_switched_at = ? WHERE device_profile_id = ? AND student_id = ?`,
        now,
        deviceProfileId,
        userId
      );
      return;
    }
    const countRow = await db.get<{ c: number }>(
      `SELECT COUNT(*) as c FROM student_device_accounts WHERE device_profile_id = ?`,
      deviceProfileId
    );
    if (Number(countRow?.c || 0) >= 20) {
      throw new Error('تم الوصول للحد الأقصى للحسابات المحفوظة على هذا الجهاز (20 حساباً).');
    }
    await db.run(
      `INSERT INTO student_device_accounts (device_profile_id, student_id, added_at, last_switched_at)
       VALUES (?, ?, ?, ?)`,
      deviceProfileId,
      userId,
      now,
      now
    );
  }

  app.post(
    '/api/student-devices/init',
    ah(async (req, res) => {
      const { deviceProfileId, deviceSecret, deviceLabel, platform } = req.body || {};
      const now = new Date().toISOString();

      if (typeof deviceProfileId === 'string' && typeof deviceSecret === 'string' && deviceProfileId && deviceSecret) {
        const profile = await db.get<{ id: string; device_secret_hash: string }>(
          'SELECT id, device_secret_hash FROM student_device_profiles WHERE id = ?',
          deviceProfileId
        );

        if (profile && verifySecret(deviceSecret, profile.device_secret_hash)) {
          await db.run('UPDATE student_device_profiles SET last_seen_at = ? WHERE id = ?', now, deviceProfileId);
          res.json({
            deviceProfileId,
            deviceSecret,
            accounts: await getDeviceAccountsList(deviceProfileId),
          });
          return;
        }
      }

      const newId = crypto.randomUUID();
      const newSecret = generateOpaqueToken();
      await db.run(
        `INSERT INTO student_device_profiles (id, device_secret_hash, device_label, platform, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        newId,
        hashSecret(newSecret),
        typeof deviceLabel === 'string' ? deviceLabel.slice(0, 80) : 'جهاز المستخدم',
        typeof platform === 'string' ? platform.slice(0, 30) : 'web',
        now,
        now
      );

      res.status(201).json({
        deviceProfileId: newId,
        deviceSecret: newSecret,
        accounts: [],
      });
    })
  );

  app.post(
    '/api/device-accounts/link-current',
    authenticate,
    requireRoles('student', 'teacher', 'sheikh', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { deviceProfileId, deviceSecret } = req.body || {};
      if (typeof deviceProfileId !== 'string' || typeof deviceSecret !== 'string' || !deviceProfileId || !deviceSecret) {
        res.status(400).json({ error: 'بيانات تعريف الجهاز غير مكتملة.' });
        return;
      }

      const profile = await db.get<{ id: string; device_secret_hash: string }>(
        'SELECT id, device_secret_hash FROM student_device_profiles WHERE id = ?',
        deviceProfileId
      );
      if (!profile || !verifySecret(deviceSecret, profile.device_secret_hash)) {
        res.status(401).json({ error: 'تعريف الجهاز غير صالح.' });
        return;
      }

      if (req.auth!.kind === 'team') {
        const teamSettings = await db.get<{ is_enabled: number }>('SELECT is_enabled FROM team_access_settings WHERE id = 1');
        if (!teamSettings?.is_enabled) {
          res.status(403).json({ error: 'تم تعطيل دخول فريق التطوير مؤقتاً من قِبل مالك المنصة.' });
          return;
        }
        const now = new Date().toISOString();
        await db.run(
          `UPDATE student_device_profiles
           SET team_linked = 1,
               team_linked_at = COALESCE(team_linked_at, ?),
               team_last_switched_at = ?
           WHERE id = ?`,
          now,
          now,
          deviceProfileId
        );
      } else {
        try {
          await linkUserToDeviceProfile(deviceProfileId, req.auth!.userId!);
        } catch (err) {
          res.status(409).json({ error: err instanceof Error ? err.message : 'تعذر ربط الحساب بالجهاز.' });
          return;
        }
      }

      res.json({
        ok: true,
        accounts: await getDeviceAccountsList(deviceProfileId),
      });
    })
  );

  app.post(
    '/api/student-devices/add-account',
    ah(async (req, res) => {
      const { deviceProfileId, deviceSecret, username, password, accessCode, role: requestedRole, phone: requestedPhone } = req.body || {};
      if (typeof deviceProfileId !== 'string' || typeof deviceSecret !== 'string' || !deviceProfileId || !deviceSecret) {
        res.status(400).json({ error: 'بيانات تعريف الجهاز غير مكتملة.' });
        return;
      }

      const profile = await db.get<{ id: string; device_secret_hash: string }>(
        'SELECT id, device_secret_hash FROM student_device_profiles WHERE id = ?',
        deviceProfileId
      );

      if (!profile || !verifySecret(deviceSecret, profile.device_secret_hash)) {
        res.status(401).json({ error: 'تعريف الجهاز غير صالح.' });
        return;
      }

      if (requestedRole === 'team') {
        const teamCode = typeof accessCode === 'string' && accessCode.trim() ? accessCode : password;
        const result = await issueVerifiedTeamSession(req, res, teamCode);
        if (!result) return;

        await db.run(
          `UPDATE student_device_profiles
           SET team_linked = 1,
               team_linked_at = COALESCE(team_linked_at, ?),
               team_last_switched_at = ?
           WHERE id = ?`,
          result.nowIso,
          result.nowIso,
          deviceProfileId
        );

        res.json({
          token: result.token,
          role: 'team',
          label: result.label,
          user: null,
          accounts: await getDeviceAccountsList(deviceProfileId),
        });
        return;
      }

      if (typeof username !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: 'بيانات الجهاز أو الحساب غير مكتملة.' });
        return;
      }

      const ident = username.trim();
      const phoneCand = normalizePhone(typeof requestedPhone === 'string' && requestedPhone.trim() ? requestedPhone : ident);
      const roleFilter =
        requestedRole && ['student', 'teacher', 'sheikh'].includes(String(requestedRole))
          ? String(requestedRole)
          : null;

      const candidates = await db.all<{
        id: number;
        student_code: string | null;
        role: 'student' | 'teacher' | 'sheikh';
        full_name: string;
        phone: string | null;
        username: string | null;
        password_hash: string;
        status: string;
        specialization: string | null;
        experience_years: number | null;
        age: number | null;
        memorization_level: string | null;
        is_khatem: number;
        group_id: number | null;
        avatar_url: string | null;
        must_attend: number;
        parent_whatsapp: string | null;
        parent_relation: string | null;
        parent_whatsapp_linked: number;
      }>(
        `SELECT id, student_code, role, full_name, phone, username, password_hash, status,
                specialization, experience_years, age, memorization_level, is_khatem,
                group_id, avatar_url, must_attend, parent_whatsapp, parent_relation, parent_whatsapp_linked
         FROM users
         WHERE ${roleFilter ? 'role = ?' : "role IN ('student', 'teacher', 'sheikh')"}
           AND (LOWER(username) = LOWER(?) OR LOWER(student_code) = LOWER(?) OR full_name = ? OR phone = ?)`,
        ...(roleFilter ? [roleFilter] : []),
        ident,
        ident,
        ident,
        phoneCand || ident
      );

      const matchedUser = candidates.find((c) => verifySecret(password, c.password_hash));

      if (!matchedUser) {
        res.status(401).json({ error: 'بيانات الحساب أو كلمة المرور غير صحيحة.' });
        return;
      }
      if (matchedUser.status === 'pending') {
        res.status(403).json({ error: 'هذا الحساب قيد المراجعة وبانتظار موافقة الشيخ.' });
        return;
      }
      if (matchedUser.status !== 'active') {
        res.status(403).json({ error: 'هذا الحساب موقوف ولا يمكن إضافته حالياً.' });
        return;
      }

      try {
        await linkUserToDeviceProfile(deviceProfileId, matchedUser.id);
      } catch (err) {
        res.status(409).json({
          error: err instanceof Error ? err.message : 'تعذر إضافة الحساب على هذا الجهاز.',
        });
        return;
      }

      const token = await issueUserSession(matchedUser.id, deviceProfileId);
      setSessionCookie(req, res, token, 30 * 24 * 60 * 60);
      const { password_hash: _ph, ...safeUser } = matchedUser;

      res.json({
        token,
        user: safeUser,
        accounts: await getDeviceAccountsList(deviceProfileId),
      });
    })
  );

  app.post(
    '/api/student-devices/switch',
    ah(async (req, res) => {
      const { deviceProfileId, deviceSecret, targetStudentId, targetRole } = req.body || {};
      const targetUserId = Number(targetStudentId);
      const isTeamSwitch = targetRole === 'team' || targetUserId === -1;
      if (
        typeof deviceProfileId !== 'string' ||
        typeof deviceSecret !== 'string' ||
        (!isTeamSwitch && (!Number.isInteger(targetUserId) || targetUserId <= 0))
      ) {
        res.status(400).json({ error: 'بيانات التبديل غير مكتملة.' });
        return;
      }

      const profile = await db.get<{
        id: string;
        device_secret_hash: string;
        team_linked: number | null;
        team_linked_at: string | null;
      }>(
        'SELECT id, device_secret_hash, team_linked, team_linked_at FROM student_device_profiles WHERE id = ?',
        deviceProfileId
      );

      if (!profile || !verifySecret(deviceSecret, profile.device_secret_hash)) {
        res.status(401).json({ error: 'تعريف الجهاز غير صالح.' });
        return;
      }

      const prevToken = getBearerToken(req) || parseCookieToken(req);
      const now = new Date().toISOString();

      if (isTeamSwitch) {
        const teamSettings = await db.get<{ is_enabled: number; rotated_at: string | null }>(
          'SELECT is_enabled, rotated_at FROM team_access_settings WHERE id = 1'
        );
        const rotationValid =
          !teamSettings?.rotated_at ||
          (Boolean(profile.team_linked_at) && profile.team_linked_at! >= teamSettings.rotated_at);

        if (!profile.team_linked || !teamSettings?.is_enabled || !rotationValid) {
          res.status(403).json({
            error: 'حساب فريق العمل غير مرتبط بهذا الجهاز أو تم تحديث رمز الدخول. أضفه برمز الدخول المعتمد.',
          });
          return;
        }

        if (prevToken) {
          const prevHash = hashToken(prevToken);
          await db.run('UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ?', now, prevHash);
          await db.run('UPDATE team_sessions SET revoked_at = ? WHERE token_hash = ?', now, prevHash);
        }

        const expMs = Date.now() + 12 * 60 * 60 * 1000;
        const token = signSessionToken({
          kind: 'team',
          role: 'team',
          label: 'فريق التطوير والدعم الفني',
          exp: expMs,
        });
        const expiresAt = new Date(expMs).toISOString();
        const ip = getClientIp(req);
        const ua = String(req.headers['user-agent'] || '').slice(0, 200);

        const info = await db.run(
          `INSERT INTO team_sessions (token_hash, session_label, ip_address, user_agent, expires_at, created_at)
           VALUES (?, 'فريق التطوير والدعم الفني', ?, ?, ?, ?)`,
          hashToken(token),
          ip,
          ua,
          expiresAt,
          now
        );

        await db.run(
          'UPDATE student_device_profiles SET team_last_switched_at = ? WHERE id = ?',
          now,
          deviceProfileId
        );

        await logAudit({
          actorType: 'team',
          actorId: Number(info.lastInsertRowid),
          actorLabel: 'فريق التطوير والدعم الفني',
          action: 'team_switched_via_device',
          details: `تبديل سريع إلى لوحة فريق العمل من نفس الجهاز (${ip})`,
        });

        setSessionCookie(req, res, token, 12 * 60 * 60);
        res.json({
          token,
          role: 'team',
          label: 'فريق التطوير والدعم الفني',
          user: null,
          accounts: await getDeviceAccountsList(deviceProfileId),
        });
        return;
      }

      const link = await db.get(
        `SELECT id FROM student_device_accounts WHERE device_profile_id = ? AND student_id = ?`,
        deviceProfileId,
        targetUserId
      );

      if (!link) {
        res.status(403).json({ error: 'هذا الحساب غير مرتبط بهذا الجهاز.' });
        return;
      }

      const targetUser = await db.get<{
        id: number;
        role: 'sheikh' | 'teacher' | 'student';
        status: string;
        full_name: string;
      }>(
        `SELECT id, student_code, role, full_name, phone, username, status,
                specialization, experience_years, age, memorization_level, is_khatem,
                group_id, avatar_url, must_attend, parent_whatsapp, parent_relation, parent_whatsapp_linked
         FROM users WHERE id = ?`,
        targetUserId
      );

      if (!targetUser || targetUser.status !== 'active') {
        res.status(403).json({ error: 'هذا الحساب غير نشط حالياً.' });
        return;
      }

      if (prevToken) {
        const prevHash = hashToken(prevToken);
        await db.run('UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ?', now, prevHash);
        await db.run('UPDATE team_sessions SET revoked_at = ? WHERE token_hash = ?', now, prevHash);
      }

      await db.run(
        'UPDATE student_device_accounts SET last_switched_at = ? WHERE device_profile_id = ? AND student_id = ?',
        now,
        deviceProfileId,
        targetUser.id
      );

      const token = await issueUserSession(targetUser.id, deviceProfileId);
      setSessionCookie(req, res, token, 30 * 24 * 60 * 60);
      broadcastCommunityEvent('platform:data_changed', { reason: 'account_switch', userId: targetUser.id });
      res.json({
        token,
        role: targetUser.role,
        user: targetUser,
        accounts: await getDeviceAccountsList(deviceProfileId),
      });
    })
  );

  app.post(
    '/api/student-devices/remove-account',
    ah(async (req, res) => {
      const { deviceProfileId, deviceSecret, studentId, role: targetRole } = req.body || {};
      const isTeamRemoval = targetRole === 'team' || Number(studentId) === -1;
      if (typeof deviceProfileId !== 'string' || typeof deviceSecret !== 'string' || (!isTeamRemoval && !studentId)) {
        res.status(400).json({ error: 'بيانات غير مكتملة.' });
        return;
      }

      const profile = await db.get<{ id: string; device_secret_hash: string }>(
        'SELECT id, device_secret_hash FROM student_device_profiles WHERE id = ?',
        deviceProfileId
      );

      if (!profile || !verifySecret(deviceSecret, profile.device_secret_hash)) {
        res.status(401).json({ error: 'تعريف الجهاز غير صالح.' });
        return;
      }

      if (isTeamRemoval) {
        await db.run(
          `UPDATE student_device_profiles
           SET team_linked = 0, team_linked_at = NULL, team_last_switched_at = NULL
           WHERE id = ?`,
          deviceProfileId
        );
      } else {
        await db.run(
          'DELETE FROM student_device_accounts WHERE device_profile_id = ? AND student_id = ?',
          deviceProfileId,
          Number(studentId)
        );
      }

      res.json({
        ok: true,
        accounts: await getDeviceAccountsList(deviceProfileId),
      });
    })
  );

  // ---------------------------------------------------------------------------
  // TEAM IMPERSONATION ("VIEW STUDENT ACCOUNT")
  // ---------------------------------------------------------------------------
  app.post(
    '/api/team/impersonate/start',
    authenticate,
    requireRoles('team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { studentId, reason } = req.body || {};
      const student = await db.get<{ id: number; full_name: string; student_code: string }>(
        "SELECT id, full_name, student_code FROM users WHERE id = ? AND role = 'student'",
        Number(studentId)
      );

      if (!student) {
        res.status(404).json({ error: 'الطالب غير موجود.' });
        return;
      }

      const now = new Date().toISOString();
      await db.run(
        'UPDATE account_impersonation_sessions SET ended_at = ? WHERE team_session_id = ? AND ended_at IS NULL',
        now,
        req.auth!.teamSessionId
      );

      const info = await db.run(
        `INSERT INTO account_impersonation_sessions (team_session_id, student_id, reason, started_at)
         VALUES (?, ?, ?, ?)`,
        req.auth!.teamSessionId,
        student.id,
        typeof reason === 'string' && reason.trim() ? reason.trim() : 'فحص وتشخيص حساب الطالب',
        now
      );

      const impId = Number(info.lastInsertRowid);
      await logAudit({
        actorType: 'team',
        actorId: req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'impersonation_started',
        targetType: 'student',
        targetId: student.id,
        details: `بدء معاينة حساب الطالب ${student.full_name} (${student.student_code})`,
        impersonationSessionId: impId,
      });

      res.json({
        impersonationSessionId: impId,
        studentId: student.id,
        studentName: student.full_name,
        studentCode: student.student_code,
      });
    })
  );

  app.post(
    '/api/team/impersonate/end',
    authenticate,
    requireRoles('team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const impId = req.body?.impersonationSessionId || req.auth?.impersonation?.sessionId;
      if (impId) {
        await db.run(
          'UPDATE account_impersonation_sessions SET ended_at = ? WHERE id = ? AND team_session_id = ?',
          new Date().toISOString(),
          Number(impId),
          req.auth!.teamSessionId
        );
        await logAudit({
          actorType: 'team',
          actorId: req.auth!.teamSessionId,
          actorLabel: req.auth!.label,
          action: 'impersonation_ended',
          targetType: 'impersonation_session',
          targetId: impId,
          impersonationSessionId: Number(impId),
        });
      }
      res.json({ ok: true });
    })
  );

  // ---------------------------------------------------------------------------
  // STUDENT DASHBOARD & ACTIONS
  // ---------------------------------------------------------------------------
  app.get(
    '/api/student/dashboard',
    authenticate,
    ah(async (req: AuthenticatedRequest, res) => {
      let targetStudentId: number | null = null;
      if (req.auth!.role === 'student') {
        targetStudentId = req.auth!.userId!;
      } else if (req.auth!.role === 'team' && req.auth!.impersonation) {
        targetStudentId = req.auth!.impersonation.studentId;
      } else if ((req.auth!.role === 'team' || req.auth!.role === 'sheikh') && req.query.studentId) {
        targetStudentId = Number(req.query.studentId);
      }

      if (!targetStudentId) {
        res.status(403).json({ error: 'لم يتم تحديد حساب الطالب.' });
        return;
      }

      const student = await db.get(
        `SELECT u.id, u.student_code, u.full_name, u.phone, u.username, u.status,
                u.age, u.memorization_level, u.is_khatem, u.group_id, u.avatar_url, u.created_at,
                u.parent_whatsapp, u.parent_relation, u.parent_whatsapp_linked,
                u.telegram_chat_id, u.telegram_username, u.telegram_linked_at,
                g.name as group_name, g.schedule_days, t.full_name as teacher_name
         FROM users u
         LEFT JOIN groups g ON g.id = u.group_id
         LEFT JOIN users t ON t.id = g.teacher_id
         WHERE u.id = ? AND u.role = 'student'`,
        targetStudentId
      );

      if (!student) {
        res.status(404).json({ error: 'حساب الطالب غير موجود.' });
        return;
      }

      const platformSettings = await db.get<{ ai_enabled: number; academy_name: string }>(
        'SELECT ai_enabled, academy_name FROM platform_settings WHERE id = 1'
      );
      const waSettings = await getWhatsAppSettings();
      const botToken = getEffectiveTelegramBotToken(waSettings);
      const botUsername = (waSettings.telegram_bot_username || '').trim();
      const telegramStartToken = createStudentTelegramStartToken(targetStudentId);
      const telegramConnectUrl = botUsername
        ? `https://t.me/${botUsername}?start=${telegramStartToken}`
        : null;

      const points = await getStudentPointsSummary(targetStudentId);
      const memorization = await db.all(
        `SELECT * FROM memorization_records WHERE student_id = ? ORDER BY recorded_date DESC, id DESC`,
        targetStudentId
      );
      const wirds = await db.all(
        `SELECT * FROM student_wirds
         WHERE student_id = ?
         ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, target_date DESC, id DESC
         LIMIT 120`,
        targetStudentId
      );
      const attendance = await db.all(
        `SELECT * FROM attendance_records WHERE student_id = ? ORDER BY attendance_date DESC`,
        targetStudentId
      );
      const assignments = await db.all(
        `SELECT a.* FROM assignments a
         JOIN users u ON u.id = ?
         WHERE a.student_id = u.id OR (a.student_id IS NULL AND a.group_id = u.group_id)
         ORDER BY a.due_date ASC`,
        targetStudentId
      );
      const rewards = await db.all('SELECT * FROM rewards WHERE is_active = 1 ORDER BY points_cost ASC');
      const rewardRequests = await db.all(
        `SELECT rr.*, r.title as reward_title
         FROM reward_requests rr
         JOIN rewards r ON r.id = rr.reward_id
         WHERE rr.student_id = ?
         ORDER BY rr.created_at DESC`,
        targetStudentId
      );
      const notifications = await db.all(
        `SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30`,
        targetStudentId
      );

      res.json({
        student,
        academyName: platformSettings?.academy_name || 'إدارة مكتب الشيخ عماره السعدني رحمه الله',
        telegram: {
          configured: Boolean(botToken && botUsername),
          enabled: Boolean(waSettings.telegram_enabled),
          botUsername: botUsername || null,
          botLink: botUsername ? `https://t.me/${botUsername}` : null,
          connectUrl: telegramConnectUrl,
        },
        points,
        memorization,
        wirds,
        attendance,
        assignments,
        rewards,
        rewardRequests,
        notifications,
        aiEnabled: Boolean(platformSettings?.ai_enabled),
        impersonated: Boolean(req.auth!.impersonation),
      });
    })
  );

  app.patch(
    '/api/student/parent-whatsapp',
    authenticate,
    requireRoles('student', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const targetStudentId =
        req.auth!.role === 'student'
          ? req.auth!.userId!
          : req.auth!.impersonation?.studentId;

      if (!targetStudentId) {
        res.status(403).json({ error: 'لم يتم تحديد حساب الطالب.' });
        return;
      }

      const { parentWhatsapp, parentRelation } = req.body || {};
      if (typeof parentWhatsapp !== 'string' || !isValidWhatsAppPhone(parentWhatsapp)) {
        res.status(400).json({
          error: 'يرجى إدخال رقم واتساب صحيح (مثال: 010xxxxxxxx أو بكود الدولة).',
        });
        return;
      }

      const normalized = normalizeWhatsAppPhone(parentWhatsapp);
      const allowedRelations = ['الطالب نفسه', 'الأب', 'الأم', 'ولي الأمر'];
      const cleanRelation =
        typeof parentRelation === 'string' && allowedRelations.includes(parentRelation.trim())
          ? parentRelation.trim()
          : 'الطالب نفسه';
      const now = new Date().toISOString();

      await db.run(
        `UPDATE users
         SET parent_whatsapp = ?, parent_relation = ?, parent_whatsapp_linked = 1, updated_at = ?
         WHERE id = ? AND role = 'student'`,
        normalized,
        cleanRelation,
        now,
        targetStudentId
      );

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'student_linked_parent_whatsapp',
        targetType: 'student',
        targetId: targetStudentId,
        details: `صاحب الرقم: ${cleanRelation} | الرقم: ${normalized}`,
      });

      const instantReport = await sendImmediateDetailedReportToStudent(targetStudentId).catch((err) => ({
        sent: false,
        error: err instanceof Error ? err.message : 'تعذر إرسال التقرير حالياً.',
      }));

      const updatedUser = await db.get(
        `SELECT id, student_code, role, full_name, phone, username, status,
                specialization, experience_years, age, memorization_level, is_khatem,
                group_id, avatar_url, must_attend, parent_whatsapp, parent_relation, parent_whatsapp_linked
         FROM users WHERE id = ?`,
        targetStudentId
      );

      broadcastCommunityEvent('platform:data_changed', { reason: 'parent_whatsapp_linked', studentId: targetStudentId });
      res.json({
        ok: true,
        parent_whatsapp: normalized,
        parent_relation: cleanRelation,
        parent_whatsapp_linked: 1,
        reportSent: instantReport.sent,
        reportError: instantReport.error || null,
        user: updatedUser,
      });
    })
  );

  app.post(
    '/api/student/send-whatsapp-report',
    authenticate,
    requireRoles('student', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const targetStudentId =
        req.auth!.role === 'student'
          ? req.auth!.userId!
          : req.auth!.impersonation?.studentId;

      if (!targetStudentId) {
        res.status(403).json({ error: 'لم يتم تحديد حساب الطالب.' });
        return;
      }

      const result = await sendImmediateDetailedReportToStudent(targetStudentId);
      if (!result.sent) {
        res.status(400).json({ error: result.error || 'تعذر إرسال التقرير على الواتساب حالياً.' });
        return;
      }

      res.json({ ok: true, recipient: result.recipient });
    })
  );

  app.post(
    '/api/student/send-telegram-report',
    authenticate,
    requireRoles('student', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const targetStudentId =
        req.auth!.role === 'student'
          ? req.auth!.userId!
          : req.auth!.impersonation?.studentId;

      if (!targetStudentId) {
        res.status(403).json({ error: 'لم يتم تحديد حساب الطالب.' });
        return;
      }

      const result = await sendTelegramWeeklyReportsToParents({
        force: true,
        onlyStudentId: targetStudentId,
        actorLabel: req.auth!.label,
      });
      if (result.sentCount === 0) {
        res.status(400).json({
          error:
            result.errors[0]?.error ||
            result.skippedReason ||
            'يرجى ربط حساب تليجرام أولاً عبر الزر المخصص.',
        });
        return;
      }

      res.json({ ok: true });
    })
  );

  app.post(
    '/api/student/reward-requests',
    authenticate,
    requireRoles('student', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const studentId =
        req.auth!.role === 'student'
          ? req.auth!.userId!
          : req.auth!.impersonation?.studentId || Number(req.body?.studentId);
      const rewardId = Number(req.body?.rewardId);
      if (!studentId || !rewardId) {
        res.status(400).json({ error: 'يرجى تحديد المكافأة.' });
        return;
      }

      const reward = await db.get<{ id: number; title: string; points_cost: number; stock: number }>(
        'SELECT * FROM rewards WHERE id = ? AND is_active = 1',
        rewardId
      );
      if (!reward) {
        res.status(404).json({ error: 'المكافأة غير متوفرة.' });
        return;
      }
      if (reward.stock <= 0) {
        res.status(409).json({ error: 'نفذت الكمية المتاحة لهذه المكافأة.' });
        return;
      }

      const summary = await getStudentPointsSummary(studentId);
      if (summary.balance < reward.points_cost) {
        res.status(409).json({ error: `رصيدك الحالي (${summary.balance}) لا يكفي لطلب هذه المكافأة (${reward.points_cost} نقطة).` });
        return;
      }

      const now = new Date().toISOString();
      const info = await db.run(
        `INSERT INTO reward_requests (student_id, reward_id, points_cost, status, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, ?)`,
        studentId,
        rewardId,
        reward.points_cost,
        now,
        now
      );

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'reward_requested',
        targetType: 'reward_request',
        targetId: Number(info.lastInsertRowid),
        details: `طلب مكافأة: ${reward.title} (${reward.points_cost} نقطة)`,
        impersonationSessionId: req.auth!.impersonation?.sessionId ?? null,
      });

      res.status(201).json({ ok: true, id: Number(info.lastInsertRowid) });
    })
  );

  // ---------------------------------------------------------------------------
  // PLATFORM-WIDE STUDENT LEADERBOARD (RANKED BY POINTS)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/leaderboard',
    authenticate,
    ah(async (req: AuthenticatedRequest, res) => {
      const rawRows = await db.all<{
        id: number;
        student_code: string | null;
        full_name: string;
        group_id: number | null;
        group_name: string | null;
        is_khatem: number | null;
        status: string;
        avatar_url: string | null;
        points_balance: number | string;
        memorization_points: number | string;
        rewards_points: number | string;
        deduction_points: number | string;
        present_days: number | string;
      }>(
        `SELECT
          u.id,
          u.student_code,
          u.full_name,
          u.group_id,
          g.name AS group_name,
          u.is_khatem,
          u.status,
          u.avatar_url,
          COALESCE((SELECT SUM(pt.amount) FROM points_transactions pt WHERE pt.student_id = u.id), 0) AS points_balance,
          COALESCE((SELECT SUM(pt.amount) FROM points_transactions pt WHERE pt.student_id = u.id AND pt.category = 'memorization'), 0) AS memorization_points,
          COALESCE((SELECT SUM(pt.amount) FROM points_transactions pt WHERE pt.student_id = u.id AND pt.category = 'reward'), 0) AS rewards_points,
          COALESCE((SELECT ABS(SUM(CASE WHEN pt.amount < 0 THEN pt.amount ELSE 0 END)) FROM points_transactions pt WHERE pt.student_id = u.id), 0) AS deduction_points,
          COALESCE((SELECT COUNT(*) FROM attendance_records ar WHERE ar.student_id = u.id AND ar.status = 'present'), 0) AS present_days
         FROM users u
         LEFT JOIN groups g ON g.id = u.group_id
         WHERE u.role = 'student'`
      );

      const groups = await db.all<{ id: number; name: string }>(
        'SELECT id, name FROM groups ORDER BY id ASC'
      );

      const normalized = rawRows
        .map((row) => ({
          id: Number(row.id),
          student_code: row.student_code || '',
          full_name: row.full_name,
          group_id: row.group_id ? Number(row.group_id) : null,
          group_name: row.group_name || null,
          is_khatem: Number(row.is_khatem) ? 1 : 0,
          status: row.status || 'active',
          avatar_url: row.avatar_url || null,
          points_balance: Number(row.points_balance) || 0,
          memorization_points: Number(row.memorization_points) || 0,
          rewards_points: Number(row.rewards_points) || 0,
          deduction_points: Number(row.deduction_points) || 0,
          present_days: Number(row.present_days) || 0,
        }))
        .sort((a, b) => {
          if (b.points_balance !== a.points_balance) return b.points_balance - a.points_balance;
          if (b.memorization_points !== a.memorization_points) return b.memorization_points - a.memorization_points;
          if (b.present_days !== a.present_days) return b.present_days - a.present_days;
          return a.id - b.id;
        });

      let currentRank = 1;
      const entries = normalized.map((item, idx) => {
        if (idx > 0 && item.points_balance < normalized[idx - 1].points_balance) {
          currentRank = idx + 1;
        }
        return {
          ...item,
          rank: currentRank,
        };
      });

      const currentUserId =
        req.auth!.impersonation?.studentId ??
        (req.auth!.role === 'student' ? req.auth!.userId ?? null : null);

      const currentStudentEntry = currentUserId
        ? entries.find((e) => e.id === currentUserId) || null
        : null;

      const totalPointsSum = entries.reduce((acc, e) => acc + e.points_balance, 0);

      res.json({
        entries,
        groups,
        currentUserId,
        summary: {
          totalStudents: entries.length,
          activeStudents: entries.filter((e) => e.status === 'active').length,
          highestPoints: entries.length > 0 ? entries[0].points_balance : 0,
          averagePoints: entries.length > 0 ? Math.round(totalPointsSum / entries.length) : 0,
          currentStudentRank: currentStudentEntry ? currentStudentEntry.rank : null,
          currentStudentPoints: currentStudentEntry ? currentStudentEntry.points_balance : null,
        },
      });
    })
  );

  // ---------------------------------------------------------------------------
  // INTERNAL STUDENT SUPPORT CHAT
  // ---------------------------------------------------------------------------
  app.get(
    '/api/support/conversations',
    authenticate,
    ah(async (req: AuthenticatedRequest, res) => {
      const auth = req.auth!;
      if (auth.role === 'teacher') {
        res.status(403).json({ error: 'المعلمون غير مخولين بالوصول لمحادثات دعم المنصة الخاصة بالطلاب.' });
        return;
      }

      if (auth.role === 'student') {
        const convs = await db.all(
          `SELECT c.*,
            (SELECT body FROM student_support_messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) as last_message,
            (SELECT COUNT(*) FROM student_support_messages m WHERE m.conversation_id = c.id AND m.sender_role != 'student' AND m.is_read_by_student = 0) as unread_count
           FROM student_support_conversations c
           WHERE c.student_id = ?
           ORDER BY c.last_message_at DESC`,
          auth.userId
        );
        res.json({ conversations: convs });
        return;
      }

      const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

      let convs = await db.all<Record<string, unknown>>(
        `SELECT c.*, u.full_name as student_name, u.student_code, u.username as student_username,
          (SELECT body FROM student_support_messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) as last_message,
          (SELECT COUNT(*) FROM student_support_messages m WHERE m.conversation_id = c.id AND m.sender_role = 'student' AND m.is_read_by_team = 0) as unread_count
         FROM student_support_conversations c
         JOIN users u ON u.id = c.student_id
         ORDER BY c.last_message_at DESC`
      );

      if (statusFilter === 'open' || statusFilter === 'resolved') {
        convs = convs.filter((c) => c.status === statusFilter);
      } else if (statusFilter === 'unread') {
        convs = convs.filter((c) => Number(c.unread_count) > 0);
      }

      if (search) {
        const q = search.toLowerCase();
        convs = convs.filter(
          (c) =>
            String(c.subject || '').toLowerCase().includes(q) ||
            String(c.student_name || '').toLowerCase().includes(q) ||
            String(c.student_code || '').toLowerCase().includes(q) ||
            String(c.student_username || '').toLowerCase().includes(q)
        );
      }

      res.json({ conversations: convs });
    })
  );

  app.post(
    '/api/support/conversations',
    authenticate,
    requireRoles('student', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const auth = req.auth!;
      const studentId = auth.role === 'student' ? auth.userId! : auth.impersonation?.studentId || Number(req.body?.studentId);
      const { subject, message, attachments } = req.body || {};

      if (!studentId) {
        res.status(400).json({ error: 'لم يتم تحديد حساب الطالب.' });
        return;
      }
      if (typeof subject !== 'string' || subject.trim().length < 2) {
        res.status(400).json({ error: 'يرجى كتابة عنوان مختصر للمشكلة.' });
        return;
      }
      if (typeof message !== 'string' || message.trim().length < 1) {
        res.status(400).json({ error: 'يرجى كتابة تفاصيل الرسالة.' });
        return;
      }

      const validAtts = Array.isArray(attachments)
        ? attachments.map(validateAttachment).filter((x): x is NonNullable<typeof x> => x !== null)
        : [];

      const now = new Date().toISOString();
      const result = await db.transaction(async (tx) => {
        const convInfo = await tx.run(
          `INSERT INTO student_support_conversations (student_id, subject, status, last_message_at, created_at, updated_at)
           VALUES (?, ?, 'open', ?, ?, ?)`,
          studentId,
          subject.trim(),
          now,
          now,
          now
        );
        const convId = Number(convInfo.lastInsertRowid);

        const senderRole = auth.role === 'student' ? 'student' : 'team';
        const msgInfo = await tx.run(
          `INSERT INTO student_support_messages (
            conversation_id, sender_role, sender_user_id, sender_label, body,
            is_read_by_student, is_read_by_team, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          convId,
          senderRole,
          auth.userId ?? null,
          auth.label,
          message.trim(),
          senderRole === 'student' ? 1 : 0,
          senderRole === 'student' ? 0 : 1,
          now
        );
        const msgId = Number(msgInfo.lastInsertRowid);

        for (const att of validAtts) {
          await tx.run(
            `INSERT INTO student_support_attachments (message_id, file_name, mime_type, data_url, size_bytes, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            msgId,
            att.fileName,
            att.mimeType,
            att.dataUrl,
            att.sizeBytes,
            now
          );
        }

        return { convId, msgId };
      });

      broadcastSupportEvent(studentId, 'support:conversation_created', {
        conversationId: result.convId,
        studentId,
      });

      res.status(201).json({ conversationId: result.convId, messageId: result.msgId });
    })
  );

  app.get(
    '/api/support/conversations/:id',
    authenticate,
    ah(async (req: AuthenticatedRequest, res) => {
      const auth = req.auth!;
      if (auth.role === 'teacher') {
        res.status(403).json({ error: 'غير مصرح.' });
        return;
      }

      const convId = Number(req.params.id);
      const conv = await db.get<Record<string, unknown> & { student_id: number }>(
        `SELECT c.*, u.full_name as student_name, u.student_code, u.username as student_username
         FROM student_support_conversations c
         JOIN users u ON u.id = c.student_id
         WHERE c.id = ?`,
        convId
      );

      if (!conv) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      if (auth.role === 'student' && conv.student_id !== auth.userId) {
        res.status(403).json({ error: 'لا يمكنك الوصول إلى محادثة طالب آخر.' });
        return;
      }

      if (auth.role === 'student') {
        await db.run(
          `UPDATE student_support_messages SET is_read_by_student = 1
           WHERE conversation_id = ? AND sender_role != 'student' AND is_read_by_student = 0`,
          convId
        );
      } else {
        await db.run(
          `UPDATE student_support_messages SET is_read_by_team = 1
           WHERE conversation_id = ? AND sender_role = 'student' AND is_read_by_team = 0`,
          convId
        );
      }

      broadcastSupportEvent(conv.student_id, 'support:read', { conversationId: convId, readerRole: auth.role });

      const messages = await db.all<Record<string, unknown> & { id: number }>(
        `SELECT * FROM student_support_messages WHERE conversation_id = ? ORDER BY created_at ASC, id ASC`,
        convId
      );

      const attachments = await db.all<Record<string, unknown> & { message_id: number }>(
        `SELECT a.* FROM student_support_attachments a
         JOIN student_support_messages m ON m.id = a.message_id
         WHERE m.conversation_id = ?`,
        convId
      );

      const msgWithAtts = messages.map((m) => ({
        ...m,
        attachments: attachments.filter((a) => a.message_id === m.id),
      }));

      const internalNotes =
        auth.role === 'team' || auth.role === 'sheikh'
          ? await db.all(
              'SELECT * FROM student_support_internal_notes WHERE conversation_id = ? ORDER BY created_at DESC',
              convId
            )
          : [];

      res.json({
        conversation: conv,
        messages: msgWithAtts,
        internalNotes,
      });
    })
  );

  app.post(
    '/api/support/conversations/:id/messages',
    authenticate,
    ah(async (req: AuthenticatedRequest, res) => {
      const auth = req.auth!;
      if (auth.role === 'teacher') {
        res.status(403).json({ error: 'غير مصرح.' });
        return;
      }

      const convId = Number(req.params.id);
      const conv = await db.get<{ id: number; student_id: number; status: string }>(
        'SELECT * FROM student_support_conversations WHERE id = ?',
        convId
      );

      if (!conv) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      if (auth.role === 'student' && conv.student_id !== auth.userId) {
        res.status(403).json({ error: 'غير مصرح لك بالكتابة في هذه المحادثة.' });
        return;
      }

      const { body, attachments } = req.body || {};
      const validAtts = Array.isArray(attachments)
        ? attachments.map(validateAttachment).filter((x): x is NonNullable<typeof x> => x !== null)
        : [];

      if ((typeof body !== 'string' || body.trim().length === 0) && validAtts.length === 0) {
        res.status(400).json({ error: 'يرجى كتابة رسالة أو إرفاق صورة.' });
        return;
      }

      const now = new Date().toISOString();
      const senderRole = auth.role === 'student' ? 'student' : auth.role === 'sheikh' ? 'sheikh' : 'team';

      const inserted = await db.transaction(async (tx) => {
        const msgInfo = await tx.run(
          `INSERT INTO student_support_messages (
            conversation_id, sender_role, sender_user_id, sender_label, body,
            is_read_by_student, is_read_by_team, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          convId,
          senderRole,
          auth.userId ?? null,
          auth.label,
          typeof body === 'string' ? body.trim() : '',
          senderRole === 'student' ? 1 : 0,
          senderRole === 'student' ? 0 : 1,
          now
        );

        const msgId = Number(msgInfo.lastInsertRowid);
        const savedAtts = [];
        for (const att of validAtts) {
          const aInfo = await tx.run(
            `INSERT INTO student_support_attachments (message_id, file_name, mime_type, data_url, size_bytes, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            msgId,
            att.fileName,
            att.mimeType,
            att.dataUrl,
            att.sizeBytes,
            now
          );
          savedAtts.push({ id: Number(aInfo.lastInsertRowid), message_id: msgId, ...att, created_at: now });
        }

        await tx.run(
          'UPDATE student_support_conversations SET last_message_at = ?, updated_at = ? WHERE id = ?',
          now,
          now,
          convId
        );

        return {
          id: msgId,
          conversation_id: convId,
          sender_role: senderRole,
          sender_user_id: auth.userId ?? null,
          sender_label: auth.label,
          body: typeof body === 'string' ? body.trim() : '',
          is_read_by_student: senderRole === 'student' ? 1 : 0,
          is_read_by_team: senderRole === 'student' ? 0 : 1,
          created_at: now,
          attachments: savedAtts,
        };
      });

      broadcastSupportEvent(conv.student_id, 'support:message', inserted);

      if (senderRole !== 'student') {
        await createNotification({
          userId: conv.student_id,
          title: 'رد جديد من فريق دعم المنصة',
          body: `تم إرسال رد جديد في تذكرة الدعم #${convId}.`,
          type: 'info',
        });
      }

      res.status(201).json({ message: inserted });
    })
  );

  app.patch(
    '/api/support/conversations/:id',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const convId = Number(req.params.id);
      const conv = await db.get<{ id: number; student_id: number }>(
        'SELECT id, student_id FROM student_support_conversations WHERE id = ?',
        convId
      );

      if (!conv) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      const { status, assignedTo } = req.body || {};
      const now = new Date().toISOString();
      if (status === 'open' || status === 'resolved') {
        await db.run(
          'UPDATE student_support_conversations SET status = ?, updated_at = ? WHERE id = ?',
          status,
          now,
          convId
        );
      }
      if (typeof assignedTo === 'string') {
        await db.run(
          'UPDATE student_support_conversations SET assigned_to = ?, updated_at = ? WHERE id = ?',
          assignedTo.trim() || null,
          now,
          convId
        );
      }

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'support_conversation_updated',
        targetType: 'support_conversation',
        targetId: convId,
        details: `الحالة: ${status || '-'} | المسؤول: ${assignedTo || '-'}`,
      });

      broadcastSupportEvent(conv.student_id, 'support:status', { conversationId: convId, status, assignedTo });
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/support/conversations/:id/notes',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const convId = Number(req.params.id);
      const { note } = req.body || {};
      if (typeof note !== 'string' || !note.trim()) {
        res.status(400).json({ error: 'يرجى كتابة نص الملاحظة الداخلية.' });
        return;
      }
      const now = new Date().toISOString();
      const info = await db.run(
        `INSERT INTO student_support_internal_notes (conversation_id, author_label, note, created_at)
         VALUES (?, ?, ?, ?)`,
        convId,
        req.auth!.label,
        note.trim(),
        now
      );

      res.status(201).json({
        note: {
          id: Number(info.lastInsertRowid),
          conversation_id: convId,
          author_label: req.auth!.label,
          note: note.trim(),
          created_at: now,
        },
      });
    })
  );

  // ---------------------------------------------------------------------------
  // TEAM & SHEIKH & TEACHER MANAGEMENT ENDPOINTS
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/overview',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req: AuthenticatedRequest, res) => {
      const todayCairo = getAcademyDateString();

      const nowIso = new Date().toISOString();
      const [students, teachers, groups] = await Promise.all([
        db.all<Record<string, unknown>>(
          `SELECT u.id, u.student_code, u.full_name, u.phone, u.username, u.status,
                  u.age, u.memorization_level, u.is_khatem, u.group_id, u.must_attend, u.created_at,
                  u.parent_whatsapp, u.parent_relation, u.parent_whatsapp_linked,
                  u.telegram_chat_id, u.telegram_username, u.telegram_linked_at,
                  g.name as group_name,
                  COALESCE((SELECT SUM(amount) FROM points_transactions pt WHERE pt.student_id = u.id), 0) as points_balance,
                  (SELECT MAX(us.created_at) FROM user_sessions us WHERE us.user_id = u.id) as last_login_at,
                  (SELECT COUNT(*) FROM user_sessions us WHERE us.user_id = u.id AND us.revoked_at IS NULL AND us.expires_at > ?) as active_session_count
           FROM users u
           LEFT JOIN groups g ON g.id = u.group_id
           WHERE u.role = 'student'
           ORDER BY u.created_at DESC`,
          nowIso
        ),
        db.all<Record<string, unknown>>(
          `SELECT id, full_name, phone, username, status, specialization, experience_years, created_at
           FROM users WHERE role = 'teacher'
           ORDER BY created_at DESC`
        ),
        db.all(
          `SELECT g.*, t.full_name as teacher_name,
            (SELECT COUNT(*) FROM users u WHERE u.group_id = g.id AND u.role = 'student') as student_count
           FROM groups g
           LEFT JOIN users t ON t.id = g.teacher_id
           ORDER BY g.id ASC`
        ),
      ]);

      const [absRow, absDedRow, ptsAwardRow, ptsDedRow] = await Promise.all([
        db.get<{ c: number }>(`SELECT COUNT(*) as c FROM attendance_records WHERE attendance_date = ? AND status = 'absent'`, todayCairo),
        db.get<{ s: number }>(
          `SELECT COALESCE(ABS(SUM(amount)), 0) as s
           FROM points_transactions
           WHERE category = 'absence_deduction' AND attendance_date = ?`,
          todayCairo
        ),
        db.get<{ s: number }>(
          `SELECT COALESCE(SUM(amount), 0) as s
           FROM points_transactions
           WHERE amount > 0 AND substr(created_at, 1, 10) = ?`,
          todayCairo
        ),
        db.get<{ s: number }>(
          `SELECT COALESCE(ABS(SUM(amount)), 0) as s
           FROM points_transactions
           WHERE amount < 0 AND substr(created_at, 1, 10) = ?`,
          todayCairo
        ),
      ]);

      const todayAbsences = Number(absRow?.c || 0);
      const todayAbsenceDeductions = Number(absDedRow?.s || 0);
      const todayPointsAwarded = Number(ptsAwardRow?.s || 0);
      const todayPointsDeducted = Number(ptsDedRow?.s || 0);

      const [openSupportRow, unreadSupportRow, settings, holidays, rewards] = await Promise.all([
        db.get<{ c: number }>(`SELECT COUNT(*) as c FROM student_support_conversations WHERE status = 'open'`),
        db.get<{ c: number }>(
          `SELECT COUNT(*) as c FROM student_support_messages
           WHERE sender_role = 'student' AND is_read_by_team = 0`
        ),
        db.get('SELECT * FROM platform_settings WHERE id = 1'),
        db.all('SELECT * FROM official_holidays ORDER BY holiday_date DESC'),
        db.all('SELECT * FROM rewards ORDER BY id ASC'),
      ]);

      const openSupport = Number(openSupportRow?.c || 0);
      const unreadSupport = Number(unreadSupportRow?.c || 0);

      const [rewardRequests, todayAttendance, recentMemorization, assignments] = await Promise.all([
        db.all(
          `SELECT rr.*, u.full_name as student_name, u.student_code, r.title as reward_title
           FROM reward_requests rr
           JOIN users u ON u.id = rr.student_id
           JOIN rewards r ON r.id = rr.reward_id
           ORDER BY rr.created_at DESC`
        ),
        db.all(
          `SELECT ar.*, u.full_name as student_name, u.student_code
           FROM attendance_records ar
           JOIN users u ON u.id = ar.student_id
           WHERE ar.attendance_date = ?
           ORDER BY ar.updated_at DESC`,
          todayCairo
        ),
        db.all(
          `SELECT m.*, u.full_name as student_name, u.student_code, g.name as group_name
           FROM memorization_records m
           JOIN users u ON u.id = m.student_id
           LEFT JOIN groups g ON g.id = m.group_id
           ORDER BY m.recorded_date DESC, m.id DESC
           LIMIT 60`
        ),
        db.all(
          `SELECT a.*, g.name as group_name, u.full_name as student_name
           FROM assignments a
           LEFT JOIN groups g ON g.id = a.group_id
           LEFT JOIN users u ON u.id = a.student_id
           ORDER BY a.due_date ASC, a.id DESC`
        ),
      ]);

      const stats = {
        totalStudents: students.length,
        activeStudents: students.filter((s) => s.status === 'active').length,
        suspendedStudents: students.filter((s) => s.status === 'suspended').length,
        totalTeachers: teachers.length,
        pendingTeachers: teachers.filter((t) => t.status === 'pending').length,
        todayAbsences,
        todayAbsenceDeductions,
        todayPointsAwarded,
        todayPointsDeducted,
        openSupport,
        unreadSupport,
        todayCairo,
      };

      const extra: Record<string, unknown> = {};
      if (req.auth!.role === 'team' || req.auth!.role === 'sheikh') {
        const [auditLogs, technicalLogs, impersonationLogs, absenceLedger] = await Promise.all([
          db.all('SELECT * FROM team_audit_logs ORDER BY created_at DESC LIMIT 100'),
          db.all('SELECT * FROM technical_logs ORDER BY created_at DESC LIMIT 80'),
          db.all(
            `SELECT i.*, u.full_name as student_name, u.student_code
             FROM account_impersonation_sessions i
             JOIN users u ON u.id = i.student_id
             ORDER BY i.started_at DESC LIMIT 40`
          ),
          db.all(
            `SELECT adt.*, u.full_name as student_name, u.student_code
             FROM absence_deduction_transactions adt
             JOIN users u ON u.id = adt.student_id
             ORDER BY adt.created_at DESC LIMIT 80`
          ),
        ]);
        const [teamAccessInfo, sheikhOwner] = await Promise.all([
          db.get(`SELECT is_enabled, rotated_at, updated_at FROM team_access_settings WHERE id = 1`),
          db.get(`SELECT id, full_name, phone, status, created_at FROM users WHERE role = 'sheikh' LIMIT 1`),
        ]);
        extra.auditLogs = auditLogs;
        extra.technicalLogs = technicalLogs;
        extra.impersonationLogs = impersonationLogs;
        extra.absenceLedger = absenceLedger;
        extra.teamAccessInfo = teamAccessInfo;
        extra.sheikhOwner = sheikhOwner;
      }

      const studentWirds = await db.all(
        `SELECT w.*, u.full_name as student_name, u.student_code, u.is_khatem
         FROM student_wirds w
         JOIN users u ON u.id = w.student_id
         ORDER BY CASE WHEN w.status = 'pending' THEN 0 ELSE 1 END, w.target_date DESC, w.id DESC
         LIMIT 250`
      );

      res.json({
        stats,
        students,
        teachers,
        groups,
        settings,
        holidays,
        rewards,
        rewardRequests,
        todayAttendance,
        recentMemorization,
        studentWirds,
        assignments,
        dbInfo: {
          engine: isPostgresMode() ? 'postgresql' : 'sqlite',
          envName: getActivePostgresEnvName(),
          serverless: isServerlessRuntime(),
        },
        ...extra,
      });
    })
  );

  // ---------------------------------------------------------------------------
  // USER MANAGEMENT (WITH STRICT OWNER PROTECTION)
  // ---------------------------------------------------------------------------
  app.post(
    '/api/admin/students',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { fullName, phone, parentWhatsapp, parentRelation, age, memorizationLevel, isKhatem, groupId, password } = req.body || {};
      if (typeof fullName !== 'string' || fullName.trim().length < 3 || typeof password !== 'string' || password.length < 6) {
        res.status(400).json({ error: 'يرجى إدخال اسم الطالب وكلمة مرور (6 أحرف على الأقل).' });
        return;
      }

      const rawParentWa = typeof parentWhatsapp === 'string' ? parentWhatsapp.trim() : '';
      let normalizedParentWa: string | null = null;
      let cleanParentRel: string | null = null;
      let parentLinked = 0;
      if (rawParentWa) {
        if (!isValidWhatsAppPhone(rawParentWa)) {
          res.status(400).json({ error: 'رقم واتساب ولي الأمر غير صالح.' });
          return;
        }
        normalizedParentWa = normalizeWhatsAppPhone(rawParentWa);
        cleanParentRel =
          typeof parentRelation === 'string' && ['الأب', 'الأم', 'ولي الأمر'].includes(parentRelation.trim())
            ? parentRelation.trim()
            : 'ولي الأمر';
        parentLinked = 1;
      }

      const username = await generateUniqueUsername('std');
      const studentCode = await generateUniqueStudentCode();
      const now = new Date().toISOString();
      const khatemFlag =
        typeof isKhatem === 'boolean'
          ? isKhatem
            ? 1
            : 0
          : typeof memorizationLevel === 'string' && memorizationLevel.includes('خاتم') && !memorizationLevel.includes('غير')
          ? 1
          : 0;
      const levelText =
        khatemFlag === 1
          ? 'خاتم للقرآن الكريم'
          : typeof memorizationLevel === 'string' && memorizationLevel.trim()
          ? memorizationLevel.trim()
          : 'غير خاتم';

      const info = await db.run(
        `INSERT INTO users (
          student_code, role, full_name, phone, username, password_hash, status,
          age, memorization_level, is_khatem, group_id, must_attend,
          parent_whatsapp, parent_relation, parent_whatsapp_linked, created_at, updated_at
        ) VALUES (?, 'student', ?, ?, ?, ?, 'active', ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        studentCode,
        fullName.trim(),
        normalizePhone(String(phone || '000000000')),
        username,
        hashSecret(password),
        Number(age) || 12,
        levelText,
        khatemFlag,
        groupId ? Number(groupId) : null,
        normalizedParentWa,
        cleanParentRel,
        parentLinked,
        now,
        now
      );

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'admin_created_student',
        targetType: 'student',
        targetId: Number(info.lastInsertRowid),
        details: `${fullName.trim()} (${studentCode} · ${username})`,
      });

      res.status(201).json({ id: Number(info.lastInsertRowid), username, studentCode });
    })
  );

  app.patch(
    '/api/admin/users/:id',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const targetId = Number(req.params.id);
      const target = await db.get<{ id: number; role: string; full_name: string }>(
        'SELECT id, role, full_name FROM users WHERE id = ?',
        targetId
      );

      if (!target) {
        res.status(404).json({ error: 'الحساب غير موجود.' });
        return;
      }

      if (target.role === 'sheikh' && req.auth!.role === 'team') {
        res.status(403).json({
          error: 'حماية المالك: لا يملك فريق التطوير صلاحية تعديل هوية مالك المنصة (الشيخ) أو تغيير دوره أو إيقافه.',
        });
        return;
      }

      if (req.body?.role && req.body.role !== target.role) {
        res.status(403).json({ error: 'لا يمكن تغيير نوع الحساب أو نقل ملكية المنصة.' });
        return;
      }

      const {
        status,
        fullName,
        phone,
        parentWhatsapp,
        parentRelation,
        groupId,
        mustAttend,
        memorizationLevel,
        isKhatem,
        specialization,
      } = req.body || {};
      const now = new Date().toISOString();

      if (status && ['active', 'pending', 'suspended'].includes(status)) {
        if (target.role === 'sheikh' && status !== 'active') {
          res.status(403).json({ error: 'لا يمكن إيقاف حساب الشيخ المالك.' });
          return;
        }
        await db.run('UPDATE users SET status = ?, updated_at = ? WHERE id = ?', status, now, targetId);
      }
      if (typeof fullName === 'string' && fullName.trim().length >= 3) {
        await db.run('UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?', fullName.trim(), now, targetId);
      }
      if (typeof phone === 'string' && phone.trim()) {
        await db.run('UPDATE users SET phone = ?, updated_at = ? WHERE id = ?', normalizePhone(phone), now, targetId);
      }
      if (target.role === 'student' && parentWhatsapp !== undefined) {
        const cleanParent = String(parentWhatsapp || '').trim();
        if (!cleanParent) {
          await db.run(
            'UPDATE users SET parent_whatsapp = NULL, parent_relation = NULL, parent_whatsapp_linked = 0, updated_at = ? WHERE id = ?',
            now,
            targetId
          );
        } else {
          if (!isValidWhatsAppPhone(cleanParent)) {
            res.status(400).json({ error: 'رقم واتساب ولي الأمر غير صالح.' });
            return;
          }
          const rel =
            typeof parentRelation === 'string' && ['الأب', 'الأم', 'ولي الأمر'].includes(parentRelation.trim())
              ? parentRelation.trim()
              : 'ولي الأمر';
          await db.run(
            'UPDATE users SET parent_whatsapp = ?, parent_relation = ?, parent_whatsapp_linked = 1, updated_at = ? WHERE id = ?',
            normalizeWhatsAppPhone(cleanParent),
            rel,
            now,
            targetId
          );
        }
      }
      if (groupId !== undefined) {
        await db.run(
          'UPDATE users SET group_id = ?, updated_at = ? WHERE id = ?',
          groupId ? Number(groupId) : null,
          now,
          targetId
        );
      }
      if (typeof mustAttend === 'boolean') {
        await db.run('UPDATE users SET must_attend = ?, updated_at = ? WHERE id = ?', mustAttend ? 1 : 0, now, targetId);
      }
      if (typeof isKhatem === 'boolean') {
        await db.run(
          'UPDATE users SET is_khatem = ?, memorization_level = ?, updated_at = ? WHERE id = ?',
          isKhatem ? 1 : 0,
          isKhatem ? 'خاتم للقرآن الكريم' : 'غير خاتم',
          now,
          targetId
        );
      } else if (typeof memorizationLevel === 'string') {
        await db.run(
          'UPDATE users SET memorization_level = ?, updated_at = ? WHERE id = ?',
          memorizationLevel.trim(),
          now,
          targetId
        );
      }
      if (typeof specialization === 'string') {
        await db.run(
          'UPDATE users SET specialization = ?, updated_at = ? WHERE id = ?',
          specialization.trim(),
          now,
          targetId
        );
      }

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'user_updated',
        targetType: target.role,
        targetId,
        details: `تحديث بيانات ${target.full_name}: الحالة=${status || 'بدون تغيير'}`,
      });

      res.json({ ok: true });
    })
  );

  app.delete(
    '/api/admin/users/:id',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const targetId = Number(req.params.id);
      const target = await db.get<{ id: number; role: string; full_name: string }>(
        'SELECT id, role, full_name FROM users WHERE id = ?',
        targetId
      );

      if (!target) {
        res.status(404).json({ error: 'الحساب غير موجود.' });
        return;
      }

      if (target.role === 'sheikh') {
        res.status(403).json({
          error: 'حماية المالك: لا يمكن حذف حساب الشيخ مالك المنصة نهائياً.',
        });
        return;
      }

      if (target.role === 'teacher') {
        await db.run('UPDATE groups SET teacher_id = NULL WHERE teacher_id = ?', targetId);
      }

      await db.run('DELETE FROM users WHERE id = ?', targetId);
      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'user_deleted',
        targetType: target.role,
        targetId,
        details: `حذف حساب: ${target.full_name}`,
      });

      res.json({ ok: true });
    })
  );

  // ---------------------------------------------------------------------------
  // GROUPS & ASSIGNMENTS & MEMORIZATION
  // ---------------------------------------------------------------------------
  app.post(
    '/api/admin/groups',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { name, teacherId, scheduleDays, description, dailyTargetPages } = req.body || {};
      if (typeof name !== 'string' || !name.trim()) {
        res.status(400).json({ error: 'يرجى إدخال اسم الحلقة.' });
        return;
      }
      const now = new Date().toISOString();
      try {
        const info = await db.run(
          `INSERT INTO groups (name, teacher_id, schedule_days, description, daily_target_pages, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          name.trim(),
          teacherId ? Number(teacherId) : null,
          typeof scheduleDays === 'string' && scheduleDays.trim() ? scheduleDays.trim() : 'السبت,الإثنين,الأربعاء',
          typeof description === 'string' ? description.trim() : '',
          Number(dailyTargetPages) || 1,
          now
        );

        await logAudit({
          actorType: req.auth!.role,
          actorId: req.auth!.userId || req.auth!.teamSessionId,
          actorLabel: req.auth!.label,
          action: 'group_created',
          targetType: 'group',
          targetId: Number(info.lastInsertRowid),
          details: name.trim(),
        });

        res.status(201).json({ id: Number(info.lastInsertRowid) });
      } catch {
        res.status(409).json({ error: 'يوجد حلقة بهذا الاسم بالفعل.' });
      }
    })
  );

  app.post(
    '/api/admin/memorization',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { studentId, surahName, ayahFrom, ayahTo, pagesCount, grade, score, repetitionCount, notes, recordedDate } =
        req.body || {};
      const sid = Number(studentId);
      const student = await db.get<{ id: number; full_name: string; group_id: number | null }>(
        "SELECT id, full_name, group_id FROM users WHERE id = ? AND role = 'student'",
        sid
      );
      if (!student) {
        res.status(404).json({ error: 'الطالب غير موجود.' });
        return;
      }
      if (typeof surahName !== 'string' || !surahName.trim()) {
        res.status(400).json({ error: 'يرجى إدخال اسم السورة.' });
        return;
      }

      const dateStr = typeof recordedDate === 'string' && recordedDate ? recordedDate : getAcademyDateString();
      const pages = Math.max(0.5, Number(pagesCount) || 1);
      const reps = Math.max(0, Number(repetitionCount) || 0);
      const now = new Date().toISOString();

      const settings = await db.get<{ daily_memorization_points: number; repetition_deduction_points: number }>(
        `SELECT daily_memorization_points, repetition_deduction_points FROM platform_settings WHERE id = 1`
      );

      const earnedPoints = Math.round(pages * (settings?.daily_memorization_points || 15));
      const repDeduction = reps * (settings?.repetition_deduction_points || 5);

      const txResult = await db.transaction(async (tx) => {
        const memInfo = await tx.run(
          `INSERT INTO memorization_records (
            student_id, group_id, surah_name, ayah_from, ayah_to, pages_count, grade, score,
            repetition_count, notes, recorded_date, recorded_by_role, recorded_by_id, recorded_by_label, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          sid,
          student.group_id,
          surahName.trim(),
          Number(ayahFrom) || 1,
          Number(ayahTo) || 10,
          pages,
          typeof grade === 'string' && grade ? grade : 'ممتاز',
          Number(score) || 95,
          reps,
          typeof notes === 'string' ? notes.trim() : '',
          dateStr,
          req.auth!.role,
          req.auth!.userId || req.auth!.teamSessionId || null,
          req.auth!.label,
          now
        );

        const memId = Number(memInfo.lastInsertRowid);

        await tx.run(
          `INSERT INTO points_transactions (
            student_id, category, amount, attendance_date, reference_id, reason,
            created_by_role, created_by_id, created_by_label, created_at
          ) VALUES (?, 'memorization', ?, ?, ?, ?, ?, ?, ?, ?)`,
          sid,
          earnedPoints,
          dateStr,
          `mem:${memId}`,
          `تسميع ${surahName.trim()} (${pages} صفحة - ${grade || 'ممتاز'})`,
          req.auth!.role,
          req.auth!.userId || req.auth!.teamSessionId || null,
          req.auth!.label,
          now
        );

        if (repDeduction > 0) {
          await tx.run(
            `INSERT INTO points_transactions (
              student_id, category, amount, attendance_date, reference_id, reason,
              created_by_role, created_by_id, created_by_label, created_at
            ) VALUES (?, 'repetition_deduction', ?, ?, ?, ?, ?, ?, ?, ?)`,
            sid,
            -repDeduction,
            dateStr,
            `rep:${memId}`,
            `خصم تكرار (${reps} × ${settings?.repetition_deduction_points || 5} نقاط) في ${surahName.trim()}`,
            req.auth!.role,
            req.auth!.userId || req.auth!.teamSessionId || null,
            req.auth!.label,
            now
          );
        }

        return memId;
      });

      const existingAtt = await db.get(
        'SELECT id FROM attendance_records WHERE student_id = ? AND attendance_date = ?',
        sid,
        dateStr
      );
      if (!existingAtt) {
        await markStudentAttendance({
          studentId: sid,
          attendanceDate: dateStr,
          status: 'present',
          reason: 'حضور تلقائي عند تسجيل التسميع',
          recordedByRole: req.auth!.role === 'student' ? 'system' : req.auth!.role,
          recordedById: req.auth!.userId || req.auth!.teamSessionId,
          recordedByLabel: req.auth!.label,
        });
      }

      await createNotification({
        userId: sid,
        title: 'تم تسجيل تسميع جديد',
        body: `سورة ${surahName.trim()} (${grade || 'ممتاز'}): +${earnedPoints} نقطة${
          repDeduction > 0 ? `، خصم تكرار: -${repDeduction} نقطة` : ''
        }.`,
        type: 'success',
      });

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'memorization_recorded',
        targetType: 'memorization_record',
        targetId: txResult,
        details: `الطالب: ${student.full_name} | ${surahName.trim()} | +${earnedPoints} / -${repDeduction}`,
      });

      broadcastCommunityEvent('platform:data_changed', { reason: 'memorization_recorded', studentId: sid });
      res.status(201).json({ id: txResult, earnedPoints, repDeduction });
    })
  );

  app.post(
    '/api/admin/assignments',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { groupId, studentId, title, surahRange, dueDate } = req.body || {};
      if (typeof title !== 'string' || !title.trim() || typeof surahRange !== 'string' || !surahRange.trim()) {
        res.status(400).json({ error: 'يرجى إدخال عنوان الواجب والمقرر القرآني.' });
        return;
      }
      const now = new Date().toISOString();
      const info = await db.run(
        `INSERT INTO assignments (group_id, student_id, title, surah_range, due_date, status, created_by_label, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
        groupId ? Number(groupId) : null,
        studentId ? Number(studentId) : null,
        title.trim(),
        surahRange.trim(),
        typeof dueDate === 'string' && dueDate ? dueDate : getAcademyDateString(),
        req.auth!.label,
        now
      );

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'assignment_created',
        targetType: 'assignment',
        targetId: Number(info.lastInsertRowid),
        details: `${title.trim()} (${surahRange.trim()})`,
      });

      res.status(201).json({ id: Number(info.lastInsertRowid) });
    })
  );

  app.delete(
    '/api/admin/assignments/:id',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      await db.run('DELETE FROM assignments WHERE id = ?', id);
      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'assignment_deleted',
        targetType: 'assignment',
        targetId: id,
      });
      res.json({ ok: true });
    })
  );

  // ---------------------------------------------------------------------------
  // ATTENDANCE & POINTS MANAGEMENT
  // ---------------------------------------------------------------------------
  app.post(
    '/api/admin/attendance',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { studentId, attendanceDate, status, reason } = req.body || {};
      const sid = Number(studentId);
      if (!sid || !['present', 'absent', 'excused'].includes(status)) {
        res.status(400).json({ error: 'بيانات الحضور غير صالحة.' });
        return;
      }
      const dateStr = typeof attendanceDate === 'string' && attendanceDate ? attendanceDate : getAcademyDateString();

      const result = await markStudentAttendance({
        studentId: sid,
        attendanceDate: dateStr,
        status,
        reason: typeof reason === 'string' ? reason.trim() : undefined,
        recordedByRole: req.auth!.role === 'student' ? 'system' : req.auth!.role,
        recordedById: req.auth!.userId || req.auth!.teamSessionId,
        recordedByLabel: req.auth!.label,
        impersonationSessionId: req.auth!.impersonation?.sessionId ?? null,
      });

      broadcastCommunityEvent('platform:data_changed', { reason: 'attendance_updated', studentId: sid });
      res.json(result);
    })
  );

  app.post(
    '/api/admin/attendance/run-auto-job',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const targetDate =
        typeof req.body?.targetDate === 'string' && req.body.targetDate ? req.body.targetDate : getAcademyDateString();
      const result = await runAutoAbsenceJob({
        forceRun: true,
        targetDate,
        actorLabel: `تشغيل إداري للمجدول (${req.auth!.label})`,
      });

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'auto_absence_job_triggered',
        targetType: 'attendance',
        targetId: targetDate,
        details: `حالات جديدة: ${result.newAbsencesRecorded} | مسجل مسبقاً: ${result.alreadyMarkedOrPresent}`,
      });

      res.json(result);
    })
  );

  app.post(
    '/api/admin/points/adjust',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { studentId, amount, category, reason } = req.body || {};
      const sid = Number(studentId);
      const pts = Number(amount);
      if (!sid || !Number.isInteger(pts) || pts === 0 || typeof reason !== 'string' || !reason.trim()) {
        res.status(400).json({ error: 'يرجى تحديد الطالب وقيمة النقاط الصحيحة وسبب التعديل.' });
        return;
      }

      const allowedCats = ['reward', 'admin_adjustment', 'memorization', 'repetition_deduction'];
      const cat = allowedCats.includes(category) ? category : 'admin_adjustment';
      const now = new Date().toISOString();

      const info = await db.run(
        `INSERT INTO points_transactions (
          student_id, category, amount, attendance_date, reference_id, reason,
          created_by_role, created_by_id, created_by_label, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        sid,
        cat,
        pts,
        getAcademyDateString(),
        `manual:${sid}:${Date.now()}:${crypto.randomInt(1000, 9999)}`,
        reason.trim(),
        req.auth!.role,
        req.auth!.userId || req.auth!.teamSessionId || null,
        req.auth!.label,
        now
      );

      await createNotification({
        userId: sid,
        title: pts > 0 ? `إضافة ${pts} نقطة` : `خصم ${Math.abs(pts)} نقطة`,
        body: reason.trim(),
        type: pts > 0 ? 'success' : 'warning',
      });

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'points_adjusted',
        targetType: 'student',
        targetId: sid,
        details: `${pts > 0 ? '+' : ''}${pts} نقطة (${cat}) — ${reason.trim()}`,
        impersonationSessionId: req.auth!.impersonation?.sessionId ?? null,
      });

      broadcastCommunityEvent('platform:data_changed', { reason: 'points_adjusted', studentId: sid });
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    })
  );

  app.get(
    '/api/admin/students/:id/points',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req, res) => {
      res.json(await getStudentPointsSummary(Number(req.params.id)));
    })
  );

  // ---------------------------------------------------------------------------
  // REWARDS & HOLIDAYS & SETTINGS & SECURITY
  // ---------------------------------------------------------------------------
  app.post(
    '/api/admin/rewards',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { title, description, imageUrl, pointsCost, stock } = req.body || {};
      if (typeof title !== 'string' || !title.trim() || !Number(pointsCost)) {
        res.status(400).json({ error: 'يرجى إدخال عنوان المكافأة وتكلفتها بالنقاط.' });
        return;
      }
      const validImage = validateImageDataUrl(imageUrl);
      if (imageUrl && typeof imageUrl === 'string' && imageUrl.trim() && !validImage) {
        res.status(400).json({ error: 'صيغة الصورة غير مدعومة أو حجمها يتجاوز 2.5 ميجابايت.' });
        return;
      }
      const info = await db.run(
        `INSERT INTO rewards (title, description, image_url, points_cost, stock, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
        title.trim(),
        typeof description === 'string' ? description.trim() : '',
        validImage,
        Math.max(1, Number(pointsCost)),
        Math.max(1, Number(stock) || 10),
        new Date().toISOString()
      );
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    })
  );

  app.delete(
    '/api/admin/rewards/:id',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const rewardId = Number(req.params.id);
      if (!Number.isFinite(rewardId) || rewardId <= 0) {
        res.status(400).json({ error: 'معرف الجائزة غير صالح.' });
        return;
      }
      const existing = await db.get<{ id: number; title: string }>('SELECT id, title FROM rewards WHERE id = ?', rewardId);
      if (!existing) {
        res.status(404).json({ error: 'الجائزة غير موجودة.' });
        return;
      }
      await db.run('DELETE FROM rewards WHERE id = ?', rewardId);
      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId,
        actorLabel: req.auth!.label,
        action: 'delete_reward',
        targetType: 'reward',
        targetId: rewardId,
        details: existing.title,
      });
      res.json({ ok: true });
    })
  );

  app.patch(
    '/api/admin/reward-requests/:id',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const reqId = Number(req.params.id);
      const { status, adminNote } = req.body || {};
      if (!['approved', 'rejected'].includes(status)) {
        res.status(400).json({ error: 'حالة الطلب غير صالحة.' });
        return;
      }

      const rr = await db.get<{ id: number; student_id: number; reward_id: number; points_cost: number; status: string }>(
        'SELECT * FROM reward_requests WHERE id = ?',
        reqId
      );
      if (!rr || rr.status !== 'pending') {
        res.status(404).json({ error: 'طلب المكافأة غير موجود أو تمت مراجعته مسبقاً.' });
        return;
      }

      const now = new Date().toISOString();
      await db.transaction(async (tx) => {
        await tx.run(
          `UPDATE reward_requests SET status = ?, admin_note = ?, reviewed_by_label = ?, updated_at = ?
           WHERE id = ?`,
          status,
          typeof adminNote === 'string' ? adminNote.trim() : null,
          req.auth!.label,
          now,
          reqId
        );

        if (status === 'approved') {
          await tx.run(
            `INSERT INTO points_transactions (
              student_id, category, amount, reference_id, reason,
              created_by_role, created_by_id, created_by_label, created_at
            ) VALUES (?, 'admin_adjustment', ?, ?, ?, ?, ?, ?, ?)`,
            rr.student_id,
            -rr.points_cost,
            `reward_redeem:${reqId}`,
            `استبدال نقاط بمكافأة (طلب #${reqId})`,
            req.auth!.role,
            req.auth!.userId || req.auth!.teamSessionId || null,
            req.auth!.label,
            now
          );
          await tx.run(
            'UPDATE rewards SET stock = CASE WHEN stock > 0 THEN stock - 1 ELSE 0 END WHERE id = ?',
            rr.reward_id
          );
        }
      });

      await createNotification({
        userId: rr.student_id,
        title: status === 'approved' ? 'تمت الموافقة على طلب المكافأة' : 'تحديث بخصوص طلب المكافأة',
        body:
          status === 'approved'
            ? `تم اعتماد طلبك وخصم ${rr.points_cost} نقطة.`
            : `لم يتم اعتماد طلب المكافأة.${adminNote ? ` الملاحظة: ${adminNote}` : ''}`,
        type: status === 'approved' ? 'success' : 'warning',
      });

      broadcastCommunityEvent('platform:data_changed', { reason: 'reward_decision', studentId: rr.student_id });
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/admin/holidays',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { holidayDate, title } = req.body || {};
      if (typeof holidayDate !== 'string' || !holidayDate || typeof title !== 'string' || !title.trim()) {
        res.status(400).json({ error: 'يرجى تحديد تاريخ العطلة ومسمى العطلة.' });
        return;
      }
      try {
        const info = await db.run(
          'INSERT INTO official_holidays (holiday_date, title, created_at) VALUES (?, ?, ?)',
          holidayDate,
          title.trim(),
          new Date().toISOString()
        );
        res.status(201).json({ id: Number(info.lastInsertRowid) });
      } catch {
        res.status(409).json({ error: 'هذا التاريخ مسجل كعطلة رسمية بالفعل.' });
      }
    })
  );

  app.delete(
    '/api/admin/holidays/:id',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req, res) => {
      await db.run('DELETE FROM official_holidays WHERE id = ?', Number(req.params.id));
      res.json({ ok: true });
    })
  );

  app.patch(
    '/api/admin/settings',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const b = req.body || {};
      const current = (await db.get<Record<string, unknown>>('SELECT * FROM platform_settings WHERE id = 1')) || {};
      const now = new Date().toISOString();

      const nextMaintenanceMode =
        req.auth!.role === 'team' && b.maintenance_mode !== undefined
          ? b.maintenance_mode
            ? 1
            : 0
          : current.maintenance_mode;

      await db.run(
        `UPDATE platform_settings SET
          academy_name = ?,
          daily_memorization_points = ?,
          repetition_deduction_points = ?,
          absence_deduction_points = ?,
          auto_absence_enabled = ?,
          auto_absence_hour_cairo = ?,
          student_registration_open = ?,
          teacher_registration_open = ?,
          ai_enabled = ?,
          ai_allow_points_modification = ?,
          ai_allow_admin_operations = ?,
          ai_system_rules = ?,
          maintenance_mode = ?,
          updated_at = ?
        WHERE id = 1`,
        typeof b.academy_name === 'string' && b.academy_name.trim() ? b.academy_name.trim() : current.academy_name,
        Number(b.daily_memorization_points ?? current.daily_memorization_points),
        Number(b.repetition_deduction_points ?? current.repetition_deduction_points),
        Number(b.absence_deduction_points ?? current.absence_deduction_points),
        b.auto_absence_enabled !== undefined ? (b.auto_absence_enabled ? 1 : 0) : current.auto_absence_enabled,
        Number(b.auto_absence_hour_cairo ?? current.auto_absence_hour_cairo),
        b.student_registration_open !== undefined
          ? b.student_registration_open
            ? 1
            : 0
          : current.student_registration_open,
        b.teacher_registration_open !== undefined
          ? b.teacher_registration_open
            ? 1
            : 0
          : current.teacher_registration_open,
        b.ai_enabled !== undefined ? (b.ai_enabled ? 1 : 0) : current.ai_enabled,
        b.ai_allow_points_modification !== undefined
          ? b.ai_allow_points_modification
            ? 1
            : 0
          : current.ai_allow_points_modification,
        b.ai_allow_admin_operations !== undefined
          ? b.ai_allow_admin_operations
            ? 1
            : 0
          : current.ai_allow_admin_operations,
        typeof b.ai_system_rules === 'string' ? b.ai_system_rules : current.ai_system_rules,
        nextMaintenanceMode,
        now
      );

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'platform_settings_updated',
        targetType: 'platform_settings',
        targetId: 1,
        details: 'تحديث إعدادات المنصة / الذكاء الاصطناعي / النقاط',
      });

      if (Number(current.maintenance_mode || 0) !== Number(nextMaintenanceMode || 0)) {
        broadcastCommunityEvent('platform:maintenance', { maintenanceMode: Boolean(nextMaintenanceMode) });
      }

      res.json({ ok: true, settings: await db.get('SELECT * FROM platform_settings WHERE id = 1') });
    })
  );

  // Team-only quick toggle to lock or unlock the entire platform during updates
  app.post(
    '/api/team/maintenance',
    authenticate,
    requireRoles('team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const enabled = Boolean(req.body?.enabled);
      const now = new Date().toISOString();

      await db.run(
        'UPDATE platform_settings SET maintenance_mode = ?, updated_at = ? WHERE id = 1',
        enabled ? 1 : 0,
        now
      );

      await logAudit({
        actorType: 'team',
        actorId: req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: enabled ? 'platform_locked_for_updates' : 'platform_unlocked_after_updates',
        targetType: 'platform_settings',
        targetId: 1,
        details: enabled
          ? 'تم إغلاق المنصة بالكامل أمام المستخدمين لإجراء التحديثات'
          : 'تم إلغاء القفل وإعادة فتح المنصة لجميع المستخدمين',
      });

      broadcastCommunityEvent('platform:maintenance', { maintenanceMode: enabled });

      res.json({
        ok: true,
        maintenanceMode: enabled,
        settings: await db.get('SELECT * FROM platform_settings WHERE id = 1'),
      });
    })
  );

  // Owner-only (Sheikh) control over Team Access Code rotation/disable
  app.post(
    '/api/security/team-access-code',
    authenticate,
    requireRoles('sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { newAccessCode, isEnabled } = req.body || {};
      const now = new Date().toISOString();

      if (typeof newAccessCode === 'string' && newAccessCode.trim().length > 0) {
        if (newAccessCode.trim().length < 8) {
          res.status(400).json({ error: 'يجب ألا يقل رمز دخول الفريق عن 8 أحرف أو أرقام.' });
          return;
        }
        await db.run(
          `UPDATE team_access_settings
           SET access_code_hash = ?, rotated_by_sheikh_id = ?, rotated_at = ?, updated_at = ?
           WHERE id = 1`,
          hashSecret(newAccessCode.trim()),
          req.auth!.userId,
          now,
          now
        );

        await db.run('UPDATE team_sessions SET revoked_at = ? WHERE revoked_at IS NULL', now);
        await db.run(
          'UPDATE student_device_profiles SET team_linked = 0, team_linked_at = NULL, team_last_switched_at = NULL'
        );
      }

      if (typeof isEnabled === 'boolean') {
        await db.run(
          'UPDATE team_access_settings SET is_enabled = ?, updated_at = ? WHERE id = 1',
          isEnabled ? 1 : 0,
          now
        );
        if (!isEnabled) {
          await db.run('UPDATE team_sessions SET revoked_at = ? WHERE revoked_at IS NULL', now);
        }
      }

      await logAudit({
        actorType: 'sheikh',
        actorId: req.auth!.userId,
        actorLabel: req.auth!.label,
        action: 'sheikh_updated_team_access',
        targetType: 'team_access_settings',
        targetId: 1,
        details: `${newAccessCode ? 'تدوير الرمز السري للفريق' : ''}${
          typeof isEnabled === 'boolean' ? ` · الحالة: ${isEnabled ? 'مفعّل' : 'معطّل'}` : ''
        }`,
      });

      res.json({ ok: true });
    })
  );

  // Database health & diagnostics (Team & Sheikh)
  app.get(
    '/api/admin/database-status',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (_req, res) => {
      const tables = [
        'users',
        'user_sessions',
        'groups',
        'platform_settings',
        'team_access_settings',
        'team_sessions',
        'team_audit_logs',
        'account_impersonation_sessions',
        'student_device_profiles',
        'student_device_accounts',
        'memorization_records',
        'student_wirds',
        'assignments',
        'attendance_records',
        'points_transactions',
        'absence_deduction_transactions',
        'official_holidays',
        'student_support_conversations',
        'student_support_messages',
        'student_support_attachments',
        'student_support_internal_notes',
        'platform_group_messages',
        'notifications',
        'rewards',
        'reward_requests',
        'technical_logs',
        'whatsapp_settings',
        'whatsapp_message_logs',
      ];

      const unionSql = tables.map((t) => `SELECT '${t}' AS tbl, COUNT(*) AS c FROM ${t}`).join(' UNION ALL ');
      const rows = await db.all<{ tbl: string; c: number }>(unionSql);
      const countsByTable = new Map(rows.map((r) => [r.tbl, Number(r.c || 0)]));
      const tableCounts = tables.map((t) => ({
        table: t,
        count: countsByTable.get(t) ?? 0,
      }));

      const health = await getDatabaseHealthStatus();

      res.json({
        status: health.integrityCheck === 'ok' ? 'healthy' : 'warning',
        integrityCheck: health.integrityCheck,
        foreignKeysEnabled: health.foreignKeysEnabled,
        engine: health.engine,
        persistentDbConfigured: isPersistentStorageReady(),
        connectionEnvVar: getActivePostgresEnvName(),
        serverlessRuntime: isServerlessRuntime(),
        tableCounts,
      });
    })
  );

  app.post(
    '/api/admin/technical-logs/:id/resolve',
    authenticate,
    requireRoles('team', 'sheikh'),
    ah(async (req, res) => {
      await db.run('UPDATE technical_logs SET resolved = 1 WHERE id = ?', Number(req.params.id));
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/admin/notifications/read-all',
    authenticate,
    ah(async (req: AuthenticatedRequest, res) => {
      if (req.auth?.userId) {
        await db.run('UPDATE notifications SET is_read = 1 WHERE user_id = ?', req.auth.userId);
      }
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/admin/notifications',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { targetType, studentId, title, body } = req.body || {};
      if (typeof title !== 'string' || !title.trim() || typeof body !== 'string' || !body.trim()) {
        res.status(400).json({ error: 'يرجى إدخال عنوان ونص الإشعار.' });
        return;
      }

      let recipients: Array<{ id: number; role: string }> = [];
      if (targetType === 'student' && studentId) {
        const st = await db.get<{ id: number; role: string }>(
          "SELECT id, role FROM users WHERE id = ? AND role = 'student'",
          Number(studentId)
        );
        if (st) recipients = [st];
      } else if (targetType === 'teachers') {
        recipients = await db.all<{ id: number; role: string }>(
          "SELECT id, role FROM users WHERE role = 'teacher' AND status = 'active'"
        );
      } else {
        recipients = await db.all<{ id: number; role: string }>(
          "SELECT id, role FROM users WHERE role = 'student' AND status = 'active'"
        );
      }

      for (const r of recipients) {
        await createNotification({
          userId: r.id,
          targetRole: r.role,
          title: title.trim(),
          body: body.trim(),
          type: 'info',
        });
      }

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'notification_broadcast',
        targetType: String(targetType || 'students'),
        details: `${title.trim()} (المستلمون: ${recipients.length})`,
      });

      res.status(201).json({ ok: true, count: recipients.length });
    })
  );

  // ---------------------------------------------------------------------------
  // AI ASSISTANT & VOICE CONVERSATION ENDPOINTS (WITH SHEIKH COMMAND TOOLS)
  // ---------------------------------------------------------------------------
  app.post(
    '/api/ai/ask',
    authenticate,
    ah(async (req: AuthenticatedRequest, res) => {
      const { prompt, history, speakReply } = req.body || {};
      if (typeof prompt !== 'string' || !prompt.trim()) {
        res.status(400).json({ error: 'يرجى كتابة سؤالك أو أمرك أولاً.' });
        return;
      }

      try {
        const result = await askQuranAssistant({
          prompt: prompt.trim(),
          userRole: req.auth!.role,
          userId: req.auth!.userId || req.auth!.teamSessionId,
          userLabel: req.auth!.label,
          history: Array.isArray(history) ? history : undefined,
        });
        const audioBase64 = speakReply ? await synthesizeArabicSpeech(result.reply) : null;
        res.json({
          ...result,
          audioBase64,
          audioMimeType: audioBase64 ? 'audio/wav' : null,
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'تعذر تشغيل المساعد الذكي حالياً.',
        });
      }
    })
  );

  app.post(
    '/api/ai/voice',
    authenticate,
    ah(async (req: AuthenticatedRequest, res) => {
      const { audioBase64, mimeType, history, speakReply } = req.body || {};
      if (typeof audioBase64 !== 'string' || !audioBase64.trim()) {
        res.status(400).json({ error: 'لم يتم استلام تسجيل صوتي صالح.' });
        return;
      }
      if (audioBase64.length > 8_000_000) {
        res.status(400).json({ error: 'التسجيل الصوتي طويل جداً، يرجى تقصير المقطع.' });
        return;
      }

      try {
        const transcript = await transcribeArabicVoice({
          audioBase64: audioBase64.trim(),
          mimeType: typeof mimeType === 'string' && mimeType ? mimeType : 'audio/webm',
        });

        const result = await askQuranAssistant({
          prompt: transcript,
          userRole: req.auth!.role,
          userId: req.auth!.userId || req.auth!.teamSessionId,
          userLabel: req.auth!.label,
          history: Array.isArray(history) ? history : undefined,
        });

        const shouldSpeak = speakReply !== false;
        const replyAudioBase64 = shouldSpeak ? await synthesizeArabicSpeech(result.reply) : null;

        res.json({
          transcript,
          reply: result.reply,
          model: result.model,
          actionsExecuted: result.actionsExecuted,
          audioBase64: replyAudioBase64,
          audioMimeType: replyAudioBase64 ? 'audio/wav' : null,
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'تعذر معالجة الرسالة الصوتية حالياً.',
        });
      }
    })
  );

  app.post(
    '/api/ai/tts',
    authenticate,
    ah(async (req: AuthenticatedRequest, res) => {
      const { text } = req.body || {};
      if (typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'يرجى تحديد النص المطلوب قراءته صوتياً.' });
        return;
      }
      const audioBase64 = await synthesizeArabicSpeech(text.trim());
      if (!audioBase64) {
        res.status(400).json({ error: 'تعذر توليد الصوت حالياً.' });
        return;
      }
      res.json({ audioBase64, audioMimeType: 'audio/wav' });
    })
  );

  const tourRateBuckets = new Map<string, number[]>();
  function checkTourRateLimit(ip: string, bucket: 'script' | 'audio', maxHits: number): boolean {
    const key = `${bucket}:${ip}`;
    const nowMs = Date.now();
    const recent = (tourRateBuckets.get(key) || []).filter((ts) => nowMs - ts < 5 * 60_000);
    if (recent.length >= maxHits) {
      tourRateBuckets.set(key, recent);
      return false;
    }
    recent.push(nowMs);
    tourRateBuckets.set(key, recent);
    return true;
  }

  async function resolveOptionalRole(req: Request): Promise<'team' | 'sheikh' | 'teacher' | 'student' | null> {
    const token = getBearerToken(req);
    if (!token) return null;
    const tokenHash = hashToken(token);
    const now = new Date().toISOString();
    const teamSess = await db.get<{ id: number }>(
      'SELECT id FROM team_sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?',
      tokenHash,
      now
    );
    if (teamSess) return 'team';
    const userSess = await db.get<{ role: 'sheikh' | 'teacher' | 'student'; status: string }>(
      `SELECT u.role, u.status
       FROM user_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?`,
      tokenHash,
      now
    );
    if (userSess && userSess.status === 'active') return userSess.role;
    return null;
  }

  app.post(
    '/api/ai/tour-video/script',
    ah(async (req, res) => {
      const callerRole = await resolveOptionalRole(req);
      if (callerRole !== 'team' && (await isPlatformMaintenanceActive())) {
        res.status(503).json(MAINTENANCE_ERROR_PAYLOAD);
        return;
      }
      const settings = await db.get<{ ai_enabled: number }>('SELECT ai_enabled FROM platform_settings WHERE id = 1');
      if (settings && !settings.ai_enabled && callerRole !== 'sheikh' && callerRole !== 'team') {
        res.status(403).json({ error: 'ميزة الذكاء الاصطناعي معطّلة حالياً من قِبل الإدارة.' });
        return;
      }
      if (!checkTourRateLimit(getClientIp(req), 'script', 15)) {
        res.status(429).json({ error: 'تم إرسال عدد كبير من الطلبات. يرجى الانتظار قليلاً والمحاولة مجدداً.' });
        return;
      }

      const rawFocus = req.body?.focusRole;
      const forceRefresh = Boolean(req.body?.forceRefresh);
      const focusRole: TourFocusRole =
        typeof rawFocus === 'string' && ['all', 'sheikh_teacher', 'student', 'team'].includes(rawFocus)
          ? (rawFocus as TourFocusRole)
          : 'all';

      try {
        const script = await generatePlatformTourScript({ focusRole, forceRefresh });
        res.json(script);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'تعذر توليد سيناريو فيديو الشرح بالذكاء الاصطناعي.',
        });
      }
    })
  );

  app.post(
    '/api/ai/tour-video/audio',
    ah(async (req, res) => {
      const callerRole = await resolveOptionalRole(req);
      if (callerRole !== 'team' && (await isPlatformMaintenanceActive())) {
        res.status(503).json(MAINTENANCE_ERROR_PAYLOAD);
        return;
      }
      const settings = await db.get<{ ai_enabled: number }>('SELECT ai_enabled FROM platform_settings WHERE id = 1');
      if (settings && !settings.ai_enabled && callerRole !== 'sheikh' && callerRole !== 'team') {
        res.status(403).json({ error: 'ميزة الذكاء الاصطناعي معطّلة حالياً من قِبل الإدارة.' });
        return;
      }
      if (!checkTourRateLimit(getClientIp(req), 'audio', 90)) {
        res.status(429).json({ error: 'تم تجاوز حد طلبات الصوت المؤقت. يرجى الانتظار قليلاً.' });
        return;
      }

      const { text } = req.body || {};
      if (typeof text !== 'string' || !text.trim() || text.length > 1600) {
        res.status(400).json({ error: 'نص التعليق الصوتي غير صالح.' });
        return;
      }

      try {
        const audioBase64 = await synthesizeTourSceneAudio(text.trim());
        res.json({ audioBase64, audioMimeType: 'audio/wav' });
      } catch (err) {
        const status = err instanceof TourAudioError ? err.statusCode : 400;
        res.status(status).json({
          error: err instanceof Error ? err.message : 'تعذر توليد التعليق الصوتي للمشهد.',
        });
      }
    })
  );

  // ---------------------------------------------------------------------------
  // PLATFORM-WIDE COMMUNITY GROUP CHAT
  // ---------------------------------------------------------------------------
  app.get(
    '/api/community/messages',
    authenticate,
    ah(async (_req: AuthenticatedRequest, res) => {
      const messages = await db.all<Record<string, unknown>>(
        `SELECT id, sender_kind, sender_user_id, sender_role, sender_name,
                message_text, attachment_data, attachment_name, created_at
         FROM platform_group_messages
         WHERE deleted_at IS NULL
         ORDER BY id DESC
         LIMIT 120`
      );
      res.json({ messages: messages.reverse() });
    })
  );

  app.post(
    '/api/community/messages',
    authenticate,
    ah(async (req: AuthenticatedRequest, res) => {
      const { messageText, attachmentData, attachmentName } = req.body || {};
      const cleanText = typeof messageText === 'string' ? messageText.trim() : '';

      let validDataUrl: string | null = null;
      let validFileName: string | null = null;
      if (typeof attachmentData === 'string' && attachmentData.startsWith('data:image/')) {
        if (attachmentData.length > 4_200_000) {
          res.status(400).json({ error: 'حجم الصورة المرفقة يتجاوز الحد المسموح (3 ميجابايت).' });
          return;
        }
        validDataUrl = attachmentData;
        validFileName =
          typeof attachmentName === 'string' && attachmentName.trim() ? attachmentName.trim().slice(0, 120) : 'صورة';
      }

      if (!cleanText && !validDataUrl) {
        res.status(400).json({ error: 'يرجى كتابة رسالة أو إرفاق صورة.' });
        return;
      }

      const now = new Date().toISOString();
      const senderKind = req.auth!.kind;
      const senderUserId = req.auth!.userId ?? null;
      const senderRole = req.auth!.role;
      const senderName = req.auth!.label;

      const info = await db.run(
        `INSERT INTO platform_group_messages (
          sender_kind, sender_user_id, sender_role, sender_name,
          message_text, attachment_data, attachment_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        senderKind,
        senderUserId,
        senderRole,
        senderName,
        cleanText,
        validDataUrl,
        validFileName,
        now
      );

      const created = {
        id: Number(info.lastInsertRowid),
        sender_kind: senderKind,
        sender_user_id: senderUserId,
        sender_role: senderRole,
        sender_name: senderName,
        message_text: cleanText,
        attachment_data: validDataUrl,
        attachment_name: validFileName,
        created_at: now,
      };

      broadcastCommunityEvent('community:message', created);
      res.status(201).json({ message: created });
    })
  );

  app.delete(
    '/api/community/messages/:id',
    authenticate,
    ah(async (req: AuthenticatedRequest, res) => {
      const messageId = Number(req.params.id);
      if (!Number.isFinite(messageId)) {
        res.status(400).json({ error: 'معرف الرسالة غير صالح.' });
        return;
      }
      const existing = await db.get<{ id: number; sender_kind: string; sender_user_id: number | null }>(
        `SELECT id, sender_kind, sender_user_id FROM platform_group_messages
         WHERE id = ? AND deleted_at IS NULL`,
        messageId
      );

      if (!existing) {
        res.status(404).json({ error: 'الرسالة غير موجودة.' });
        return;
      }

      const isModerator = req.auth!.role === 'sheikh' || req.auth!.role === 'team';
      const isOwnerOfMsg =
        existing.sender_kind === req.auth!.kind &&
        (req.auth!.kind === 'team' || existing.sender_user_id === req.auth!.userId);

      if (!isModerator && !isOwnerOfMsg) {
        res.status(403).json({ error: 'لا تملك صلاحية حذف هذه الرسالة.' });
        return;
      }

      await db.run('UPDATE platform_group_messages SET deleted_at = ? WHERE id = ?', new Date().toISOString(), messageId);
      broadcastCommunityEvent('community:deleted', { id: messageId });
      res.json({ ok: true });
    })
  );

  // ---------------------------------------------------------------------------
  // ACCOUNT SELF-PROFILE EDIT (WITHOUT PASSWORD)
  // ---------------------------------------------------------------------------
  app.patch(
    '/api/account/profile',
    authenticate,
    requireRoles('student', 'teacher', 'sheikh'),
    ah(async (req: AuthenticatedRequest, res) => {
      const userId = req.auth!.userId!;
      const role = req.auth!.role;
      const {
        fullName,
        phone,
        parentWhatsapp,
        parentRelation,
        username,
        age,
        isKhatem,
        groupId,
        specialization,
        experienceYears,
      } = req.body || {};

      const existing = await db.get<{
        id: number;
        role: string;
        full_name: string;
        phone: string | null;
        parent_whatsapp: string | null;
        parent_relation: string | null;
        parent_whatsapp_linked: number;
        username: string | null;
        age: number | null;
        is_khatem: number;
        memorization_level: string | null;
        group_id: number | null;
        specialization: string | null;
        experience_years: number | null;
      }>('SELECT * FROM users WHERE id = ?', userId);

      if (!existing) {
        res.status(404).json({ error: 'الحساب غير موجود.' });
        return;
      }

      const nextName =
        typeof fullName === 'string' && fullName.trim().length >= 3 ? fullName.trim() : existing.full_name;
      if (typeof fullName === 'string' && fullName.trim().length < 3) {
        res.status(400).json({ error: 'الاسم الكامل يجب أن يكون 3 أحرف على الأقل.' });
        return;
      }

      let nextPhone = existing.phone;
      if (typeof phone === 'string' && phone.trim().length > 0) {
        const normalized = normalizePhone(phone);
        if (normalized.length < 7) {
          res.status(400).json({ error: 'يرجى إدخال رقم هاتف صحيح.' });
          return;
        }
        nextPhone = normalized;
      }

      let nextUsername = existing.username;
      if ((role === 'student' || role === 'teacher') && typeof username === 'string' && username.trim().length > 0) {
        const cleanUser = username.trim();
        if (cleanUser.length < 3 || /\s/.test(cleanUser)) {
          res.status(400).json({ error: 'اسم المستخدم يجب أن يكون 3 أحرف على الأقل وبدون مسافات.' });
          return;
        }
        if (cleanUser !== existing.username) {
          const taken = await db.get('SELECT id FROM users WHERE username = ? AND id != ?', cleanUser, userId);
          if (taken) {
            res.status(409).json({ error: 'اسم المستخدم مستخدم بالفعل، يرجى اختيار اسم آخر.' });
            return;
          }
          nextUsername = cleanUser;
        }
      }

      const now = new Date().toISOString();

      if (role === 'student') {
        const nextAge = age !== undefined && Number(age) >= 4 && Number(age) <= 99 ? Number(age) : existing.age;
        const nextKhatem = typeof isKhatem === 'boolean' ? (isKhatem ? 1 : 0) : existing.is_khatem;
        const nextLevel =
          typeof isKhatem === 'boolean'
            ? isKhatem
              ? 'خاتم للقرآن الكريم'
              : 'غير خاتم'
            : existing.memorization_level;
        const nextGroupId =
          groupId === '' || groupId === null
            ? null
            : groupId !== undefined && Number(groupId) > 0
            ? Number(groupId)
            : existing.group_id;

        let nextParentWa = existing.parent_whatsapp;
        let nextParentRel = existing.parent_relation;
        let nextParentLinked = existing.parent_whatsapp_linked || 0;
        let parentPhoneChangedOrLinked = false;
        const allowedRelations = ['الطالب نفسه', 'الأب', 'الأم', 'ولي الأمر'];
        if (typeof parentWhatsapp === 'string' && parentWhatsapp.trim().length > 0) {
          if (!isValidWhatsAppPhone(parentWhatsapp)) {
            res.status(400).json({ error: 'رقم الواتساب غير صالح.' });
            return;
          }
          const normalizedParent = normalizeWhatsAppPhone(parentWhatsapp);
          if (normalizedParent !== existing.parent_whatsapp || !existing.parent_whatsapp_linked) {
            parentPhoneChangedOrLinked = true;
          }
          nextParentWa = normalizedParent;
          nextParentRel =
            typeof parentRelation === 'string' && allowedRelations.includes(parentRelation.trim())
              ? parentRelation.trim()
              : existing.parent_relation || 'الطالب نفسه';
          nextParentLinked = 1;
        } else if (typeof parentRelation === 'string' && allowedRelations.includes(parentRelation.trim())) {
          nextParentRel = parentRelation.trim();
        }

        await db.run(
          `UPDATE users
           SET full_name = ?, phone = ?, username = ?, age = ?, is_khatem = ?, memorization_level = ?, group_id = ?,
               parent_whatsapp = ?, parent_relation = ?, parent_whatsapp_linked = ?, updated_at = ?
           WHERE id = ?`,
          nextName,
          nextPhone,
          nextUsername,
          nextAge,
          nextKhatem,
          nextLevel,
          nextGroupId,
          nextParentWa,
          nextParentRel,
          nextParentLinked,
          now,
          userId
        );

        if (parentPhoneChangedOrLinked) {
          await sendImmediateDetailedReportToStudent(userId).catch(() => undefined);
        }
      } else if (role === 'teacher') {
        const nextSpec =
          typeof specialization === 'string' && specialization.trim() ? specialization.trim() : existing.specialization;
        const nextExp =
          experienceYears !== undefined && Number(experienceYears) >= 0
            ? Number(experienceYears)
            : existing.experience_years;

        await db.run(
          `UPDATE users
           SET full_name = ?, phone = ?, username = ?, specialization = ?, experience_years = ?, updated_at = ?
           WHERE id = ?`,
          nextName,
          nextPhone,
          nextUsername,
          nextSpec,
          nextExp,
          now,
          userId
        );
      } else {
        // Sheikh
        await db.run(
          `UPDATE users SET full_name = ?, phone = ?, updated_at = ? WHERE id = ?`,
          nextName,
          nextPhone,
          now,
          userId
        );
      }

      await logAudit({
        actorType: role,
        actorId: userId,
        actorLabel: nextName,
        action: 'profile_updated_self',
        targetType: 'user',
        targetId: userId,
        details: 'تحديث بيانات الحساب الشخصي بدون كلمة مرور',
      });

      const updatedUser = await db.get(
        `SELECT id, student_code, role, full_name, phone, username, status,
                specialization, experience_years, age, memorization_level, is_khatem,
                group_id, avatar_url, must_attend, parent_whatsapp, parent_relation, parent_whatsapp_linked
         FROM users WHERE id = ?`,
        userId
      );

      res.json({ ok: true, user: updatedUser });
    })
  );

  // ---------------------------------------------------------------------------
  // DAILY WIRD WORKFLOW (الماضي واللوح + التقييم + الإعادة التلقائية)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/students/:id/wirds',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req, res) => {
      const studentId = Number(req.params.id);
      const student = await db.get(
        `SELECT id, student_code, full_name, is_khatem, memorization_level, group_id
         FROM users WHERE id = ? AND role = 'student'`,
        studentId
      );
      if (!student) {
        res.status(404).json({ error: 'الطالب غير موجود.' });
        return;
      }
      const wirds = await db.all(
        `SELECT * FROM student_wirds
         WHERE student_id = ?
         ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, target_date DESC, id DESC
         LIMIT 150`,
        studentId
      );
      res.json({ student, wirds });
    })
  );

  app.post(
    '/api/admin/wirds/batch',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { studentId, items, replaceForWirdId } = req.body || {};
      const sid = Number(studentId);
      if (!sid || !Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'يرجى تحديد الطالب وإضافة ماضي أو لوح واحد على الأقل.' });
        return;
      }

      const student = await db.get<{ id: number; full_name: string; is_khatem: number }>(
        "SELECT id, full_name, is_khatem FROM users WHERE id = ? AND role = 'student'",
        sid
      );
      if (!student) {
        res.status(404).json({ error: 'الطالب غير موجود.' });
        return;
      }

      const cleanItems: Array<{ wirdType: 'madi' | 'lawh'; contentTitle: string; notes: string; targetDate: string }> = [];
      const defaultDate = addOneDayToDateStr(getAcademyDateString());
      for (const raw of items) {
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as Record<string, unknown>;
        const wirdType = r.wirdType === 'lawh' ? 'lawh' : 'madi';
        if (student.is_khatem && wirdType === 'lawh') {
          res.status(400).json({ error: 'الطالب الخاتم يُضاف له (ماضي) فقط ولا يُضاف له (لوح).' });
          return;
        }
        const contentTitle = typeof r.contentTitle === 'string' ? r.contentTitle.trim() : '';
        if (!contentTitle) continue;
        const notes = typeof r.notes === 'string' ? r.notes.trim() : '';
        const targetDate =
          typeof r.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.targetDate)
            ? r.targetDate
            : defaultDate;
        cleanItems.push({ wirdType, contentTitle, notes, targetDate });
      }

      if (cleanItems.length === 0) {
        res.status(400).json({ error: 'يرجى كتابة مقدار الماضي أو اللوح المطلوب.' });
        return;
      }

      const now = new Date().toISOString();
      const inserted = await db.transaction(async (tx) => {
        const createdIds: number[] = [];
        for (const it of cleanItems) {
          const info = await tx.run(
            `INSERT INTO student_wirds (
              student_id, wird_type, content_title, notes, target_date, status,
              is_repeat_carryover, parent_wird_id, next_assigned,
              assigned_by_role, assigned_by_id, assigned_by_label, created_at
            ) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, 0, ?, ?, ?, ?)`,
            sid,
            it.wirdType,
            it.contentTitle,
            it.notes || null,
            it.targetDate,
            replaceForWirdId ? Number(replaceForWirdId) : null,
            req.auth!.role,
            req.auth!.userId || req.auth!.teamSessionId || null,
            req.auth!.label,
            now
          );
          createdIds.push(Number(info.lastInsertRowid));
        }

        if (replaceForWirdId) {
          await tx.run(
            'UPDATE student_wirds SET next_assigned = 1 WHERE id = ? AND student_id = ?',
            Number(replaceForWirdId),
            sid
          );
        }

        return createdIds;
      });

      const summaryLabels = cleanItems
        .map((it) => `${it.wirdType === 'madi' ? 'ماضي' : 'لوح'}: ${it.contentTitle}`)
        .join(' · ');

      await createNotification({
        userId: sid,
        title: 'تم تحديد حفظك الجديد للتسميع',
        body: summaryLabels,
        type: 'info',
      });

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: 'student_wirds_assigned',
        targetType: 'student',
        targetId: sid,
        details: summaryLabels,
      });

      res.status(201).json({ ok: true, count: inserted.length, ids: inserted });
    })
  );

  app.post(
    '/api/admin/wirds/:id/grade',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req: AuthenticatedRequest, res) => {
      const wirdId = Number(req.params.id);
      const rawGrade = req.body?.grade;
      const normalized =
        rawGrade === 'repeat' || rawGrade === 'إعادة'
          ? 'إعادة'
          : ['10', '9', '8', '7'].includes(String(rawGrade))
          ? String(rawGrade)
          : null;

      if (!normalized) {
        res.status(400).json({ error: 'الدرجة غير صالحة. اختر: 10 أو 9 أو 8 أو 7 أو إعادة.' });
        return;
      }

      const wird = await db.get<{
        id: number;
        student_id: number;
        wird_type: 'madi' | 'lawh';
        content_title: string;
        notes: string | null;
        target_date: string;
        status: string;
      }>('SELECT * FROM student_wirds WHERE id = ?', wirdId);

      if (!wird) {
        res.status(404).json({ error: 'هذا الورد غير موجود.' });
        return;
      }
      if (wird.status === 'graded') {
        res.status(409).json({ error: 'تم رصد درجة هذا الورد بالفعل.' });
        return;
      }

      const student = await db.get<{ id: number; full_name: string; group_id: number | null }>(
        "SELECT id, full_name, group_id FROM users WHERE id = ? AND role = 'student'",
        wird.student_id
      );
      if (!student) {
        res.status(404).json({ error: 'الطالب غير موجود.' });
        return;
      }

      const isRepeat = normalized === 'إعادة';
      const numericScore = isRepeat ? 0 : Number(normalized);
      const now = new Date().toISOString();
      const todayCairo = getAcademyDateString();
      const nextTargetDate = addOneDayToDateStr(
        wird.target_date >= todayCairo ? wird.target_date : todayCairo
      );
      const typeLabel = wird.wird_type === 'madi' ? 'الماضي' : 'اللوح';

      const settings = await db.get<{ daily_memorization_points: number }>(
        'SELECT daily_memorization_points FROM platform_settings WHERE id = 1'
      );
      const earnedPoints = isRepeat ? 0 : Number(settings?.daily_memorization_points || 15);

      const result = await db.transaction(async (tx) => {
        await tx.run(
          `UPDATE student_wirds
           SET status = 'graded', grade = ?, numeric_score = ?, next_assigned = ?,
               graded_by_role = ?, graded_by_id = ?, graded_by_label = ?, graded_at = ?
           WHERE id = ?`,
          normalized,
          numericScore,
          isRepeat ? 1 : 0,
          req.auth!.role,
          req.auth!.userId || req.auth!.teamSessionId || null,
          req.auth!.label,
          now,
          wirdId
        );

        let autoRepeatedId: number | null = null;

        if (isRepeat) {
          const repInfo = await tx.run(
            `INSERT INTO student_wirds (
              student_id, wird_type, content_title, notes, target_date, status,
              is_repeat_carryover, parent_wird_id, next_assigned,
              assigned_by_role, assigned_by_id, assigned_by_label, created_at
            ) VALUES (?, ?, ?, ?, ?, 'pending', 1, ?, 0, ?, ?, ?, ?)`,
            wird.student_id,
            wird.wird_type,
            wird.content_title,
            wird.notes,
            nextTargetDate,
            wirdId,
            req.auth!.role,
            req.auth!.userId || req.auth!.teamSessionId || null,
            req.auth!.label,
            now
          );
          autoRepeatedId = Number(repInfo.lastInsertRowid);
        } else {
          // Record into memorization_records + award memorization points
          await tx.run(
            `INSERT INTO memorization_records (
              student_id, group_id, surah_name, ayah_from, ayah_to, pages_count, grade, score,
              repetition_count, notes, recorded_date, recorded_by_role, recorded_by_id, recorded_by_label, created_at
            ) VALUES (?, ?, ?, 1, 1, 1, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
            wird.student_id,
            student.group_id,
            `${typeLabel}: ${wird.content_title}`,
            `${numericScore}/10`,
            numericScore * 10,
            wird.notes || '',
            todayCairo,
            req.auth!.role,
            req.auth!.userId || req.auth!.teamSessionId || null,
            req.auth!.label,
            now
          );

          await tx.run(
            `INSERT INTO points_transactions (
              student_id, category, amount, attendance_date, reference_id, reason,
              created_by_role, created_by_id, created_by_label, created_at
            ) VALUES (?, 'memorization', ?, ?, ?, ?, ?, ?, ?, ?)`,
            wird.student_id,
            earnedPoints,
            todayCairo,
            `wird:${wirdId}`,
            `تسميع ${typeLabel} (${wird.content_title}) — الدرجة ${numericScore}/10`,
            req.auth!.role,
            req.auth!.userId || req.auth!.teamSessionId || null,
            req.auth!.label,
            now
          );
        }

        return { autoRepeatedId };
      });

      await createNotification({
        userId: wird.student_id,
        title: isRepeat ? `إعادة تسميع ${typeLabel}` : `تقييم ${typeLabel}: ${numericScore}/10`,
        body: isRepeat
          ? `تم رصد (إعادة) في ${typeLabel} "${wird.content_title}"، وتم إضافته تلقائياً لتسميع اليوم التالي (${nextTargetDate}).`
          : `أحسنت! حصلت على ${numericScore}/10 في ${typeLabel} "${wird.content_title}" (+${earnedPoints} نقطة).`,
        type: isRepeat ? 'warning' : 'success',
      });

      await logAudit({
        actorType: req.auth!.role,
        actorId: req.auth!.userId || req.auth!.teamSessionId,
        actorLabel: req.auth!.label,
        action: isRepeat ? 'wird_graded_repeat' : 'wird_graded_passed',
        targetType: 'student_wird',
        targetId: wirdId,
        details: `${student.full_name} — ${typeLabel} (${wird.content_title}): ${normalized}`,
      });

      broadcastCommunityEvent('platform:data_changed', { reason: 'wird_graded', studentId: wird.student_id });
      res.json({
        ok: true,
        isRepeat,
        grade: normalized,
        numericScore,
        autoRepeatedId: result.autoRepeatedId,
        nextTargetDate,
        needsNextDayAssignment: !isRepeat,
        promptMessage: isRepeat
          ? `تم رصد (إعادة) وتمت إعادة وضع نفس ${typeLabel} تلقائياً للطالب في اليوم التالي.`
          : `تم رصد الدرجة (${numericScore}/10). ضع الآن حفظ الطالب لليوم التالي لهذا الـ${typeLabel}.`,
      });
    })
  );

  app.delete(
    '/api/admin/wirds/:id',
    authenticate,
    requireRoles('team', 'sheikh', 'teacher'),
    ah(async (req, res) => {
      const wirdId = Number(req.params.id);
      const existing = await db.get<{ id: number; status: string }>(
        'SELECT id, status FROM student_wirds WHERE id = ?',
        wirdId
      );
      if (!existing) {
        res.status(404).json({ error: 'العنصر غير موجود.' });
        return;
      }
      await db.run('DELETE FROM student_wirds WHERE id = ?', wirdId);
      res.json({ ok: true });
    })
  );

  // ---------------------------------------------------------------------------
  // SHEIKH WHATSAPP CONNECTION & DAILY/WEEKLY AUTOMATED REPORTS
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/whatsapp/status',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (_req, res) => {
      const payload = await getWhatsAppStatusPayload();
      res.json(payload);
    })
  );

  app.post(
    '/api/admin/whatsapp/connect-qr',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (_req, res) => {
      try {
        await db.run(
          `UPDATE whatsapp_settings SET connection_mode = 'baileys', updated_at = ? WHERE id = 1`,
          new Date().toISOString()
        );
        const result = await startWhatsAppConnection({ forceFreshSession: true });
        const payload = await getWhatsAppStatusPayload();
        res.json({ ok: true, ...result, ...payload });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر بدء ربط الواتساب.' });
      }
    })
  );

  app.post(
    '/api/admin/whatsapp/pairing-code',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const body = req.body || {};
      let phoneToUse = typeof body.phone === 'string' ? body.phone.trim() : '';
      const waSettings = await getWhatsAppSettings();
      if (!phoneToUse) {
        const sheikhUser = await db.get<{ phone: string | null }>(
          `SELECT phone FROM users WHERE role = 'sheikh' AND status = 'active' ORDER BY id ASC LIMIT 1`
        );
        phoneToUse = waSettings?.sheikh_phone || req.auth?.user?.phone || sheikhUser?.phone || '';
      }
      if (!phoneToUse) {
        res.status(400).json({ error: 'يرجى إدخال رقم واتساب الشيخ (مثال: 010xxxxxxxx).' });
        return;
      }

      const useGreenApi =
        body.mode === 'green_api' ||
        (body.mode !== 'baileys' &&
          (waSettings.connection_mode === 'green_api' ||
            (isServerlessRuntime() && hasGreenApiCredentials(waSettings))));

      if (useGreenApi) {
        try {
          let nextGreenUrl =
            typeof body.green_api_url === 'string' && body.green_api_url.trim()
              ? body.green_api_url.trim()
              : String(waSettings.green_api_url || '');
          if (nextGreenUrl) {
            nextGreenUrl = await normalizeGreenApiUrl(nextGreenUrl);
          }
          let nextGreenId =
            typeof body.green_api_instance_id === 'string' && body.green_api_instance_id.trim()
              ? body.green_api_instance_id.trim()
              : String(waSettings.green_api_instance_id || '');
          if (nextGreenId) {
            nextGreenId = normalizeGreenApiInstanceId(nextGreenId);
          }
          const nextGreenToken =
            typeof body.green_api_token === 'string' && body.green_api_token.trim()
              ? body.green_api_token.trim()
              : waSettings.green_api_token || null;

          if (!nextGreenUrl || !nextGreenId || !nextGreenToken) {
            res.status(400).json({
              error: 'يرجى إدخال وحفظ بيانات بوابة Green-API الثلاثة (apiUrl و idInstance و apiTokenInstance) أولاً.',
            });
            return;
          }

          await db.run(
            `UPDATE whatsapp_settings SET
               connection_mode = 'green_api',
               green_api_url = ?,
               green_api_instance_id = ?,
               green_api_token = ?,
               updated_at = ?
             WHERE id = 1`,
            nextGreenUrl,
            nextGreenId,
            nextGreenToken,
            new Date().toISOString()
          );

          const greenPairRes = await logoutAndRequestGreenApiPairingCode(phoneToUse);
          const payload = await getWhatsAppStatusPayload();
          res.json({
            ...greenPairRes,
            mode: 'green_api',
            ...payload,
          });
          return;
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'تعذر طلب كود ربط الرقم الجديد عبر Green-API.',
          });
          return;
        }
      }

      try {
        await db.run(
          `UPDATE whatsapp_settings SET connection_mode = 'baileys', updated_at = ? WHERE id = 1`,
          new Date().toISOString()
        );
        const result = await startWhatsAppConnection({ pairingPhone: phoneToUse, forceFreshSession: true });
        const payload = await getWhatsAppStatusPayload();
        res.json({ ok: true, mode: 'baileys', ...result, ...payload });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر توليد كود ربط الواتساب.' });
      }
    })
  );

  app.post(
    '/api/admin/whatsapp/green-api/pairing-code',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (req, res) => {
      try {
        const body = req.body || {};
        const phoneToUse = typeof body.phone === 'string' ? body.phone.trim() : '';
        if (!phoneToUse) {
          res.status(400).json({ error: 'يرجى إدخال رقم واتساب الشيخ الجديد أولاً.' });
          return;
        }
        const current = await getWhatsAppSettings();
        let nextGreenUrl =
          typeof body.green_api_url === 'string' && body.green_api_url.trim()
            ? body.green_api_url.trim()
            : String(current.green_api_url || '');
        if (nextGreenUrl) {
          nextGreenUrl = await normalizeGreenApiUrl(nextGreenUrl);
        }
        let nextGreenId =
          typeof body.green_api_instance_id === 'string' && body.green_api_instance_id.trim()
            ? body.green_api_instance_id.trim()
            : String(current.green_api_instance_id || '');
        if (nextGreenId) {
          nextGreenId = normalizeGreenApiInstanceId(nextGreenId);
        }
        const nextGreenToken =
          typeof body.green_api_token === 'string' && body.green_api_token.trim()
            ? body.green_api_token.trim()
            : current.green_api_token || null;

        if (!nextGreenUrl || !nextGreenId || !nextGreenToken) {
          res.status(400).json({
            error: 'يرجى إدخال بيانات Green-API الثلاثة (apiUrl و idInstance و apiTokenInstance) أولاً.',
          });
          return;
        }

        await db.run(
          `UPDATE whatsapp_settings SET
             connection_mode = 'green_api',
             green_api_url = ?,
             green_api_instance_id = ?,
             green_api_token = ?,
             updated_at = ?
           WHERE id = 1`,
          nextGreenUrl,
          nextGreenId,
          nextGreenToken,
          new Date().toISOString()
        );

        const greenPairRes = await logoutAndRequestGreenApiPairingCode(phoneToUse);
        const payload = await getWhatsAppStatusPayload();
        res.json({ ...greenPairRes, mode: 'green_api', ...payload });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'تعذر طلب كود ربط الهاتف عبر Green-API.',
        });
      }
    })
  );

  app.post(
    '/api/admin/whatsapp/disconnect',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (_req, res) => {
      await disconnectWhatsApp(true);
      res.json({ ok: true, ...(await getWhatsAppStatusPayload()) });
    })
  );

  app.get(
    '/api/admin/whatsapp/groups',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (_req, res) => {
      try {
        const groups = await fetchSheikhWhatsAppGroups();
        res.json({ groups });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر جلب جروبات الواتساب.' });
      }
    })
  );

  app.post(
    '/api/admin/whatsapp/green-api/logout-qr',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (req, res) => {
      try {
        const body = req.body || {};
        const current = await db.get<Record<string, unknown>>('SELECT * FROM whatsapp_settings WHERE id = 1');
        if (!current) {
          res.status(500).json({ error: 'إعدادات الواتساب غير مهيأة.' });
          return;
        }

        let nextGreenUrl = typeof body.green_api_url === 'string'
          ? body.green_api_url.trim()
          : String(current.green_api_url || '');
        if (nextGreenUrl) {
          nextGreenUrl = await normalizeGreenApiUrl(nextGreenUrl);
        }

        let nextGreenId = typeof body.green_api_instance_id === 'string'
          ? body.green_api_instance_id.trim()
          : String(current.green_api_instance_id || '');
        if (nextGreenId) {
          nextGreenId = normalizeGreenApiInstanceId(nextGreenId);
        }

        const nextGreenToken =
          typeof body.green_api_token === 'string' && body.green_api_token.trim()
            ? body.green_api_token.trim()
            : (current.green_api_token as string | null) || null;

        if (!nextGreenUrl || !nextGreenId || !nextGreenToken) {
          res.status(400).json({
            error: 'يرجى إدخال بيانات Green-API الثلاثة (apiUrl و idInstance و apiTokenInstance) قبل توليد QR.',
          });
          return;
        }

        await db.run(
          `UPDATE whatsapp_settings SET
             connection_mode = 'green_api',
             green_api_url = ?,
             green_api_instance_id = ?,
             green_api_token = ?,
             updated_at = ?
           WHERE id = 1`,
          nextGreenUrl,
          nextGreenId,
          nextGreenToken,
          new Date().toISOString()
        );

        const qrResult = await logoutAndFetchGreenApiQr();
        const payload = await getWhatsAppStatusPayload();
        res.json({ ...qrResult, ...payload });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'تعذر تسجيل الخروج وتوليد رمز QR من Green-API.',
        });
      }
    })
  );

  app.get(
    '/api/admin/whatsapp/green-api/state',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (_req, res) => {
      try {
        const stateRes = await getGreenApiInstanceState();
        res.json({ ok: true, ...stateRes });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'تعذر فحص حالة الاتصال عبر Green-API.',
        });
      }
    })
  );

  app.post(
    '/api/admin/whatsapp/send-group-menu',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (_req, res) => {
      try {
        const menuRes = await sendGroupSelectionPromptToSheikhWhatsApp();
        const payload = await getWhatsAppStatusPayload();
        res.json({ ...menuRes, ...payload });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إرسال قائمة الجروبات لواتساب الشيخ.' });
      }
    })
  );

  const updateWhatsAppSettingsHandler = ah(async (req: AuthenticatedRequest, res) => {
    const {
      connection_mode,
      sheikh_phone,
      target_group_jid,
      target_group_name,
      daily_absence_enabled,
      daily_absence_hour,
      daily_absence_minute,
      weekly_reports_enabled,
      weekly_reports_day,
      weekly_reports_hour,
      webhook_url,
      webhook_token,
      green_api_url,
      green_api_instance_id,
      green_api_token,
    } = req.body || {};

    const current = await db.get<Record<string, unknown>>('SELECT * FROM whatsapp_settings WHERE id = 1');
    if (!current) {
      res.status(500).json({ error: 'إعدادات الواتساب غير مهيأة.' });
      return;
    }

    const currentMode =
      current.connection_mode === 'green_api' ||
      current.connection_mode === 'webhook' ||
      current.connection_mode === 'wa_me' ||
      current.connection_mode === 'baileys'
        ? (current.connection_mode as 'baileys' | 'webhook' | 'wa_me' | 'green_api')
        : 'baileys';

    const nextMode =
      connection_mode === 'green_api'
        ? 'green_api'
        : connection_mode === 'webhook'
        ? 'webhook'
        : connection_mode === 'wa_me'
        ? 'wa_me'
        : connection_mode === 'baileys'
        ? 'baileys'
        : currentMode;

    let nextSheikhPhone = (current.sheikh_phone as string | null) || null;
    if (typeof sheikh_phone === 'string') {
      const trimmedPhone = sheikh_phone.trim();
      if (!trimmedPhone) {
        nextSheikhPhone = null;
      } else if (!isValidWhatsAppPhone(trimmedPhone)) {
        res.status(400).json({ error: 'رقم واتساب الشيخ غير صالح.' });
        return;
      } else {
        nextSheikhPhone = normalizeWhatsAppPhone(trimmedPhone);
      }
    }

    let nextWebhookUrl = typeof webhook_url === 'string' ? webhook_url.trim() : String(current.webhook_url || '');
    if (nextMode === 'webhook' && nextWebhookUrl) {
      try {
        nextWebhookUrl = await validateWebhookUrl(nextWebhookUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'رابط Webhook غير صالح.' });
        return;
      }
    }

    const nextWebhookToken =
      typeof webhook_token === 'string' && webhook_token.trim()
        ? webhook_token.trim()
        : (current.webhook_token as string | null) || null;

    const rawGreenUrlInput = typeof green_api_url === 'string' ? green_api_url.trim() : undefined;
    let nextGreenApiUrl =
      rawGreenUrlInput && rawGreenUrlInput.length > 0
        ? rawGreenUrlInput
        : rawGreenUrlInput === '' && nextMode === 'green_api'
        ? ''
        : String(current.green_api_url || '');
    if (nextGreenApiUrl && (nextMode === 'green_api' || (rawGreenUrlInput && rawGreenUrlInput.length > 0))) {
      try {
        nextGreenApiUrl = await normalizeGreenApiUrl(nextGreenApiUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'رابط Green-API (apiUrl) غير صالح.' });
        return;
      }
    }

    const rawGreenIdInput = typeof green_api_instance_id === 'string' ? green_api_instance_id.trim() : undefined;
    let nextGreenApiInstanceId =
      rawGreenIdInput && rawGreenIdInput.length > 0
        ? rawGreenIdInput
        : rawGreenIdInput === '' && nextMode === 'green_api'
        ? ''
        : String(current.green_api_instance_id || '');
    if (nextGreenApiInstanceId && (nextMode === 'green_api' || (rawGreenIdInput && rawGreenIdInput.length > 0))) {
      try {
        nextGreenApiInstanceId = normalizeGreenApiInstanceId(nextGreenApiInstanceId);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'معرّف المنشأة (idInstance) غير صالح.',
        });
        return;
      }
    }

    const nextGreenApiToken =
      typeof green_api_token === 'string' && green_api_token.trim()
        ? green_api_token.trim()
        : (current.green_api_token as string | null) || null;

    const hourAbs =
      daily_absence_hour !== undefined ? Math.min(23, Math.max(0, Number(daily_absence_hour) || 8)) : Number(current.daily_absence_hour ?? 8);
    const minAbs =
      daily_absence_minute !== undefined ? Math.min(59, Math.max(0, Number(daily_absence_minute) || 0)) : Number(current.daily_absence_minute ?? 30);
    const dayWeek =
      weekly_reports_day !== undefined ? Math.min(6, Math.max(0, Number(weekly_reports_day) || 5)) : Number(current.weekly_reports_day ?? 5);
    const hourWeek =
      weekly_reports_hour !== undefined ? Math.min(23, Math.max(0, Number(weekly_reports_hour) || 18)) : Number(current.weekly_reports_hour ?? 18);

    const now = new Date().toISOString();
    await db.run(
      `UPDATE whatsapp_settings SET
         connection_mode = ?,
         sheikh_phone = ?,
         target_group_jid = ?,
         target_group_name = ?,
         daily_absence_enabled = ?,
         daily_absence_hour = ?,
         daily_absence_minute = ?,
         weekly_reports_enabled = ?,
         weekly_reports_day = ?,
         weekly_reports_hour = ?,
         webhook_url = ?,
         webhook_token = ?,
         green_api_url = ?,
         green_api_instance_id = ?,
         green_api_token = ?,
         updated_at = ?
       WHERE id = 1`,
      nextMode,
      nextSheikhPhone,
      typeof target_group_jid === 'string' ? target_group_jid.trim() || null : current.target_group_jid,
      typeof target_group_name === 'string' ? target_group_name.trim() || null : current.target_group_name,
      daily_absence_enabled === undefined ? Number(current.daily_absence_enabled ?? 1) : daily_absence_enabled ? 1 : 0,
      hourAbs,
      minAbs,
      weekly_reports_enabled === undefined ? Number(current.weekly_reports_enabled ?? 1) : weekly_reports_enabled ? 1 : 0,
      dayWeek,
      hourWeek,
      nextWebhookUrl || null,
      nextWebhookToken,
      nextGreenApiUrl || null,
      nextGreenApiInstanceId || null,
      nextGreenApiToken,
      now
    );

    await logAudit({
      actorType: req.auth!.role,
      actorId: req.auth!.userId || req.auth!.teamSessionId,
      actorLabel: req.auth!.label,
      action: 'whatsapp_settings_updated',
      targetType: 'whatsapp_settings',
      targetId: 1,
      details: `الوضع: ${nextMode} | الجروب: ${typeof target_group_name === 'string' ? target_group_name : current.target_group_name || '-'}`,
    });

    broadcastCommunityEvent('platform:data_changed', { reason: 'whatsapp_settings_updated', mode: nextMode });
    res.json({ ok: true, ...(await getWhatsAppStatusPayload()) });
  });

  app.patch('/api/admin/whatsapp/settings', authenticate, requireRoles('sheikh', 'team'), updateWhatsAppSettingsHandler);
  app.put('/api/admin/whatsapp/settings', authenticate, requireRoles('sheikh', 'team'), updateWhatsAppSettingsHandler);

  app.get(
    '/api/admin/whatsapp/wa-me-links',
    authenticate,
    requireRoles('sheikh', 'team', 'teacher'),
    ah(async (_req, res) => {
      const data = await getWaMeQuickSendData();
      res.json(data);
    })
  );

  app.post(
    '/api/admin/whatsapp/log-wa-me',
    authenticate,
    requireRoles('sheikh', 'team', 'teacher'),
    ah(async (req, res) => {
      const { jobType, recipient, recipientName, studentId, messageBody } = req.body || {};
      const validType = jobType === 'daily_absence_group' ? 'daily_absence_group' : 'weekly_parent_report';
      if (typeof messageBody !== 'string' || !messageBody.trim()) {
        res.status(400).json({ error: 'نص الرسالة مطلوب.' });
        return;
      }
      await logWaMeQuickSend({
        jobType: validType,
        recipient: typeof recipient === 'string' ? recipient.trim() : '',
        recipientName: typeof recipientName === 'string' && recipientName.trim() ? recipientName.trim() : 'إرسال عبر wa.me',
        studentId: studentId ? Number(studentId) : null,
        messageBody: messageBody.trim(),
      });
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/admin/whatsapp/send-daily-absence',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const result = await sendDailyAbsenceReportToGroup({
        force: true,
        actorLabel: req.auth!.label,
      });
      if (!result.executed) {
        res.status(400).json({ error: result.error || result.skippedReason || 'تعذر إرسال تقرير الغياب اليومي.' });
        return;
      }
      res.json({ ok: true, result, ...(await getWhatsAppStatusPayload()) });
    })
  );

  app.post(
    '/api/admin/whatsapp/send-weekly-reports',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const studentId = req.body?.studentId ? Number(req.body.studentId) : undefined;
      const result = await sendWeeklyReportsToParents({
        force: true,
        onlyStudentId: studentId,
        actorLabel: req.auth!.label,
      });
      if (studentId && result.sentCount === 0) {
        res.status(400).json({
          error: result.errors[0]?.error || 'تعذر إرسال التقرير الأسبوعي لولي أمر الطالب.',
        });
        return;
      }
      res.json({ ok: true, result, ...(await getWhatsAppStatusPayload()) });
    })
  );

  app.get(
    '/api/admin/whatsapp/preview-weekly/:studentId',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (req, res) => {
      try {
        const preview = await buildWeeklyStudentReport(Number(req.params.studentId));
        res.json(preview);
      } catch (err) {
        res.status(404).json({ error: err instanceof Error ? err.message : 'الطالب غير موجود.' });
      }
    })
  );

  app.post(
    '/api/admin/whatsapp/test-message',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { target, isGroup, message } = req.body || {};
      if (typeof target !== 'string' || !target.trim() || typeof message !== 'string' || !message.trim()) {
        res.status(400).json({ error: 'يرجى تحديد المستلم ونص الرسالة.' });
        return;
      }
      const sendRes = await sendWhatsAppMessage({
        targetJidOrPhone: target.trim(),
        isGroup: Boolean(isGroup),
        message: message.trim(),
        jobType: 'manual_test',
        recipientName: Boolean(isGroup) ? 'اختبار جروب الشيخ' : target.trim(),
      });
      if (!sendRes.ok) {
        res.status(400).json({ error: sendRes.error || 'فشل إرسال رسالة الاختبار.' });
        return;
      }
      res.json({ ok: true, ...(await getWhatsAppStatusPayload()) });
    })
  );

  // ---------------------------------------------------------------------------
  // TELEGRAM BOT SETUP, WEBHOOK ACTIVATION & REPORTING
  // ---------------------------------------------------------------------------
  app.post(
    '/api/admin/telegram/setup',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { telegram_bot_token, telegram_sheikh_chat_id, telegram_enabled } = req.body || {};

      const forwardedProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
        .split(',')[0]
        .trim()
        .toLowerCase();
      const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
        .split(',')[0]
        .trim();
      const safeHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : '';
      const requestOrigin = safeHost
        ? `${forwardedProto === 'https' ? 'https' : 'http'}://${safeHost}`
        : '';
      const envAppUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
      const originUrl = requestOrigin.startsWith('https://')
        ? requestOrigin
        : envAppUrl.startsWith('https://')
        ? envAppUrl
        : requestOrigin || envAppUrl || null;

      try {
        const result = await configureTelegramBotAndWebhook({
          botTokenInput: typeof telegram_bot_token === 'string' ? telegram_bot_token : undefined,
          sheikhChatIdInput:
            typeof telegram_sheikh_chat_id === 'string' ? telegram_sheikh_chat_id : undefined,
          enabled: telegram_enabled === undefined ? true : Boolean(telegram_enabled),
          originUrl,
          actorLabel: req.auth!.label,
        });
        res.json({ ...result, ...(await getWhatsAppStatusPayload()) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'تعذر حفظ وتفعيل بوت تليجرام.',
        });
      }
    })
  );

  app.post(
    '/api/admin/telegram/send-daily-absence',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const result = await sendTelegramDailyAbsenceReports({
        force: true,
        actorLabel: req.auth!.label,
      });
      if (!result.executed && result.skippedReason) {
        res.status(400).json({ error: result.error || result.skippedReason });
        return;
      }
      res.json({ ok: true, result, ...(await getWhatsAppStatusPayload()) });
    })
  );

  app.post(
    '/api/admin/telegram/send-weekly',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const studentId = req.body?.studentId ? Number(req.body.studentId) : undefined;
      const result = await sendTelegramWeeklyReportsToParents({
        force: true,
        onlyStudentId: studentId,
        actorLabel: req.auth!.label,
      });
      if (studentId && result.sentCount === 0) {
        res.status(400).json({
          error:
            result.errors[0]?.error ||
            result.skippedReason ||
            'تعذر إرسال التقرير عبر تليجرام لولي أمر الطالب.',
        });
        return;
      }
      res.json({ ok: true, result, ...(await getWhatsAppStatusPayload()) });
    })
  );

  app.post(
    '/api/admin/telegram/test-message',
    authenticate,
    requireRoles('sheikh', 'team'),
    ah(async (req: AuthenticatedRequest, res) => {
      const { chatId, message } = req.body || {};
      const settings = await getWhatsAppSettings();
      const botToken = getEffectiveTelegramBotToken(settings);
      if (!botToken) {
        res.status(400).json({ error: 'يرجى حفظ وتفعيل TELEGRAM_BOT_TOKEN أولاً.' });
        return;
      }
      const targetChat =
        typeof chatId === 'string' && chatId.trim()
          ? chatId.trim()
          : (settings.telegram_sheikh_chat_id || '').trim();
      if (!targetChat) {
        res.status(400).json({ error: 'يرجى تحديد معرّف محادثة تليجرام المستهدفة.' });
        return;
      }
      const sendRes = await sendTelegramMessage({
        botToken,
        chatId: targetChat,
        text:
          typeof message === 'string' && message.trim()
            ? message.trim()
            : 'رسالة تجريبية من بوت تليجرام لإدارة مكتب الشيخ عماره السعدني رحمه الله.',
      });
      if (!sendRes.ok) {
        res.status(400).json({ error: sendRes.error || 'فشل إرسال رسالة الاختبار على تليجرام.' });
        return;
      }
      res.json({ ok: true, ...(await getWhatsAppStatusPayload()) });
    })
  );
}
