import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WASocket,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import {
  db,
  isPersistentStorageReady,
  isServerlessRuntime,
  logAudit,
  logTechnical,
  resolveWritableDataDir,
} from './db.ts';
import { getCairoDateString, getCairoHourMinute, normalizeArabicDigits } from './security.ts';
import { broadcastCommunityEvent } from './realtime.ts';

export function formatCairoTime12Ar(hour24: number, minute = 0): string {
  const h24 = ((Math.trunc(Number(hour24)) % 24) + 24) % 24;
  const m = Math.min(59, Math.max(0, Math.trunc(Number(minute) || 0)));
  const isPm = h24 >= 12;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${isPm ? 'مساءً' : 'صباحاً'}`;
}

export interface WhatsAppSettingsRow {
  id: number;
  connection_mode: 'baileys' | 'webhook' | 'wa_me' | 'green_api';
  sheikh_phone: string | null;
  target_group_jid: string | null;
  target_group_name: string | null;
  daily_absence_enabled: number;
  daily_absence_hour: number;
  daily_absence_minute: number;
  last_daily_absence_sent_date: string | null;
  weekly_reports_enabled: number;
  weekly_reports_day: number;
  weekly_reports_hour: number;
  last_weekly_report_week_key: string | null;
  webhook_url: string | null;
  webhook_token: string | null;
  green_api_url: string | null;
  green_api_instance_id: string | null;
  green_api_token: string | null;
  cached_groups_json?: string | null;
  telegram_bot_token?: string | null;
  telegram_bot_username?: string | null;
  telegram_webhook_secret?: string | null;
  telegram_enabled?: number;
  telegram_sheikh_chat_id?: string | null;
  telegram_last_daily_absence_date?: string | null;
  telegram_last_weekly_report_week_key?: string | null;
  updated_at: string;
}

export interface WhatsAppGroupItem {
  jid: string;
  name: string;
  participantsCount: number;
}

type ConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'qr_ready'
  | 'pairing_ready'
  | 'connected';

interface WhatsAppRuntime {
  sock: WASocket | null;
  connectionState: ConnectionState;
  qrCodeDataUrl: string | null;
  pairingCode: string | null;
  connectedPhone: string | null;
  connectedName: string | null;
  lastError: string | null;
  manualDisconnect: boolean;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  groupsCache: WhatsAppGroupItem[];
  pendingGroupMenu: WhatsAppGroupItem[];
  shouldSendGroupPromptOnConnect: boolean;
  botSentMessageIds: Set<string>;
}

const runtime: WhatsAppRuntime = {
  sock: null,
  connectionState: 'disconnected',
  qrCodeDataUrl: null,
  pairingCode: null,
  connectedPhone: null,
  connectedName: null,
  lastError: null,
  manualDisconnect: false,
  reconnectTimer: null,
  groupsCache: [],
  pendingGroupMenu: [],
  shouldSendGroupPromptOnConnect: false,
  botSentMessageIds: new Set<string>(),
};

function rememberBotMessageId(id?: string | null): void {
  if (!id) return;
  runtime.botSentMessageIds.add(id);
  if (runtime.botSentMessageIds.size > 200) {
    const first = runtime.botSentMessageIds.values().next().value;
    if (first) runtime.botSentMessageIds.delete(first);
  }
}

function getSheikhSelfJid(): string | null {
  if (runtime.connectedPhone) {
    return `${runtime.connectedPhone}@s.whatsapp.net`;
  }
  const raw = runtime.sock?.user?.id || '';
  const digits = raw.split('@')[0].split(':')[0];
  return digits ? `${digits}@s.whatsapp.net` : null;
}

function isSheikhSelfChatJid(remoteJid?: string | null): boolean {
  if (!remoteJid) return false;
  const selfJid = getSheikhSelfJid();
  if (selfJid && remoteJid === selfJid) return true;
  const bareRemote = remoteJid.split('@')[0].split(':')[0];
  if (runtime.connectedPhone && bareRemote === runtime.connectedPhone) return true;
  const rawLid = (runtime.sock?.user as { lid?: string } | undefined)?.lid || '';
  const bareLid = rawLid.split('@')[0].split(':')[0];
  if (bareLid && bareRemote === bareLid) return true;
  return false;
}

const silentBaileysLogger = {
  level: 'silent',
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
  child: () => silentBaileysLogger,
};

function getWaAuthDir(): string {
  const dir = path.join(resolveWritableDataDir(), 'wa-auth');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function normalizeWhatsAppPhone(raw: string): string {
  let digits = normalizeArabicDigits(String(raw || '')).replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  // Fix common +20 010... typo -> 2010...
  if (/^2001[0125]\d{8}$/.test(digits)) {
    digits = `2${digits.slice(2)}`;
  }
  // Common Egypt local mobile format: 010/011/012/015xxxxxxxx -> 2010xxxxxxxx
  if (/^01[0125]\d{8}$/.test(digits)) {
    digits = `2${digits}`;
  } else if (/^1[0125]\d{8}$/.test(digits)) {
    digits = `20${digits}`;
  }
  return digits;
}

export function isValidWhatsAppPhone(raw: string): boolean {
  const digits = normalizeWhatsAppPhone(raw);
  if (!/^\d{10,15}$/.test(digits)) return false;
  if (/^0+$/.test(digits)) return false;
  return true;
}

export function phoneToWhatsAppJid(raw: string): string {
  const digits = normalizeWhatsAppPhone(raw);
  if (!/^\d{10,15}$/.test(digits)) {
    throw new Error('رقم الواتساب غير صالح. يرجى إدخال الرقم مع كود الدولة (مثال: 010... أو 2010...).');
  }
  return `${digits}@s.whatsapp.net`;
}

export function formatGreenApiChatId(targetJidOrPhone: string, isGroup: boolean): string {
  const trimmed = targetJidOrPhone.trim();
  if (isGroup || /@g\.us$/i.test(trimmed)) {
    if (/@g\.us$/i.test(trimmed)) return trimmed;
    const bareGroup = trimmed.replace(/[^\d-]/g, '');
    if (!bareGroup) {
      throw new Error('معرّف جروب الواتساب غير صالح (مثال: 120363...@g.us).');
    }
    return `${bareGroup}@g.us`;
  }
  if (/@c\.us$/i.test(trimmed)) {
    const bare = trimmed.replace(/@c\.us$/i, '');
    const digits = normalizeWhatsAppPhone(bare);
    if (!/^\d{10,15}$/.test(digits)) {
      throw new Error('رقم الواتساب غير صالح.');
    }
    return `${digits}@c.us`;
  }
  if (/@s\.whatsapp\.net$/i.test(trimmed)) {
    const bare = trimmed.replace(/@s\.whatsapp\.net$/i, '');
    const digits = normalizeWhatsAppPhone(bare);
    if (!/^\d{10,15}$/.test(digits)) {
      throw new Error('رقم الواتساب غير صالح.');
    }
    return `${digits}@c.us`;
  }
  const digits = normalizeWhatsAppPhone(trimmed);
  if (!/^\d{10,15}$/.test(digits)) {
    throw new Error('رقم الواتساب غير صالح. يرجى إدخال الرقم مع كود الدولة (مثال: 010... أو 2010...).');
  }
  return `${digits}@c.us`;
}

type GreenApiMethodName =
  | 'sendMessage'
  | 'getChats'
  | 'getContacts'
  | 'logout'
  | 'qr'
  | 'getStateInstance'
  | 'getWaSettings'
  | 'getAuthorizationCode';

export function normalizeGreenApiInstanceId(rawId: string): string {
  const cleaned = normalizeArabicDigits(String(rawId || ''))
    .trim()
    .replace(/^waInstance/i, '')
    .replace(/[^\d]/g, '');
  if (!/^\d{3,20}$/.test(cleaned)) {
    throw new Error('معرّف المنشأة (idInstance) غير صالح. يجب أن يتكون من أرقام فقط (مثال: 7103123456).');
  }
  return cleaned;
}

export async function normalizeGreenApiUrl(rawUrl: string): Promise<string> {
  const safe = await validateWebhookUrl(rawUrl);
  const parsed = new URL(safe);
  const cleanPath = parsed.pathname.replace(/\/waInstance\d+.*$/i, '').replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

export function hasGreenApiCredentials(settings: WhatsAppSettingsRow): boolean {
  return Boolean(
    settings.green_api_url?.trim() &&
      settings.green_api_instance_id?.trim() &&
      settings.green_api_token?.trim()
  );
}

function resolveGreenApiEndpoint(
  rawUrl: string,
  webhookToken: string | null | undefined,
  methodName: GreenApiMethodName
): { url: string; isGreenApi: boolean } {
  const trimmed = rawUrl.trim();
  const fullMatch = trimmed.match(/^(https?:\/\/[^/]+)\/(waInstance\d+)\/([^/?#]+)\/([^/?#]+)/i);
  if (fullMatch) {
    const [, origin, instanceSeg, , pathToken] = fullMatch;
    return {
      url: `${origin}/${instanceSeg}/${methodName}/${pathToken}`,
      isGreenApi: true,
    };
  }
  const methodOnlyMatch = trimmed.match(/^(https?:\/\/[^/]+)\/(waInstance\d+)\/([^/?#]+)\/?$/i);
  if (methodOnlyMatch) {
    const [, origin, instanceSeg] = methodOnlyMatch;
    const token = webhookToken?.trim() || '';
    if (!token) {
      throw new Error(
        'يرجى إدخال رمز المصادقة (apiTokenInstance) في خانة الرمز أو لصق رابط Green-API الكامل المتضمن للرمز.'
      );
    }
    return {
      url: `${origin}/${instanceSeg}/${methodName}/${token}`,
      isGreenApi: true,
    };
  }
  const baseMatch = trimmed.match(/^(https?:\/\/[^/]+)\/(waInstance\d+)\/?$/i);
  if (baseMatch) {
    const [, origin, instanceSeg] = baseMatch;
    const token = webhookToken?.trim() || '';
    if (!token) {
      throw new Error(
        'يرجى إدخال رمز المصادقة (apiTokenInstance) في خانة الرمز أو لصق رابط Green-API الكامل المتضمن للرمز.'
      );
    }
    return {
      url: `${origin}/${instanceSeg}/${methodName}/${token}`,
      isGreenApi: true,
    };
  }
  if (methodName !== 'sendMessage') {
    if (/\/sendMessage(?:\/([^/?#]+))?\/?$/i.test(trimmed)) {
      return {
        url: trimmed.replace(/\/sendMessage(\/[^/?#]+)?\/?$/i, `/${methodName}$1`),
        isGreenApi: false,
      };
    }
    throw new Error(
      'يتطلب هذا الإجراء إعداد بيانات Green-API (apiUrl و idInstance و apiTokenInstance).'
    );
  }
  return {
    url: trimmed,
    isGreenApi: false,
  };
}

async function resolveGreenApiMethodUrl(
  settings: WhatsAppSettingsRow,
  methodName: GreenApiMethodName
): Promise<{ url: string; isGreenApi: boolean }> {
  if (settings.connection_mode === 'green_api' || (hasGreenApiCredentials(settings) && !settings.webhook_url)) {
    const apiUrlRaw = settings.green_api_url?.trim();
    const idRaw = settings.green_api_instance_id?.trim();
    const tokenRaw = settings.green_api_token?.trim();
    if (!apiUrlRaw || !idRaw || !tokenRaw) {
      throw new Error(
        'بيانات بوابة Green-API غير مكتملة. يرجى إدخال apiUrl و idInstance و apiTokenInstance وحفظها أولاً.'
      );
    }
    const baseUrl = await normalizeGreenApiUrl(apiUrlRaw);
    const cleanId = normalizeGreenApiInstanceId(idRaw);
    const finalUrl = await validateWebhookUrl(
      `${baseUrl}/waInstance${cleanId}/${methodName}/${encodeURIComponent(tokenRaw)}`
    );
    return { url: finalUrl, isGreenApi: true };
  }

  if (!settings.webhook_url) {
    throw new Error('لم يتم إعداد رابط بوابة الواتساب (Green-API / Webhook URL).');
  }
  const safeUrl = await validateWebhookUrl(settings.webhook_url);
  const resolved = resolveGreenApiEndpoint(safeUrl, settings.webhook_token, methodName);
  const finalUrl = await validateWebhookUrl(resolved.url);
  return { url: finalUrl, isGreenApi: resolved.isGreenApi };
}

function sanitizeQrDataUrl(rawMessage: unknown): string | null {
  if (typeof rawMessage !== 'string') return null;
  const trimmed = rawMessage.trim();
  if (!trimmed) return null;
  const dataUriMatch = trimmed.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (dataUriMatch) {
    const mimeType = dataUriMatch[1].toLowerCase();
    const cleanB64 = dataUriMatch[2].replace(/\s+/g, '');
    return cleanB64.length >= 64 ? `data:image/${mimeType};base64,${cleanB64}` : null;
  }
  const cleanB64 = trimmed.replace(/\s+/g, '');
  if (/^[A-Za-z0-9+/=]{64,}$/.test(cleanB64)) {
    return `data:image/png;base64,${cleanB64}`;
  }
  return null;
}

export function buildWaMeUrl(phone: string | null | undefined, message: string): string {
  const clean = phone ? normalizeWhatsAppPhone(phone) : '';
  const encoded = encodeURIComponent(message);
  if (clean && /^\d{10,15}$/.test(clean)) {
    return `https://wa.me/${clean}?text=${encoded}`;
  }
  return `https://wa.me/?text=${encoded}`;
}

function isPrivateOrReservedIp(ip: string): boolean {
  if (!net.isIP(ip)) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] >= 224) return true;
    return false;
  }
  const lower = ip.toLowerCase();
  return (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fe80:') ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('::ffff:127.') ||
    lower.startsWith('::ffff:10.') ||
    lower.startsWith('::ffff:192.168.')
  );
}

const validatedHostCache = new Map<string, number>();

export async function validateWebhookUrl(rawUrl: string): Promise<string> {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('رابط بوابة الواتساب (Webhook URL) غير صالح.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('يجب أن يبدأ رابط البوابة بـ https:// أو http://');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('لا يُسمح باستخدام عناوين محلية أو داخلية كرابط بوابة.');
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('لا يُسمح بعناوين IP خاصة أو محلية.');
    }
  } else {
    const cachedUntil = validatedHostCache.get(host) || 0;
    if (Date.now() > cachedUntil) {
      const records = await Promise.race([
        dns.lookup(host, { all: true }).catch(() => [] as Array<{ address: string }>),
        new Promise<Array<{ address: string }>>((resolve) => setTimeout(() => resolve([]), 4000)),
      ]);
      if (records.length === 0 || records.some((r) => isPrivateOrReservedIp(r.address))) {
        throw new Error('تعذر التحقق من عنوان البوابة أو أنه يشير إلى شبكة محلية غير مسموحة.');
      }
      validatedHostCache.set(host, Date.now() + 60_000);
    }
  }
  return parsed.toString();
}

export async function getWhatsAppSettings(): Promise<WhatsAppSettingsRow> {
  const row = await db.get<WhatsAppSettingsRow>('SELECT * FROM whatsapp_settings WHERE id = 1');
  if (row) return row;
  const now = new Date().toISOString();
  const defaultMode = isServerlessRuntime() ? 'wa_me' : 'baileys';
  await db.run(
    `INSERT INTO whatsapp_settings (
      id, connection_mode, daily_absence_enabled, daily_absence_hour, daily_absence_minute,
      weekly_reports_enabled, weekly_reports_day, weekly_reports_hour, updated_at
    ) VALUES (1, ?, 1, 8, 30, 1, 5, 18, ?)`,
    defaultMode,
    now
  );
  return (await db.get<WhatsAppSettingsRow>('SELECT * FROM whatsapp_settings WHERE id = 1'))!;
}

async function closeExistingSocket(wipeAuth: boolean): Promise<void> {
  runtime.manualDisconnect = true;
  if (runtime.reconnectTimer) {
    clearTimeout(runtime.reconnectTimer);
    runtime.reconnectTimer = null;
  }
  if (runtime.sock) {
    try {
      runtime.sock.ev.removeAllListeners('connection.update');
      runtime.sock.ev.removeAllListeners('creds.update');
      runtime.sock.end(undefined);
    } catch {
      // Ignore socket close error
    }
    runtime.sock = null;
  }
  runtime.qrCodeDataUrl = null;
  runtime.pairingCode = null;
  runtime.connectedPhone = null;
  runtime.connectedName = null;
  runtime.groupsCache = [];
  runtime.connectionState = 'disconnected';
  if (wipeAuth) {
    const authDir = getWaAuthDir();
    fs.rmSync(authDir, { recursive: true, force: true });
  }
}

export async function disconnectWhatsApp(wipeAuth = true): Promise<void> {
  if (wipeAuth && runtime.sock && runtime.connectionState === 'connected') {
    await runtime.sock.logout().catch(() => undefined);
  }
  await closeExistingSocket(wipeAuth);
  runtime.lastError = null;
}

export async function startWhatsAppConnection(options?: {
  pairingPhone?: string;
  forceFreshSession?: boolean;
}): Promise<{ state: ConnectionState; qrCodeDataUrl: string | null; pairingCode: string | null }> {
  if (isServerlessRuntime()) {
    throw new Error(
      'الاتصال المباشر عبر Baileys يتطلب خادماً متواصلاً (Node.js) ولا يعمل في الاستضافة السحابية المؤقتة (Serverless). يمكنك استخدام وضع بوابة HTTP Webhook بدلاً منه.'
    );
  }

  const pairingPhoneClean = options?.pairingPhone ? normalizeWhatsAppPhone(options.pairingPhone) : '';
  if (options?.pairingPhone && !/^\d{10,15}$/.test(pairingPhoneClean)) {
    throw new Error('رقم هاتف الشيخ غير صالح. أدخل الرقم بكود الدولة (مثال: 201012345678 أو 01012345678).');
  }

  // Wipe previous session when explicitly switching numbers/QR or starting a fresh pairing flow
  const authDir = getWaAuthDir();
  if (options?.forceFreshSession) {
    if (runtime.sock && runtime.connectionState === 'connected') {
      await runtime.sock.logout().catch(() => undefined);
    }
    await closeExistingSocket(true);
  } else if (options?.pairingPhone && runtime.connectionState !== 'connected') {
    await closeExistingSocket(true);
  } else {
    await closeExistingSocket(false);
  }

  runtime.manualDisconnect = false;
  runtime.lastError = null;
  runtime.connectionState = 'connecting';
  if (options?.pairingPhone || options?.forceFreshSession || !runtime.sock) {
    runtime.shouldSendGroupPromptOnConnect = true;
  }

  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  const { version } = await fetchLatestBaileysVersion().catch(() => ({
    version: [2, 3000, 1025190524] as [number, number, number],
  }));

  const sock = makeWASocket({
    version,
    auth: state,
    logger: silentBaileysLogger as never,
    browser: Browsers.ubuntu('Dar Al-Quran Platform'),
    printQRInTerminal: false,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    connectTimeoutMs: 30_000,
  });

  runtime.sock = sock;
  sock.ev.on('creds.update', saveCreds);

  let pairingRequested = false;

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      runtime.shouldSendGroupPromptOnConnect = true;
      if (pairingPhoneClean && !state.creds.registered && !pairingRequested) {
        pairingRequested = true;
        try {
          const code = await sock.requestPairingCode(pairingPhoneClean);
          runtime.pairingCode = code;
          runtime.qrCodeDataUrl = null;
          runtime.connectionState = 'pairing_ready';
        } catch (err) {
          runtime.lastError = `تعذر توليد كود الربط: ${err instanceof Error ? err.message : String(err)}`;
        }
      } else if (!pairingPhoneClean) {
        try {
          runtime.qrCodeDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          runtime.pairingCode = null;
          runtime.connectionState = 'qr_ready';
        } catch {
          runtime.lastError = 'تعذر إنشاء صورة رمز QR.';
        }
      }
    }

    if (connection === 'open') {
      runtime.connectionState = 'connected';
      runtime.qrCodeDataUrl = null;
      runtime.pairingCode = null;
      runtime.lastError = null;
      const rawId = sock.user?.id || '';
      const phone = rawId.split('@')[0].split(':')[0] || null;
      runtime.connectedPhone = phone;
      runtime.connectedName = sock.user?.name || 'واتساب الشيخ';

      await db
        .run(
          `UPDATE whatsapp_settings SET connection_mode = 'baileys', sheikh_phone = ?, updated_at = ? WHERE id = 1`,
          phone,
          new Date().toISOString()
        )
        .catch(() => undefined);

      broadcastCommunityEvent('platform:data_changed', { reason: 'whatsapp_connected', phone });

      const currentSettings = await getWhatsAppSettings().catch(() => null);
      const shouldPrompt =
        runtime.shouldSendGroupPromptOnConnect || !currentSettings?.target_group_jid;
      runtime.shouldSendGroupPromptOnConnect = false;

      // Fetch groups and send interactive group selection message to Sheikh's own WhatsApp
      fetchSheikhWhatsAppGroups()
        .then(async (fetchedGroups) => {
          if (shouldPrompt) {
            await new Promise((r) => setTimeout(r, 1200));
            await sendGroupSelectionPromptToSheikhWhatsApp(fetchedGroups).catch(() => undefined);
          }
        })
        .catch(() => []);
    }

    if (connection === 'close') {
      const errObj = lastDisconnect?.error as { output?: { statusCode?: number }; message?: string } | undefined;
      const statusCode = errObj?.output?.statusCode;
      const loggedOut =
        statusCode === DisconnectReason.loggedOut ||
        statusCode === 401 ||
        statusCode === DisconnectReason.badSession;
      const restartRequired = statusCode === DisconnectReason.restartRequired || statusCode === 515;

      runtime.sock = null;
      runtime.connectedPhone = null;
      runtime.connectedName = null;

      if (loggedOut) {
        fs.rmSync(getWaAuthDir(), { recursive: true, force: true });
        runtime.connectionState = 'disconnected';
        runtime.qrCodeDataUrl = null;
        runtime.pairingCode = null;
        runtime.lastError = 'تم تسجيل الخروج من جلسة الواتساب. يرجى مسح QR أو إعادة الربط.';
      } else if (!runtime.manualDisconnect) {
        runtime.connectionState = 'disconnected';
        if (state.creds.registered || restartRequired) {
          runtime.reconnectTimer = setTimeout(() => {
            startWhatsAppConnection().catch((e) => {
              runtime.lastError = e instanceof Error ? e.message : String(e);
            });
          }, restartRequired ? 500 : 5_000);
        } else {
          runtime.lastError = 'انتهت مهلة الربط أو انقطع الاتصال. حاول مرة أخرى.';
        }
      } else {
        runtime.connectionState = 'disconnected';
      }
    }
  });

  // Interactive listener on Sheikh's self-chat ("Message Yourself") so he can reply with the group number inside WhatsApp
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' || !Array.isArray(messages)) return;
    for (const msg of messages) {
      try {
        const msgId = msg.key?.id;
        if (!msgId || runtime.botSentMessageIds.has(msgId)) continue;
        if (!isSheikhSelfChatJid(msg.key?.remoteJid)) continue;

        const rawText =
          msg.message?.conversation ||
          msg.message?.extendedTextMessage?.text ||
          msg.message?.ephemeralMessage?.message?.conversation ||
          msg.message?.ephemeralMessage?.message?.extendedTextMessage?.text ||
          '';
        const trimmed = normalizeArabicDigits(rawText).trim();
        if (!trimmed) continue;

        const replyTarget = msg.key.remoteJid || getSheikhSelfJid();
        if (!replyTarget) continue;

        if (/^(تحديث|الجروبات|جروبات|قائمة|القائمة)$/i.test(trimmed)) {
          await sendGroupSelectionPromptToSheikhWhatsApp(undefined, replyTarget);
          continue;
        }

        if (/^\d{1,3}$/.test(trimmed)) {
          const idx = Number(trimmed);
          const list =
            runtime.pendingGroupMenu.length > 0
              ? runtime.pendingGroupMenu
              : await fetchSheikhWhatsAppGroups().catch(() => []);

          if (list.length === 0) {
            const sent = await sock.sendMessage(replyTarget, {
              text: '⚠️ لا توجد مجموعات واتساب متاحة حالياً في حسابك. أنشئ جروب الطلاب ثم أرسل كلمة *تحديث*.',
            });
            rememberBotMessageId(sent?.key?.id);
            continue;
          }

          if (idx < 1 || idx > list.length) {
            const sent = await sock.sendMessage(replyTarget, {
              text: `⚠️ يرجى إرسال رقم صحيح من *1* إلى *${list.length}* لاختيار جروب الطلاب، أو أرسل *تحديث*.`,
            });
            rememberBotMessageId(sent?.key?.id);
            continue;
          }

          const chosen = list[idx - 1];
          const settings = await getWhatsAppSettings();
          const now = new Date().toISOString();
          await db.run(
            `UPDATE whatsapp_settings
             SET target_group_jid = ?, target_group_name = ?, daily_absence_enabled = 1, updated_at = ?
             WHERE id = 1`,
            chosen.jid,
            chosen.name,
            now
          );

          await logAudit({
            actorType: 'sheikh',
            actorLabel: 'واتساب الشيخ (اختيار من المحادثة)',
            action: 'whatsapp_group_selected_via_whatsapp',
            targetType: 'whatsapp_group',
            targetId: chosen.jid,
            details: `تم اختيار الجروب: ${chosen.name} (${chosen.participantsCount} عضو)`,
          });

          broadcastCommunityEvent('platform:data_changed', {
            reason: 'whatsapp_group_selected',
            groupJid: chosen.jid,
            groupName: chosen.name,
          });

          const time12 = formatCairoTime12Ar(
            Number(settings.daily_absence_hour ?? 8),
            Number(settings.daily_absence_minute ?? 30)
          );
          const sentConfirm = await sock.sendMessage(replyTarget, {
            text: [
              `✅ *تم اختيار واعتماد جروب الطلاب بنجاح!*`,
              ``,
              `📌 *الجروب المختار:* ${chosen.name}`,
              `⏰ *موعد إرسال الغياب اليومي التلقائي:* الساعة ${time12} بتوقيت القاهرة.`,
              `📑 *تقارير الطلاب التفصيلية:* ستصل تلقائياً على أرقام الواتساب التي يسجلها الطلاب.`,
              ``,
              `يمكنك تغيير الجروب في أي وقت بإرسال كلمة *تحديث*.`,
            ].join('\n'),
          });
          rememberBotMessageId(sentConfirm?.key?.id);
        }
      } catch {
        // Ignore single message parse error
      }
    }
  });

  // Wait briefly (up to 4.5s) so QR or pairing code is immediately available in the HTTP response if ready
  const getLiveState = (): ConnectionState => runtime.connectionState;
  for (let i = 0; i < 18; i++) {
    const currentState = getLiveState();
    if (
      currentState === 'qr_ready' ||
      currentState === 'pairing_ready' ||
      currentState === 'connected' ||
      runtime.lastError
    ) {
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  return {
    state: runtime.connectionState,
    qrCodeDataUrl: runtime.qrCodeDataUrl,
    pairingCode: runtime.pairingCode,
  };
}

function extractArrayPayload(rawJson: unknown): unknown[] {
  if (Array.isArray(rawJson)) return rawJson;
  if (rawJson && typeof rawJson === 'object') {
    const obj = rawJson as Record<string, unknown>;
    if (Array.isArray(obj.chats)) return obj.chats;
    if (Array.isArray(obj.contacts)) return obj.contacts;
    if (Array.isArray(obj.data)) return obj.data;
  }
  return [];
}

function parseCachedGroupsJson(rawJson: string | null | undefined, savedJid?: string | null, savedName?: string | null): WhatsAppGroupItem[] {
  const byJid = new Map<string, WhatsAppGroupItem>();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue;
          const jid = typeof (item as { jid?: unknown }).jid === 'string' ? (item as { jid: string }).jid.trim() : '';
          if (!jid) continue;
          const name = typeof (item as { name?: unknown }).name === 'string' && (item as { name: string }).name.trim()
            ? (item as { name: string }).name.trim()
            : jid;
          const participantsCount = Number((item as { participantsCount?: unknown }).participantsCount || 0) || 0;
          byJid.set(jid, { jid, name, participantsCount });
        }
      }
    } catch {
      // Ignore invalid cached JSON
    }
  }
  if (savedJid && savedJid.trim() && !byJid.has(savedJid.trim())) {
    byJid.set(savedJid.trim(), {
      jid: savedJid.trim(),
      name: (savedName && savedName.trim()) || savedJid.trim(),
      participantsCount: 0,
    });
  }
  return Array.from(byJid.values()).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

function extractGroupItemsFromRaw(allItems: unknown[], existingMap: Map<string, WhatsAppGroupItem>): void {
  for (const rawItem of allItems) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const g = rawItem as Record<string, unknown>;
    const rawId =
      (typeof g.id === 'string' && g.id) ||
      (typeof g.chatId === 'string' && g.chatId) ||
      (typeof g.jid === 'string' && g.jid) ||
      (typeof g.newChatId === 'string' && g.newChatId) ||
      '';
    const cleanedId = rawId.trim();
    const itemType = typeof g.type === 'string' ? g.type.toLowerCase().trim() : '';
    const isGroupItem = /@g\.us$/i.test(cleanedId) || itemType === 'group';
    if (!cleanedId || !isGroupItem) continue;

    const jid = /@g\.us$/i.test(cleanedId)
      ? cleanedId.replace(/@g\.us$/i, '@g.us')
      : `${cleanedId.replace(/[^\d-]/g, '')}@g.us`;
    if (!jid || jid === '@g.us') continue;

    const candidateName =
      (typeof g.name === 'string' && g.name.trim()) ||
      (typeof g.subject === 'string' && g.subject.trim()) ||
      (typeof g.contactName === 'string' && g.contactName.trim()) ||
      (typeof g.formattedName === 'string' && g.formattedName.trim()) ||
      (typeof g.title === 'string' && g.title.trim()) ||
      '';

    const participantsCount = Number(
      g.participantsCount || (Array.isArray(g.participants) ? g.participants.length : 0) || 0
    );

    const existing = existingMap.get(jid);
    if (!existing) {
      existingMap.set(jid, {
        jid,
        name: candidateName || jid,
        participantsCount,
      });
    } else {
      const betterName =
        existing.name === existing.jid && candidateName
          ? candidateName
          : candidateName && existing.name === existing.jid
          ? candidateName
          : existing.name;
      existingMap.set(jid, {
        jid,
        name: betterName,
        participantsCount: Math.max(existing.participantsCount, participantsCount),
      });
    }
  }
}

async function fetchWithRateLimitRetry(url: string, init: RequestInit): Promise<Response> {
  let resp = await fetch(url, init);
  if (resp.status === 429) {
    await new Promise((r) => setTimeout(r, 900));
    resp = await fetch(url, init);
  }
  return resp;
}

export async function fetchSheikhWhatsAppGroups(): Promise<WhatsAppGroupItem[]> {
  const settings = await getWhatsAppSettings();
  const shouldUseGateway =
    settings.connection_mode === 'green_api' ||
    settings.connection_mode === 'webhook' ||
    (hasGreenApiCredentials(settings) && runtime.connectionState !== 'connected');

  if (shouldUseGateway) {
    const gatewaySettings: WhatsAppSettingsRow =
      settings.connection_mode === 'wa_me' && hasGreenApiCredentials(settings)
        ? { ...settings, connection_mode: 'green_api' }
        : settings;
    const resolvedChats = await resolveGreenApiMethodUrl(gatewaySettings, 'getChats');
    const headers: Record<string, string> = {};
    if (!resolvedChats.isGreenApi && gatewaySettings.webhook_token) {
      headers.Authorization = `Bearer ${gatewaySettings.webhook_token}`;
    }

    if (resolvedChats.isGreenApi) {
      const stateResolved = await resolveGreenApiMethodUrl(gatewaySettings, 'getStateInstance');
      const stateResp = await fetchWithRateLimitRetry(stateResolved.url, {
        method: 'GET',
        signal: AbortSignal.timeout(7_000),
      }).catch(() => null);
      if (stateResp && stateResp.ok) {
        const stateJson = (await stateResp.json().catch(() => null)) as { stateInstance?: unknown } | null;
        const st = typeof stateJson?.stateInstance === 'string' ? stateJson.stateInstance : '';
        if (st && st !== 'authorized') {
          throw new Error(
            `منشأة Green-API غير مربوطة برقم واتساب حالياً (الحالة: ${st}). اضغط «تغيير الرقم / توليد QR جديد» وامسح الرمز من الهاتف لتظهر الجروبات.`
          );
        }
      } else if (stateResp && (stateResp.status === 401 || stateResp.status === 403 || stateResp.status === 404)) {
        const bodyText = await stateResp.text().catch(() => '');
        throw new Error(
          `بيانات Green-API غير صحيحة أو منتهية (${stateResp.status}): ${bodyText.slice(0, 120)}`
        );
      }
    }

    const fetchGroupsSource = async (url: string): Promise<unknown[]> => {
      const resp = await fetchWithRateLimitRetry(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(12_000),
      });
      if (!resp.ok) {
        const bodyText = await resp.text().catch(() => '');
        if (resp.status === 429) {
          throw new Error('(429) تم إرسال طلبات متتالية سريعة لبوابة Green-API — انتظر لحظة ثم أعد المحاولة.');
        }
        throw new Error(`(${resp.status}) ${bodyText.slice(0, 140)}`);
      }
      const rawJson = (await resp.json().catch(() => null)) as unknown;
      return extractArrayPayload(rawJson);
    };

    const groupMap = new Map<string, WhatsAppGroupItem>();
    const errorMessages: string[] = [];
    let anySucceeded = false;

    if (resolvedChats.isGreenApi) {
      // Query getContacts?group=true first sequentially (returns only WhatsApp groups quickly without 429 burst)
      const resolvedContacts = await resolveGreenApiMethodUrl(gatewaySettings, 'getContacts').catch(() => null);
      if (resolvedContacts) {
        try {
          const contactsGroupUrl = `${resolvedContacts.url}${resolvedContacts.url.includes('?') ? '&' : '?'}group=true`;
          const contactGroups = await fetchGroupsSource(contactsGroupUrl);
          anySucceeded = true;
          extractGroupItemsFromRaw(contactGroups, groupMap);
        } catch (err) {
          errorMessages.push(err instanceof Error ? err.message : String(err));
        }
        await new Promise((r) => setTimeout(r, 320));
      }
    }

    try {
      const chats = await fetchGroupsSource(resolvedChats.url);
      anySucceeded = true;
      extractGroupItemsFromRaw(chats, groupMap);
    } catch (err) {
      errorMessages.push(err instanceof Error ? err.message : String(err));
    }

    if (!anySucceeded || (groupMap.size === 0 && errorMessages.length > 0)) {
      throw new Error(`تعذر جلب الجروبات من Green-API: ${errorMessages[0] || 'فشل الاتصال'}`);
    }

    if (gatewaySettings.target_group_jid && !groupMap.has(gatewaySettings.target_group_jid)) {
      groupMap.set(gatewaySettings.target_group_jid, {
        jid: gatewaySettings.target_group_jid,
        name: gatewaySettings.target_group_name || gatewaySettings.target_group_jid,
        participantsCount: 0,
      });
    }

    const list = Array.from(groupMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    runtime.groupsCache = list;
    await db
      .run(
        'UPDATE whatsapp_settings SET cached_groups_json = ?, updated_at = ? WHERE id = 1',
        JSON.stringify(list),
        new Date().toISOString()
      )
      .catch(() => undefined);
    return list;
  }

  if (!runtime.sock || runtime.connectionState !== 'connected') {
    throw new Error('حساب واتساب الشيخ غير متصل حالياً. يرجى ربط الواتساب أولاً أو استخدام بوابة Green-API.');
  }
  const participating = await runtime.sock.groupFetchAllParticipating();
  const list: WhatsAppGroupItem[] = Object.values(participating)
    .map((g) => ({
      jid: g.id,
      name: g.subject || g.id,
      participantsCount: Array.isArray(g.participants) ? g.participants.length : 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  runtime.groupsCache = list;
  await db
    .run(
      'UPDATE whatsapp_settings SET cached_groups_json = ?, updated_at = ? WHERE id = 1',
      JSON.stringify(list),
      new Date().toISOString()
    )
    .catch(() => undefined);
  return list;
}

export async function sendGroupSelectionPromptToSheikhWhatsApp(
  preloadedGroups?: WhatsAppGroupItem[],
  explicitTargetJid?: string
): Promise<{ ok: boolean; groupsCount: number }> {
  if (!runtime.sock || runtime.connectionState !== 'connected') {
    throw new Error('حساب واتساب الشيخ غير متصل حالياً.');
  }
  const targetJid = explicitTargetJid || getSheikhSelfJid();
  if (!targetJid) {
    throw new Error('تعذر تحديد رقم واتساب الشيخ لإرسال قائمة الجروبات.');
  }

  const groups = preloadedGroups ?? (await fetchSheikhWhatsAppGroups());
  runtime.pendingGroupMenu = groups;

  const settings = await getWhatsAppSettings();
  const time12 = formatCairoTime12Ar(
    Number(settings.daily_absence_hour ?? 8),
    Number(settings.daily_absence_minute ?? 30)
  );

  let text: string;
  if (groups.length === 0) {
    text = [
      `🕌 *منصة مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم*`,
      `✅ *تم ربط واتساب فضيلة الشيخ بالمنصة بنجاح!*`,
      ``,
      `⚠️ لم يتم العثور على جروبات واتساب في حسابك حالياً.`,
      `أنشئ جروب الطلاب على الواتساب ثم أرسل هنا كلمة *تحديث* لتظهر لك القائمة وتختار الجروب.`,
    ].join('\n');
  } else {
    const numberedLines = groups
      .slice(0, 40)
      .map((g, index) => `${index + 1}. *${g.name}* (${g.participantsCount} عضو)`);

    text = [
      `🕌 *منصة مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم*`,
      `✅ *تم ربط واتساب فضيلة الشيخ بالمنصة بنجاح!*`,
      ``,
      `📌 *اختر الآن جروب الطلاب الذي سيُرسل إليه تقرير الغياب يومياً (الساعة ${time12} بتوقيت القاهرة) تلقائياً:*`,
      `أرسل *رقم الجروب فقط* في هذه المحادثة:`,
      ``,
      ...numberedLines,
      ``,
      settings.target_group_name
        ? `ℹ️ الجروب المحدد حالياً: *${settings.target_group_name}* (يمكنك تغييره بإرسال رقم آخر)`
        : `💡 بمجرد إرسال الرقم سيتم تفعيل الإرسال اليومي التلقائي فوراً.`,
    ].join('\n');
  }

  const sent = await runtime.sock.sendMessage(targetJid, { text });
  rememberBotMessageId(sent?.key?.id);

  await logWhatsAppMessage({
    jobType: 'manual_test',
    recipient: targetJid,
    recipientName: 'واتساب الشيخ (قائمة اختيار الجروب)',
    messageBody: text,
    status: 'sent',
  }).catch(() => undefined);

  return { ok: true, groupsCount: groups.length };
}

export async function getWhatsAppStatusPayload() {
  const settings = await getWhatsAppSettings();
  const logs = await db.all<Record<string, unknown>>(
    `SELECT id, job_type, recipient, recipient_name, student_id, message_body, status, error_message, sent_at
     FROM whatsapp_message_logs
     ORDER BY id DESC
     LIMIT 60`
  );
  const studentsLinkedRow = await db.get<{
    linked: number;
    reachable: number;
    telegram_linked: number;
    total: number;
  }>(
    `SELECT
      COALESCE(SUM(CASE WHEN parent_whatsapp_linked = 1 AND parent_whatsapp IS NOT NULL AND parent_whatsapp != '' THEN 1 ELSE 0 END), 0) as linked,
      COALESCE(SUM(CASE WHEN (parent_whatsapp IS NOT NULL AND parent_whatsapp != '') OR (phone IS NOT NULL AND phone != '') THEN 1 ELSE 0 END), 0) as reachable,
      COALESCE(SUM(CASE WHEN telegram_chat_id IS NOT NULL AND telegram_chat_id != '' THEN 1 ELSE 0 END), 0) as telegram_linked,
      COUNT(*) as total
     FROM users
     WHERE role = 'student' AND status = 'active'`
  );

  const persistedGroups =
    runtime.groupsCache.length > 0
      ? runtime.groupsCache
      : parseCachedGroupsJson(settings.cached_groups_json, settings.target_group_jid, settings.target_group_name);

  const effectiveTelegramToken = Boolean(
    (settings.telegram_bot_token && settings.telegram_bot_token.trim()) ||
      (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_BOT_TOKEN.trim())
  );

  return {
    runtime: {
      connectionState: runtime.connectionState,
      qrCodeDataUrl: runtime.qrCodeDataUrl,
      pairingCode: runtime.pairingCode,
      connectedPhone: runtime.connectedPhone,
      connectedName: runtime.connectedName,
      lastError: runtime.lastError,
      serverless: isServerlessRuntime(),
      persistentStorageReady: isPersistentStorageReady(),
      groups: persistedGroups,
    },
    settings: {
      id: settings.id,
      connection_mode: settings.connection_mode,
      sheikh_phone: settings.sheikh_phone,
      target_group_jid: settings.target_group_jid,
      target_group_name: settings.target_group_name,
      daily_absence_enabled: Boolean(settings.daily_absence_enabled),
      daily_absence_hour: settings.daily_absence_hour,
      daily_absence_minute: settings.daily_absence_minute,
      last_daily_absence_sent_date: settings.last_daily_absence_sent_date,
      weekly_reports_enabled: Boolean(settings.weekly_reports_enabled),
      weekly_reports_day: settings.weekly_reports_day,
      weekly_reports_hour: settings.weekly_reports_hour,
      last_weekly_report_week_key: settings.last_weekly_report_week_key,
      webhook_url: settings.webhook_url || '',
      hasWebhookToken: Boolean(settings.webhook_token),
      green_api_url: settings.green_api_url || 'https://api.green-api.com',
      green_api_instance_id: settings.green_api_instance_id || '',
      hasGreenApiToken: Boolean(settings.green_api_token),
      telegram_enabled: Boolean(settings.telegram_enabled),
      hasTelegramBotToken: effectiveTelegramToken,
      telegram_bot_username: settings.telegram_bot_username || '',
      telegram_sheikh_chat_id: settings.telegram_sheikh_chat_id || '',
      telegram_last_daily_absence_date: settings.telegram_last_daily_absence_date || null,
      telegram_last_weekly_report_week_key: settings.telegram_last_weekly_report_week_key || null,
      updated_at: settings.updated_at,
    },
    parentStats: {
      linkedStudents: Number(studentsLinkedRow?.linked || 0),
      reachableStudents: Number(studentsLinkedRow?.reachable || 0),
      telegramLinkedStudents: Number(studentsLinkedRow?.telegram_linked || 0),
      totalActiveStudents: Number(studentsLinkedRow?.total || 0),
    },
    logs,
  };
}

async function fetchGreenApiConnectedPhone(settings: WhatsAppSettingsRow): Promise<string | null> {
  try {
    const waResolved = await resolveGreenApiMethodUrl(
      { ...settings, connection_mode: 'green_api' },
      'getWaSettings'
    );
    const resp = await fetch(waResolved.url, {
      method: 'GET',
      signal: AbortSignal.timeout(5_000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json().catch(() => null)) as { phone?: unknown } | null;
    const rawPhone = typeof data?.phone === 'string' || typeof data?.phone === 'number' ? String(data.phone) : '';
    const cleaned = normalizeWhatsAppPhone(rawPhone);
    return cleaned && isValidWhatsAppPhone(cleaned) ? cleaned : null;
  } catch {
    return null;
  }
}

export async function getGreenApiInstanceState(): Promise<{
  stateInstance: string;
  connectedPhone: string | null;
}> {
  const settings = await getWhatsAppSettings();
  const resolved = await resolveGreenApiMethodUrl(
    { ...settings, connection_mode: 'green_api' },
    'getStateInstance'
  );
  const resp = await fetch(resolved.url, {
    method: 'GET',
    signal: AbortSignal.timeout(7_000),
  });
  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    throw new Error(`تعذر فحص حالة Green-API (${resp.status}): ${bodyText.slice(0, 140)}`);
  }
  const data = (await resp.json().catch(() => null)) as { stateInstance?: unknown } | null;
  const stateInstance = typeof data?.stateInstance === 'string' ? data.stateInstance : 'unknown';
  let connectedPhone: string | null = null;

  if (stateInstance === 'authorized') {
    runtime.qrCodeDataUrl = null;
    runtime.pairingCode = null;
    runtime.lastError = null;
    connectedPhone = await fetchGreenApiConnectedPhone(settings);
    if (connectedPhone) {
      runtime.connectedPhone = connectedPhone;
      if (connectedPhone !== settings.sheikh_phone) {
        await db
          .run(
            'UPDATE whatsapp_settings SET sheikh_phone = ?, updated_at = ? WHERE id = 1',
            connectedPhone,
            new Date().toISOString()
          )
          .catch(() => undefined);
      }
    }
  }
  return { stateInstance, connectedPhone };
}

async function waitForGreenApiLoggedOutState(settings: WhatsAppSettingsRow): Promise<void> {
  const greenSettings: WhatsAppSettingsRow = { ...settings, connection_mode: 'green_api' };
  const logoutResolved = await resolveGreenApiMethodUrl(greenSettings, 'logout');
  const stateResolved = await resolveGreenApiMethodUrl(greenSettings, 'getStateInstance');

  const logoutResp = await fetch(logoutResolved.url, {
    method: 'GET',
    signal: AbortSignal.timeout(8_000),
  });
  if (logoutResp.status === 401 || logoutResp.status === 403 || logoutResp.status === 404) {
    const bodyText = await logoutResp.text().catch(() => '');
    throw new Error(`فشل التحقق من بيانات Green-API (${logoutResp.status}): ${bodyText.slice(0, 140)}`);
  }

  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, i === 0 ? 700 : 900));
    const stResp = await fetch(stateResolved.url, {
      method: 'GET',
      signal: AbortSignal.timeout(5_000),
    }).catch(() => null);
    if (stResp?.ok) {
      const stData = (await stResp.json().catch(() => null)) as { stateInstance?: unknown } | null;
      if (stData?.stateInstance === 'notAuthorized') {
        return;
      }
    }
    if (i === 2) {
      await fetch(logoutResolved.url, { method: 'GET', signal: AbortSignal.timeout(6_000) }).catch(() => undefined);
    }
  }
}

export async function logoutAndFetchGreenApiQr(): Promise<{
  ok: boolean;
  qrCodeDataUrl: string;
  stateInstance: string;
}> {
  const settings = await getWhatsAppSettings();
  const greenSettings: WhatsAppSettingsRow = { ...settings, connection_mode: 'green_api' };
  const logoutResolved = await resolveGreenApiMethodUrl(greenSettings, 'logout');
  const qrResolved = await resolveGreenApiMethodUrl(greenSettings, 'qr');

  await waitForGreenApiLoggedOutState(settings);

  let qrDataUrl: string | null = null;
  let lastQrError = 'لم يتم استلام رمز QR من بوابة Green-API بعد.';

  for (let attempt = 0; attempt < 6; attempt++) {
    const qrResp = await fetch(qrResolved.url, {
      method: 'GET',
      signal: AbortSignal.timeout(8_000),
    });

    if (qrResp.status === 401 || qrResp.status === 403 || qrResp.status === 404) {
      const bodyText = await qrResp.text().catch(() => '');
      throw new Error(`تعذر طلب QR من Green-API (${qrResp.status}): ${bodyText.slice(0, 140)}`);
    }

    const qrJson = (await qrResp.json().catch(() => null)) as {
      type?: unknown;
      message?: unknown;
    } | null;

    if (qrJson?.type === 'qrCode') {
      const sanitized = sanitizeQrDataUrl(qrJson.message);
      if (sanitized) {
        qrDataUrl = sanitized;
        break;
      }
      lastQrError = 'صيغة صورة الـ QR المستلمة من Green-API غير صالحة.';
    } else if (qrJson?.type === 'alreadyLogged') {
      lastQrError = 'ما زال الرقم السابق قيد تسجيل الخروج في Green-API — اضغط مرة أخرى بعد ثانيتين.';
      await fetch(logoutResolved.url, { method: 'GET', signal: AbortSignal.timeout(6_000) }).catch(() => undefined);
    } else if (typeof qrJson?.message === 'string' && qrJson.message.trim()) {
      lastQrError = `استجابة Green-API: ${qrJson.message.trim().slice(0, 140)}`;
    } else if (!qrResp.ok) {
      lastQrError = `تعذر توليد QR من Green-API (${qrResp.status}).`;
    }

    if (attempt < 5) {
      await new Promise((r) => setTimeout(r, 900));
    }
  }

  if (!qrDataUrl) {
    throw new Error(lastQrError);
  }

  runtime.qrCodeDataUrl = qrDataUrl;
  runtime.pairingCode = null;
  runtime.connectedPhone = null;
  runtime.lastError = null;

  await logAudit({
    actorType: 'sheikh',
    actorLabel: 'بوابة Green-API',
    action: 'whatsapp_green_api_qr_generated',
    targetType: 'whatsapp_settings',
    targetId: 1,
    details: `تم تنفيذ logout وتوليد QR جديد للمنشأة ${settings.green_api_instance_id || ''}`,
  });

  return {
    ok: true,
    qrCodeDataUrl: qrDataUrl,
    stateInstance: 'notAuthorized',
  };
}

export async function logoutAndRequestGreenApiPairingCode(rawPhone: string): Promise<{
  ok: boolean;
  pairingCode: string;
  phone: string;
  stateInstance: string;
}> {
  const cleanPhone = normalizeWhatsAppPhone(rawPhone);
  if (!isValidWhatsAppPhone(cleanPhone)) {
    throw new Error('رقم هاتف الشيخ غير صالح. أدخل الرقم بكود الدولة أو بصيغة مصرية (مثال: 01012345678 أو 201012345678).');
  }

  const settings = await getWhatsAppSettings();
  const greenSettings: WhatsAppSettingsRow = { ...settings, connection_mode: 'green_api' };
  const authCodeResolved = await resolveGreenApiMethodUrl(greenSettings, 'getAuthorizationCode');

  await db.run(
    'UPDATE whatsapp_settings SET sheikh_phone = ?, updated_at = ? WHERE id = 1',
    cleanPhone,
    new Date().toISOString()
  );

  await waitForGreenApiLoggedOutState(settings);

  const phoneNumberNumeric = Number(cleanPhone);
  const resp = await fetch(authCodeResolved.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      phoneNumber: Number.isSafeInteger(phoneNumberNumeric) ? phoneNumberNumeric : cleanPhone,
    }),
    signal: AbortSignal.timeout(12_000),
  });

  const data = (await resp.json().catch(() => null)) as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
    error?: unknown;
  } | null;

  if (!resp.ok || data?.status === false || typeof data?.code !== 'string' || !data.code.trim()) {
    const rawMsg =
      (typeof data?.message === 'string' && data.message) ||
      (typeof data?.error === 'string' && data.error) ||
      `رمز الاستجابة (${resp.status})`;
    throw new Error(
      `تعذر توليد كود ربط الهاتف من Green-API: ${rawMsg.slice(0, 140)} — يمكنك الضغط على «تغيير الرقم / توليد QR جديد» كبديل فوري.`
    );
  }

  const pairingCode = data.code.trim();
  runtime.pairingCode = pairingCode;
  runtime.qrCodeDataUrl = null;
  runtime.connectedPhone = null;
  runtime.lastError = null;

  await logAudit({
    actorType: 'sheikh',
    actorLabel: 'بوابة Green-API',
    action: 'whatsapp_green_api_pairing_code_generated',
    targetType: 'whatsapp_settings',
    targetId: 1,
    details: `تم تسجيل الخروج وطلب كود ربط للرقم الجديد +${cleanPhone} على المنشأة ${settings.green_api_instance_id || ''}`,
  });

  return {
    ok: true,
    pairingCode,
    phone: cleanPhone,
    stateInstance: 'notAuthorized',
  };
}

export async function logWhatsAppMessage(entry: {
  jobType:
    | 'daily_absence_group'
    | 'weekly_parent_report'
    | 'student_instant_report'
    | 'manual_test'
    | 'telegram_daily_absence_group'
    | 'telegram_daily_absence_parent'
    | 'telegram_weekly_parent_report'
    | 'telegram_student_instant_report';
  recipient: string;
  recipientName?: string | null;
  studentId?: number | null;
  messageBody: string;
  status: 'sent' | 'failed';
  errorMessage?: string | null;
}): Promise<void> {
  await db.run(
    `INSERT INTO whatsapp_message_logs (
      job_type, recipient, recipient_name, student_id, message_body, status, error_message, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    entry.jobType,
    entry.recipient,
    entry.recipientName ?? null,
    entry.studentId ?? null,
    entry.messageBody,
    entry.status,
    entry.errorMessage ?? null,
    new Date().toISOString()
  );
}

export async function sendWhatsAppMessage(params: {
  targetJidOrPhone: string;
  isGroup: boolean;
  message: string;
  jobType: 'daily_absence_group' | 'weekly_parent_report' | 'student_instant_report' | 'manual_test';
  recipientName?: string | null;
  studentId?: number | null;
}): Promise<{ ok: boolean; error?: string }> {
  const settings = await getWhatsAppSettings();
  const isGatewayMode = settings.connection_mode === 'green_api' || settings.connection_mode === 'webhook';
  const target = isGatewayMode
    ? formatGreenApiChatId(params.targetJidOrPhone, params.isGroup)
    : params.isGroup
    ? params.targetJidOrPhone.trim()
    : phoneToWhatsAppJid(params.targetJidOrPhone);

  try {
    if (settings.connection_mode === 'wa_me') {
      throw new Error(
        'تم ضبط الواتساب على وضع الإرسال السريع (wa.me). استخدم زر «إرسال واتساب» لفتح التطبيق مباشرة بالرسالة جاهزة.'
      );
    } else if (isGatewayMode) {
      const resolved = await resolveGreenApiMethodUrl(settings, 'sendMessage');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (!resolved.isGreenApi && settings.webhook_token) {
        headers.Authorization = `Bearer ${settings.webhook_token}`;
      }
      const resp = await fetchWithRateLimitRetry(resolved.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          chatId: target,
          message: params.message,
        }),
        signal: AbortSignal.timeout(12_000),
      });
      const respText = await resp.text().catch(() => '');
      let respJson: {
        idMessage?: unknown;
        invokeStatus?: { status?: unknown; description?: unknown };
        correspondentsStatus?: { status?: unknown; description?: unknown };
        error?: unknown;
        message?: unknown;
      } | null = null;
      if (respText) {
        try {
          respJson = JSON.parse(respText);
        } catch {
          respJson = null;
        }
      }
      const invokeSt = typeof respJson?.invokeStatus?.status === 'string'
        ? respJson.invokeStatus.status.toUpperCase()
        : '';
      const corrSt = typeof respJson?.correspondentsStatus?.status === 'string'
        ? respJson.correspondentsStatus.status.toUpperCase()
        : '';
      const isQuotaExceeded =
        resp.status === 466 ||
        invokeSt === 'QUOTE_EXCEEDED' ||
        corrSt === 'QUOTE_EXCEEDED' ||
        /quote_exceeded|monthly quota/i.test(respText);

      if (isQuotaExceeded) {
        throw new Error(
          'تم بلوغ الحد الشهري للمحادثات في خطة Green-API المجانية (3 محادثات شهرياً — رمز 466 / QUOTE_EXCEEDED). يرجى الترقية في Green-API أو استخدام زر «إرسال واتساب» المباشر (wa.me).'
        );
      }

      if (!resp.ok) {
        if (resp.status === 429) {
          throw new Error(
            'تم بلوغ حد سرعة الإرسال المؤقت في Green-API (429). حاول مجدداً بعد لحظات.'
          );
        }
        if (/not\s*authorized/i.test(respText)) {
          throw new Error(
            'منشأة Green-API غير مربوطة برقم واتساب حالياً (notAuthorized). اضغط «تغيير الرقم / توليد QR جديد» وامسح الرمز أولاً.'
          );
        }
        if (resp.status === 400 && /chatid|exists|phone|number/i.test(respText)) {
          throw new Error(
            `رقم المستلم (${target}) غير مسجل على واتساب أو بصيغة غير صالحة.`
          );
        }
        throw new Error(`فشل الإرسال عبر البوابة (${resp.status}): ${respText.slice(0, 140)}`);
      }
      if (invokeSt && invokeSt !== 'OK' && invokeSt !== 'SUCCESS') {
        const desc =
          typeof respJson?.invokeStatus?.description === 'string'
            ? respJson.invokeStatus.description
            : respText;
        throw new Error(`رفضت البوابة إرسال الرسالة (${invokeSt}): ${desc.slice(0, 140)}`);
      }
      if (
        resolved.isGreenApi &&
        !respJson?.idMessage &&
        (typeof respJson?.error === 'string' || typeof respJson?.message === 'string')
      ) {
        const rawErr = String(respJson?.error || respJson?.message || respText);
        throw new Error(`لم يتم تأكيد الإرسال من Green-API: ${rawErr.slice(0, 140)}`);
      }
    } else {
      if (!runtime.sock || runtime.connectionState !== 'connected') {
        throw new Error('واتساب الشيخ غير متصل حالياً. يرجى ربط الحساب أولاً.');
      }
      const sent = await runtime.sock.sendMessage(target, { text: params.message });
      rememberBotMessageId(sent?.key?.id);
    }

    await logWhatsAppMessage({
      jobType: params.jobType,
      recipient: target,
      recipientName: params.recipientName ?? null,
      studentId: params.studentId ?? null,
      messageBody: params.message,
      status: 'sent',
    });
    return { ok: true };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await logWhatsAppMessage({
      jobType: params.jobType,
      recipient: target,
      recipientName: params.recipientName ?? null,
      studentId: params.studentId ?? null,
      messageBody: params.message,
      status: 'failed',
      errorMessage: errMsg,
    });
    return { ok: false, error: errMsg };
  }
}

export async function buildDailyAbsenceReport(settingsOverride?: WhatsAppSettingsRow): Promise<{
  date: string;
  absentCount: number;
  unmarkedCount: number;
  presentCount: number;
  excusedCount: number;
  totalMustAttend: number;
  holidayTitle: string | null;
  scheduledTime12: string;
  absentStudents: Array<{
    id: number;
    student_code: string;
    full_name: string;
    group_name: string | null;
    status: 'absent' | 'unmarked';
  }>;
  message: string;
}> {
  const settings = settingsOverride || (await getWhatsAppSettings());
  const cairo = getCairoHourMinute();
  const todayCairo = cairo.dateStr;

  const holiday = await db.get<{ title: string }>(
    'SELECT title FROM official_holidays WHERE holiday_date = ?',
    todayCairo
  );

  const activeStudents = await db.all<{
    id: number;
    student_code: string;
    full_name: string;
    group_name: string | null;
  }>(
    `SELECT u.id, u.student_code, u.full_name, g.name as group_name
     FROM users u
     LEFT JOIN groups g ON g.id = u.group_id
     WHERE u.role = 'student' AND u.status = 'active' AND u.must_attend = 1
     ORDER BY g.name ASC, u.full_name ASC`
  );

  const todayAtt = await db.all<{ student_id: number; status: string }>(
    `SELECT student_id, status FROM attendance_records WHERE attendance_date = ?`,
    todayCairo
  );
  const attMap = new Map<number, string>(todayAtt.map((a) => [a.student_id, a.status]));

  const todayRecs = await db.all<{ student_id: number }>(
    `SELECT DISTINCT student_id FROM memorization_records WHERE recorded_date = ?`,
    todayCairo
  );
  const recitedSet = new Set(todayRecs.map((r) => r.student_id));

  const absentList: typeof activeStudents = [];
  const unmarkedList: typeof activeStudents = [];
  let presentCount = 0;
  let excusedCount = 0;

  for (const st of activeStudents) {
    const status = attMap.get(st.id);
    if (status === 'absent') {
      absentList.push(st);
    } else if (status === 'present' || recitedSet.has(st.id)) {
      presentCount++;
    } else if (status === 'excused') {
      excusedCount++;
    } else {
      unmarkedList.push(st);
    }
  }

  const combinedAbsent = [...absentList, ...unmarkedList];
  const dayLabel = new Intl.DateTimeFormat('ar-EG', {
    timeZone: 'Africa/Cairo',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date());

  const scheduledTime12 = formatCairoTime12Ar(
    Number(settings.daily_absence_hour ?? 8),
    Number(settings.daily_absence_minute ?? 30)
  );
  const lines: string[] = [
    `🕌 *مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم*`,
    `📋 *تقرير الغياب اليومي (الساعة ${scheduledTime12} بتوقيت القاهرة)*`,
    `📅 ${dayLabel} (${todayCairo})`,
    holiday ? `⚠️ ملاحظة: اليوم مسجل كعطلة رسمية (${holiday.title})` : '',
    ``,
    `📊 *ملخص الحضور:*`,
    `• إجمالي الطلاب الملتزمين: ${activeStudents.length}`,
    `• الحاضرون: ${presentCount}`,
    `• غياب بعذر: ${excusedCount}`,
    `• *الغائبون / لم يحضروا حتى الآن: ${combinedAbsent.length}*`,
    ``,
  ].filter((l) => l !== '');

  if (combinedAbsent.length === 0) {
    lines.push('✅ *ما شاء الله! جميع الطلاب حضروا اليوم ولا توجد أي حالات غياب.*');
  } else {
    lines.push('📌 *قائمة الطلاب الغائبين اليوم:*');
    combinedAbsent.forEach((st, idx) => {
      const tag = attMap.get(st.id) === 'absent' ? 'غائب مسجل' : 'لم يحضر بعد';
      lines.push(
        `${idx + 1}. *${st.full_name}* (${st.student_code}) — ${st.group_name || 'بدون حلقة'} [${tag}]`
      );
    });
  }

  return {
    date: todayCairo,
    absentCount: absentList.length,
    unmarkedCount: unmarkedList.length,
    presentCount,
    excusedCount,
    totalMustAttend: activeStudents.length,
    holidayTitle: holiday?.title || null,
    scheduledTime12,
    absentStudents: [
      ...absentList.map((st) => ({ ...st, status: 'absent' as const })),
      ...unmarkedList.map((st) => ({ ...st, status: 'unmarked' as const })),
    ],
    message: lines.join('\n'),
  };
}

export async function sendDailyAbsenceReportToGroup(options?: {
  force?: boolean;
  actorLabel?: string;
}): Promise<{
  executed: boolean;
  skippedReason?: string;
  date: string;
  absentCount: number;
  unmarkedCount: number;
  presentCount: number;
  message?: string;
  error?: string;
}> {
  const settings = await getWhatsAppSettings();
  const cairo = getCairoHourMinute();
  const todayCairo = cairo.dateStr;

  if (!options?.force) {
    if (!settings.daily_absence_enabled) {
      return {
        executed: false,
        skippedReason: 'إرسال تقرير الغياب اليومي معطل.',
        date: todayCairo,
        absentCount: 0,
        unmarkedCount: 0,
        presentCount: 0,
      };
    }
    if (!settings.target_group_jid) {
      return {
        executed: false,
        skippedReason: 'لم يتم تحديد جروب الشيخ على الواتساب.',
        date: todayCairo,
        absentCount: 0,
        unmarkedCount: 0,
        presentCount: 0,
      };
    }
    const targetHour = Number(settings.daily_absence_hour ?? 8);
    const targetMinute = Number(settings.daily_absence_minute ?? 30);
    if (cairo.hour < targetHour || (cairo.hour === targetHour && cairo.minute < targetMinute)) {
      return {
        executed: false,
        skippedReason: `لم يحن موعد الإرسال (${formatCairoTime12Ar(targetHour, targetMinute)} بتوقيت القاهرة)`,
        date: todayCairo,
        absentCount: 0,
        unmarkedCount: 0,
        presentCount: 0,
      };
    }
    if (settings.last_daily_absence_sent_date === todayCairo) {
      return {
        executed: false,
        skippedReason: 'تم إرسال تقرير الغياب لهذا اليوم مسبقاً.',
        date: todayCairo,
        absentCount: 0,
        unmarkedCount: 0,
        presentCount: 0,
      };
    }
  }

  if (!settings.target_group_jid) {
    return {
      executed: false,
      skippedReason: 'يرجى اختيار جروب الشيخ المستهدف على الواتساب أولاً.',
      date: todayCairo,
      absentCount: 0,
      unmarkedCount: 0,
      presentCount: 0,
    };
  }

  const report = await buildDailyAbsenceReport(settings);
  if (report.holidayTitle && !options?.force) {
    await db.run(
      'UPDATE whatsapp_settings SET last_daily_absence_sent_date = ?, updated_at = ? WHERE id = 1',
      todayCairo,
      new Date().toISOString()
    );
    return {
      executed: false,
      skippedReason: `اليوم عطلة رسمية: ${report.holidayTitle}`,
      date: todayCairo,
      absentCount: 0,
      unmarkedCount: 0,
      presentCount: 0,
    };
  }

  const sendRes = await sendWhatsAppMessage({
    targetJidOrPhone: settings.target_group_jid,
    isGroup: true,
    message: report.message,
    jobType: 'daily_absence_group',
    recipientName: settings.target_group_name || 'جروب الشيخ',
  });

  if (sendRes.ok && !options?.force) {
    await db.run(
      'UPDATE whatsapp_settings SET last_daily_absence_sent_date = ?, updated_at = ? WHERE id = 1',
      todayCairo,
      new Date().toISOString()
    );
  }

  if (sendRes.ok) {
    await logAudit({
      actorType: options?.force ? 'sheikh' : 'system',
      actorLabel: options?.actorLabel || `مجدول الواتساب اليومي (${report.scheduledTime12} بتوقيت القاهرة)`,
      action: 'whatsapp_daily_absence_sent',
      targetType: 'whatsapp_group',
      targetId: settings.target_group_jid,
      details: `التاريخ: ${todayCairo} | غائبون/لم يحضروا: ${report.absentCount + report.unmarkedCount}`,
    });
  } else {
    await logTechnical('warn', 'whatsapp_daily_absence', 'فشل إرسال تقرير الغياب لجروب الشيخ', sendRes.error);
  }

  return {
    executed: sendRes.ok,
    date: todayCairo,
    absentCount: report.absentCount,
    unmarkedCount: report.unmarkedCount,
    presentCount: report.presentCount,
    message: report.message,
    error: sendRes.error,
  };
}

export function getDateDaysAgoCairo(daysAgo: number): string {
  const shifted = new Date(Date.now() - daysAgo * 86400_000);
  return getCairoDateString(shifted);
}

export function getCairoWeekKeyForDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86400_000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function getCurrentCairoWeekKey(): string {
  return getCairoWeekKeyForDate(getCairoDateString());
}

interface WeeklyReportStudentRow {
  id: number;
  full_name: string;
  student_code: string;
  phone?: string | null;
  parent_whatsapp: string | null;
  parent_relation: string | null;
  parent_whatsapp_linked: number;
  group_name: string | null;
  teacher_name: string | null;
  is_khatem: number;
}

function formatWeeklyStudentReportMessage(params: {
  student: WeeklyReportStudentRow;
  startDate: string;
  endDate: string;
  balance: number;
  weeklyGained: number;
  weeklyDeducted: number;
  attRows: Array<{ status: string }>;
  memRows: Array<{
    surah_name: string;
    pages_count: number;
    grade: string;
    recorded_date: string;
  }>;
  weeklyWirds: Array<{
    wird_type: 'madi' | 'lawh';
    content_title: string;
    status: string;
    grade: string | null;
    target_date: string;
  }>;
}): string {
  const { student, startDate, endDate, balance, weeklyGained, weeklyDeducted, attRows, memRows, weeklyWirds } = params;
  const presentDays = attRows.filter((a) => a.status === 'present').length;
  const absentDays = attRows.filter((a) => a.status === 'absent').length;
  const excusedDays = attRows.filter((a) => a.status === 'excused').length;

  const totalPagesWeek = memRows.reduce((s, r) => s + Number(r.pages_count || 0), 0);
  const gradedWirds = weeklyWirds.filter((w) => w.status === 'graded');
  const pendingWirds = weeklyWirds.filter((w) => w.status === 'pending');
  const repeatWirds = gradedWirds.filter((w) => w.grade === 'إعادة');

  const greetingTitle =
    student.parent_relation === 'الطالب نفسه'
      ? `الطالب الفاضل / ${student.full_name}`
      : student.parent_relation === 'الأم'
      ? 'الأم الفاضلة / والدة الطالب'
      : student.parent_relation === 'الأب'
      ? 'الأب الفاضل / والد الطالب'
      : 'ولي أمر الطالب الفاضل';

  const latestMadiPending = weeklyWirds.find((w) => w.wird_type === 'madi' && w.status === 'pending');
  const latestLawhPending = weeklyWirds.find((w) => w.wird_type === 'lawh' && w.status === 'pending');

  const lines: string[] = [
    `🕌 *مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم*`,
    `📑 *التقرير التفصيلي لمتابعة الطالب*`,
    `🗓️ الفترة: من ${startDate} إلى ${endDate}`,
    ``,
    `السلام عليكم ورحمة الله وبركاته، ${greetingTitle}:`,
    `👤 *الطالب:* ${student.full_name} (${student.student_code})`,
    `📖 *المسار:* ${student.is_khatem ? 'خاتم للقرآن الكريم (ماضي)' : 'حفظ ومراجعة (ماضي ولوح)'}`,
    `📚 *الحلقة:* ${student.group_name || 'غير محددة'}${student.teacher_name ? ` · المعلم: ${student.teacher_name}` : ''}`,
    ``,
    `📅 *ملخص الحضور والانضباط (آخر 7 أيام):*`,
    `• أيام الحضور: ${presentDays}`,
    `• أيام الغياب: ${absentDays}`,
    `• غياب بعذر: ${excusedDays}`,
    ``,
    `⭐ *رصيد النقاط والتحفيز:*`,
    `• الرصيد الإجمالي الحالي: *${balance} نقطة*`,
    `• النقاط المكتسبة هذا الأسبوع: +${weeklyGained} نقطة`,
    `• الخصومات هذا الأسبوع: ${weeklyDeducted} نقطة`,
    ``,
    `📗 *إنجاز التسميع والأوراد هذا الأسبوع:*`,
    `• عدد جلسات التسميع المسجلة: ${memRows.length} (إجمالي ${totalPagesWeek.toFixed(1)} وجه/صفحة)`,
    `• الأوراد المُقيّمة: ${gradedWirds.length} · الأوراد المعلقة: ${pendingWirds.length} · حالات الإعادة: ${repeatWirds.length}`,
  ];

  if (latestMadiPending || latestLawhPending) {
    lines.push(``);
    lines.push(`📌 *الورد المطلوب حالياً:*`);
    if (latestMadiPending) {
      lines.push(`• الماضي: ${latestMadiPending.content_title} (${latestMadiPending.target_date})`);
    }
    if (latestLawhPending && !student.is_khatem) {
      lines.push(`• اللوح: ${latestLawhPending.content_title} (${latestLawhPending.target_date})`);
    }
  }

  if (gradedWirds.length > 0) {
    lines.push(``);
    lines.push(`📝 *أحدث التقييمات:*`);
    for (const w of gradedWirds.slice(0, 6)) {
      const typeAr = w.wird_type === 'madi' ? 'الماضي' : 'اللوح';
      lines.push(`• (${w.target_date}) ${typeAr}: ${w.content_title} — التقييم: *${w.grade || '-'}*`);
    }
  } else if (memRows.length > 0) {
    lines.push(``);
    lines.push(`📝 *أحدث التسميع:*`);
    for (const m of memRows.slice(0, 5)) {
      lines.push(`• (${m.recorded_date}) ${m.surah_name} — ${m.grade}`);
    }
  } else {
    lines.push(`• لم تُسجل درجات تسميع في هذا الأسبوع، نرجو المتابعة والتشجيع في المنزل.`);
  }

  lines.push(``);
  lines.push(`نسأل الله أن يبارك في الطالب ويجعله من أهل القرآن وخاصته 🌿`);
  lines.push(`— إدارة مكتب الشيخ محمد عمارة السعدني`);

  return lines.join('\n');
}

export async function buildWeeklyStudentReport(studentId: number): Promise<{
  student: WeeklyReportStudentRow;
  message: string;
  waMeUrl: string;
  targetPhone: string;
}> {
  const student = await db.get<WeeklyReportStudentRow>(
    `SELECT u.id, u.full_name, u.student_code, u.phone, u.parent_whatsapp, u.parent_relation,
            u.parent_whatsapp_linked, u.is_khatem,
            g.name as group_name, t.full_name as teacher_name
     FROM users u
     LEFT JOIN groups g ON g.id = u.group_id
     LEFT JOIN users t ON t.id = g.teacher_id
     WHERE u.id = ? AND u.role = 'student'`,
    studentId
  );

  if (!student) {
    throw new Error('لم يتم العثور على الطالب المطلوب.');
  }

  const endDate = getCairoDateString();
  const startDate = getDateDaysAgoCairo(6);

  const balanceRow = await db.get<{ balance: number }>(
    `SELECT COALESCE(SUM(amount), 0) as balance FROM points_transactions WHERE student_id = ?`,
    studentId
  );
  const weeklyPtsRow = await db.get<{ gained: number; deducted: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) as gained,
       COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END), 0) as deducted
     FROM points_transactions
     WHERE student_id = ? AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?`,
    studentId,
    startDate,
    endDate
  );

  const attRows = await db.all<{ status: string }>(
    `SELECT status FROM attendance_records
     WHERE student_id = ? AND attendance_date >= ? AND attendance_date <= ?`,
    studentId,
    startDate,
    endDate
  );

  const memRows = await db.all<{
    surah_name: string;
    pages_count: number;
    grade: string;
    recorded_date: string;
  }>(
    `SELECT surah_name, pages_count, grade, recorded_date
     FROM memorization_records
     WHERE student_id = ? AND recorded_date >= ? AND recorded_date <= ?
     ORDER BY recorded_date DESC, id DESC`,
    studentId,
    startDate,
    endDate
  );

  const weeklyWirds = await db.all<{
    wird_type: 'madi' | 'lawh';
    content_title: string;
    status: string;
    grade: string | null;
    target_date: string;
  }>(
    `SELECT wird_type, content_title, status, grade, target_date
     FROM student_wirds
     WHERE student_id = ? AND target_date >= ? AND target_date <= ?
     ORDER BY target_date DESC, id DESC`,
    studentId,
    startDate,
    endDate
  );

  const message = formatWeeklyStudentReportMessage({
    student,
    startDate,
    endDate,
    balance: Number(balanceRow?.balance || 0),
    weeklyGained: Number(weeklyPtsRow?.gained || 0),
    weeklyDeducted: Number(weeklyPtsRow?.deducted || 0),
    attRows,
    memRows,
    weeklyWirds,
  });

  const targetPhone =
    student.parent_whatsapp && isValidWhatsAppPhone(student.parent_whatsapp)
      ? normalizeWhatsAppPhone(student.parent_whatsapp)
      : student.phone && isValidWhatsAppPhone(student.phone)
      ? normalizeWhatsAppPhone(student.phone)
      : '';

  return {
    student,
    message,
    targetPhone,
    waMeUrl: buildWaMeUrl(targetPhone, message),
  };
}

interface BuiltStudentReport {
  student: WeeklyReportStudentRow;
  studentId: number;
  studentName: string;
  studentCode: string;
  targetPhone: string;
  phoneSource: 'parent' | 'student' | 'none';
  parentRelation: string | null;
  message: string;
  waMeUrl: string;
}

export async function buildAllWeeklyStudentReportsMap(onlyStudentId?: number): Promise<{
  students: WeeklyReportStudentRow[];
  reportsByStudentId: Record<number, BuiltStudentReport>;
}> {
  const endDate = getCairoDateString();
  const startDate = getDateDaysAgoCairo(6);

  const students = onlyStudentId
    ? await db.all<WeeklyReportStudentRow>(
        `SELECT u.id, u.full_name, u.student_code, u.phone, u.parent_whatsapp, u.parent_relation,
                u.parent_whatsapp_linked, u.is_khatem,
                g.name as group_name, t.full_name as teacher_name
         FROM users u
         LEFT JOIN groups g ON g.id = u.group_id
         LEFT JOIN users t ON t.id = g.teacher_id
         WHERE u.id = ? AND u.role = 'student'`,
        onlyStudentId
      )
    : await db.all<WeeklyReportStudentRow>(
        `SELECT u.id, u.full_name, u.student_code, u.phone, u.parent_whatsapp, u.parent_relation,
                u.parent_whatsapp_linked, u.is_khatem,
                g.name as group_name, t.full_name as teacher_name
         FROM users u
         LEFT JOIN groups g ON g.id = u.group_id
         LEFT JOIN users t ON t.id = g.teacher_id
         WHERE u.role = 'student'
         ORDER BY u.id ASC`
      );

  const [balanceRows, weeklyPtsRows, attRowsAll, memRowsAll, wirdRowsAll] = await Promise.all([
    db.all<{ student_id: number; balance: number }>(
      onlyStudentId
        ? `SELECT student_id, COALESCE(SUM(amount), 0) as balance FROM points_transactions WHERE student_id = ? GROUP BY student_id`
        : `SELECT student_id, COALESCE(SUM(amount), 0) as balance FROM points_transactions GROUP BY student_id`,
      ...(onlyStudentId ? [onlyStudentId] : [])
    ),
    db.all<{ student_id: number; gained: number; deducted: number }>(
      onlyStudentId
        ? `SELECT student_id,
             COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) as gained,
             COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END), 0) as deducted
           FROM points_transactions
           WHERE student_id = ? AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?
           GROUP BY student_id`
        : `SELECT student_id,
             COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) as gained,
             COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END), 0) as deducted
           FROM points_transactions
           WHERE substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?
           GROUP BY student_id`,
      ...(onlyStudentId ? [onlyStudentId, startDate, endDate] : [startDate, endDate])
    ),
    db.all<{ student_id: number; status: string }>(
      onlyStudentId
        ? `SELECT student_id, status FROM attendance_records WHERE student_id = ? AND attendance_date >= ? AND attendance_date <= ?`
        : `SELECT student_id, status FROM attendance_records WHERE attendance_date >= ? AND attendance_date <= ?`,
      ...(onlyStudentId ? [onlyStudentId, startDate, endDate] : [startDate, endDate])
    ),
    db.all<{
      student_id: number;
      surah_name: string;
      pages_count: number;
      grade: string;
      recorded_date: string;
    }>(
      onlyStudentId
        ? `SELECT student_id, surah_name, pages_count, grade, recorded_date
           FROM memorization_records
           WHERE student_id = ? AND recorded_date >= ? AND recorded_date <= ?
           ORDER BY recorded_date DESC, id DESC`
        : `SELECT student_id, surah_name, pages_count, grade, recorded_date
           FROM memorization_records
           WHERE recorded_date >= ? AND recorded_date <= ?
           ORDER BY recorded_date DESC, id DESC`,
      ...(onlyStudentId ? [onlyStudentId, startDate, endDate] : [startDate, endDate])
    ),
    db.all<{
      student_id: number;
      wird_type: 'madi' | 'lawh';
      content_title: string;
      status: string;
      grade: string | null;
      target_date: string;
    }>(
      onlyStudentId
        ? `SELECT student_id, wird_type, content_title, status, grade, target_date
           FROM student_wirds
           WHERE student_id = ? AND target_date >= ? AND target_date <= ?
           ORDER BY target_date DESC, id DESC`
        : `SELECT student_id, wird_type, content_title, status, grade, target_date
           FROM student_wirds
           WHERE target_date >= ? AND target_date <= ?
           ORDER BY target_date DESC, id DESC`,
      ...(onlyStudentId ? [onlyStudentId, startDate, endDate] : [startDate, endDate])
    ),
  ]);

  const balanceMap = new Map<number, number>(balanceRows.map((r) => [r.student_id, Number(r.balance || 0)]));
  const weeklyPtsMap = new Map<number, { gained: number; deducted: number }>(
    weeklyPtsRows.map((r) => [
      r.student_id,
      { gained: Number(r.gained || 0), deducted: Number(r.deducted || 0) },
    ])
  );
  const attByStudent = new Map<number, Array<{ status: string }>>();
  for (const r of attRowsAll) {
    const arr = attByStudent.get(r.student_id) || [];
    arr.push({ status: r.status });
    attByStudent.set(r.student_id, arr);
  }
  const memByStudent = new Map<number, typeof memRowsAll>();
  for (const r of memRowsAll) {
    const arr = memByStudent.get(r.student_id) || [];
    arr.push(r);
    memByStudent.set(r.student_id, arr);
  }
  const wirdsByStudent = new Map<number, typeof wirdRowsAll>();
  for (const r of wirdRowsAll) {
    const arr = wirdsByStudent.get(r.student_id) || [];
    arr.push(r);
    wirdsByStudent.set(r.student_id, arr);
  }

  const reportsByStudentId: Record<number, BuiltStudentReport> = {};
  for (const st of students) {
    const pts = weeklyPtsMap.get(st.id) || { gained: 0, deducted: 0 };
    const message = formatWeeklyStudentReportMessage({
      student: st,
      startDate,
      endDate,
      balance: balanceMap.get(st.id) || 0,
      weeklyGained: pts.gained,
      weeklyDeducted: pts.deducted,
      attRows: attByStudent.get(st.id) || [],
      memRows: memByStudent.get(st.id) || [],
      weeklyWirds: wirdsByStudent.get(st.id) || [],
    });

    let targetPhone = '';
    let phoneSource: 'parent' | 'student' | 'none' = 'none';
    if (st.parent_whatsapp && isValidWhatsAppPhone(st.parent_whatsapp)) {
      targetPhone = normalizeWhatsAppPhone(st.parent_whatsapp);
      phoneSource = 'parent';
    } else if (st.phone && isValidWhatsAppPhone(st.phone)) {
      targetPhone = normalizeWhatsAppPhone(st.phone);
      phoneSource = 'student';
    }

    reportsByStudentId[st.id] = {
      student: st,
      studentId: st.id,
      studentName: st.full_name,
      studentCode: st.student_code,
      targetPhone,
      phoneSource,
      parentRelation: st.parent_relation,
      message,
      waMeUrl: buildWaMeUrl(targetPhone, message),
    };
  }

  return { students, reportsByStudentId };
}

export async function getWaMeQuickSendData() {
  const settings = await getWhatsAppSettings();
  const [dailyAbsence, built] = await Promise.all([
    buildDailyAbsenceReport(settings),
    buildAllWeeklyStudentReportsMap(),
  ]);

  const studentReports: Record<
    number,
    {
      studentId: number;
      studentName: string;
      studentCode: string;
      targetPhone: string;
      phoneSource: 'parent' | 'student' | 'none';
      parentRelation: string | null;
      message: string;
      waMeUrl: string;
    }
  > = {};

  for (const [idStr, item] of Object.entries(built.reportsByStudentId)) {
    const id = Number(idStr);
    studentReports[id] = {
      studentId: item.studentId,
      studentName: item.studentName,
      studentCode: item.studentCode,
      targetPhone: item.targetPhone,
      phoneSource: item.phoneSource,
      parentRelation: item.parentRelation,
      message: item.message,
      waMeUrl: item.waMeUrl,
    };
  }

  return {
    connectionMode: settings.connection_mode,
    dailyAbsence: {
      ...dailyAbsence,
      waMeUrl: buildWaMeUrl(null, dailyAbsence.message),
      sheikhSelfWaMeUrl: settings.sheikh_phone
        ? buildWaMeUrl(settings.sheikh_phone, dailyAbsence.message)
        : null,
    },
    studentReports,
  };
}

export async function logWaMeQuickSend(params: {
  jobType: 'daily_absence_group' | 'weekly_parent_report';
  recipient: string;
  recipientName: string;
  studentId?: number | null;
  messageBody: string;
}): Promise<void> {
  await logWhatsAppMessage({
    jobType: params.jobType,
    recipient: params.recipient || 'wa.me (اختيار المحادثة/الجروب)',
    recipientName: params.recipientName,
    studentId: params.studentId ?? null,
    messageBody: params.messageBody,
    status: 'sent',
  });
}

export async function sendImmediateDetailedReportToStudent(studentId: number): Promise<{
  sent: boolean;
  error?: string;
  recipient?: string;
}> {
  const { student, message, targetPhone } = await buildWeeklyStudentReport(studentId);
  if (!targetPhone || !isValidWhatsAppPhone(targetPhone)) {
    return { sent: false, error: 'لم يتم تسجيل رقم واتساب صالح للطالب أو ولي الأمر.' };
  }

  const recipientLabel =
    student.parent_relation === 'الطالب نفسه'
      ? student.full_name
      : `${student.parent_relation || 'ولي أمر'} ${student.full_name}`;

  const res = await sendWhatsAppMessage({
    targetJidOrPhone: targetPhone,
    isGroup: false,
    message,
    jobType: 'student_instant_report',
    recipientName: recipientLabel,
    studentId: student.id,
  });

  return {
    sent: res.ok,
    error: res.error,
    recipient: targetPhone,
  };
}

export function getCairoDayOfWeek(): number {
  const shortDay = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    weekday: 'short',
  }).format(new Date());
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return map[shortDay] ?? new Date().getDay();
}

export async function sendWeeklyReportsToParents(options?: {
  force?: boolean;
  onlyStudentId?: number;
  actorLabel?: string;
}): Promise<{
  executed: boolean;
  skippedReason?: string;
  weekKey: string;
  totalEligible: number;
  sentCount: number;
  failedCount: number;
  skippedNoParent: number;
  errors: Array<{ studentName: string; error: string }>;
}> {
  const settings = await getWhatsAppSettings();
  const cairo = getCairoHourMinute();
  const nowDay = getCairoDayOfWeek();
  const targetDay = Number(settings.weekly_reports_day ?? 5);
  const targetHour = Number(settings.weekly_reports_hour ?? 18);
  const isExactScheduledDayReady = nowDay === targetDay && cairo.hour >= targetHour;
  const isNextDayCatchup = nowDay === (targetDay + 1) % 7;
  const occurrenceDateStr =
    !options?.force && isNextDayCatchup && !isExactScheduledDayReady
      ? getDateDaysAgoCairo(1)
      : cairo.dateStr;
  const weekKey = getCairoWeekKeyForDate(occurrenceDateStr);

  if (!options?.force) {
    if (!settings.weekly_reports_enabled) {
      return {
        executed: false,
        skippedReason: 'التقارير الأسبوعية لولي الأمر معطلة.',
        weekKey,
        totalEligible: 0,
        sentCount: 0,
        failedCount: 0,
        skippedNoParent: 0,
        errors: [],
      };
    }

    if (!isExactScheduledDayReady && !isNextDayCatchup) {
      return {
        executed: false,
        skippedReason: 'لم يحن الموعد الأسبوعي المحدد لإرسال التقارير.',
        weekKey,
        totalEligible: 0,
        sentCount: 0,
        failedCount: 0,
        skippedNoParent: 0,
        errors: [],
      };
    }
    if (settings.last_weekly_report_week_key === weekKey) {
      return {
        executed: false,
        skippedReason: 'تم إرسال تقارير هذا الأسبوع بالفعل.',
        weekKey,
        totalEligible: 0,
        sentCount: 0,
        failedCount: 0,
        skippedNoParent: 0,
        errors: [],
      };
    }
  }

  const students = options?.onlyStudentId
    ? await db.all<{
        id: number;
        full_name: string;
        phone: string | null;
        parent_whatsapp: string | null;
        parent_relation: string | null;
      }>(
        `SELECT id, full_name, phone, parent_whatsapp, parent_relation
         FROM users WHERE id = ? AND role = 'student'`,
        options.onlyStudentId
      )
    : await db.all<{
        id: number;
        full_name: string;
        phone: string | null;
        parent_whatsapp: string | null;
        parent_relation: string | null;
      }>(
        `SELECT id, full_name, phone, parent_whatsapp, parent_relation
         FROM users WHERE role = 'student' AND status = 'active' ORDER BY id ASC`
      );

  const built = await buildAllWeeklyStudentReportsMap(options?.onlyStudentId);

  let sentCount = 0;
  let failedCount = 0;
  let skippedNoParent = 0;
  const errors: Array<{ studentName: string; error: string }> = [];

  const sendQueue: Array<{
    st: (typeof students)[number];
    targetPhone: string;
    recipientLabel: string;
    message: string;
  }> = [];

  for (const st of students) {
    const builtReport = built.reportsByStudentId[st.id];
    const targetPhone =
      st.parent_whatsapp && isValidWhatsAppPhone(st.parent_whatsapp)
        ? normalizeWhatsAppPhone(st.parent_whatsapp)
        : st.phone && isValidWhatsAppPhone(st.phone)
        ? normalizeWhatsAppPhone(st.phone)
        : '';

    if (!targetPhone || !builtReport) {
      skippedNoParent++;
      if (options?.onlyStudentId) {
        errors.push({
          studentName: st.full_name,
          error: 'الطالب لم يقم بربط رقم واتساب صالح لولي الأمر أو الطالب بعد.',
        });
      }
      continue;
    }

    const recipientLabel =
      st.parent_relation === 'الطالب نفسه'
        ? st.full_name
        : `${st.parent_relation || 'ولي أمر'} ${st.full_name}`;

    sendQueue.push({
      st,
      targetPhone,
      recipientLabel,
      message: builtReport.message,
    });
  }

  const BATCH_SIZE = 2;
  let fatalGatewayError: string | null = null;

  for (let i = 0; i < sendQueue.length; i += BATCH_SIZE) {
    if (fatalGatewayError) {
      for (let j = i; j < sendQueue.length; j++) {
        failedCount++;
        if (errors.length < 15) {
          errors.push({ studentName: sendQueue[j].st.full_name, error: fatalGatewayError });
        }
      }
      break;
    }

    const chunk = sendQueue.slice(i, i + BATCH_SIZE);
    const chunkResults = await Promise.all(
      chunk.map(async (item) => {
        const res = await sendWhatsAppMessage({
          targetJidOrPhone: item.targetPhone,
          isGroup: false,
          message: item.message,
          jobType: 'weekly_parent_report',
          recipientName: item.recipientLabel,
          studentId: item.st.id,
        });
        return { item, res };
      })
    );

    for (const { item, res } of chunkResults) {
      if (res.ok) {
        sentCount++;
      } else {
        failedCount++;
        const errMsg = res.error || 'فشل الإرسال';
        errors.push({ studentName: item.st.full_name, error: errMsg });
        if (
          errMsg.includes('466') ||
          errMsg.includes('QUOTE_EXCEEDED') ||
          errMsg.includes('الحد الشهري') ||
          errMsg.includes('notAuthorized') ||
          errMsg.includes('غير مربوطة') ||
          errMsg.includes('(401)') ||
          errMsg.includes('(403)') ||
          errMsg.includes('wa.me') ||
          errMsg.includes('غير متصل حالياً')
        ) {
          fatalGatewayError = errMsg;
        }
      }
    }

    if (i + BATCH_SIZE < sendQueue.length && !fatalGatewayError) {
      await new Promise((r) => setTimeout(r, 320));
    }
  }

  if (!options?.force && !options?.onlyStudentId && (sentCount > 0 || skippedNoParent === students.length)) {
    await db.run(
      'UPDATE whatsapp_settings SET last_weekly_report_week_key = ?, updated_at = ? WHERE id = 1',
      weekKey,
      new Date().toISOString()
    );
  }

  await logAudit({
    actorType: options?.force ? 'sheikh' : 'system',
    actorLabel: options?.actorLabel || 'مجدول التقارير الأسبوعية على الواتساب',
    action: 'whatsapp_weekly_reports_sent',
    targetType: 'whatsapp_weekly',
    details: `الأسبوع: ${weekKey} | تم الإرسال: ${sentCount} | فشل: ${failedCount} | بدون رقم صالح: ${skippedNoParent}`,
  });

  if (failedCount > 0) {
    await logTechnical(
      'warn',
      'whatsapp_weekly_parents',
      `تعذر إرسال ${failedCount} من تقارير أولياء الأمور`,
      errors
        .slice(0, 5)
        .map((e) => `${e.studentName}: ${e.error}`)
        .join(' | ')
    ).catch(() => undefined);
  }

  return {
    executed: sentCount > 0 || (failedCount === 0 && skippedNoParent === 0),
    skippedReason:
      sentCount === 0 && failedCount === 0 && skippedNoParent > 0
        ? 'لم يتم العثور على أرقام واتساب صالحة لأولياء الأمور أو الطلاب.'
        : undefined,
    weekKey,
    totalEligible: students.length,
    sentCount,
    failedCount,
    skippedNoParent,
    errors,
  };
}

let waSchedulerStarted = false;
let waTickRunning = false;

export async function runScheduledWhatsAppCron(): Promise<{
  connectionMode: string;
  canSend: boolean;
  cairoTime: string;
  skippedReason?: string;
  dailyAbsence: Awaited<ReturnType<typeof sendDailyAbsenceReportToGroup>> | null;
  weeklyReports: Awaited<ReturnType<typeof sendWeeklyReportsToParents>> | null;
}> {
  const cairo = getCairoHourMinute();
  const cairoTime = `${cairo.dateStr} ${String(cairo.hour).padStart(2, '0')}:${String(cairo.minute).padStart(2, '0')}`;
  const settings = await getWhatsAppSettings();

  if (waTickRunning) {
    return {
      connectionMode: settings.connection_mode,
      canSend: false,
      cairoTime,
      skippedReason: 'يوجد فحص مجدول قيد التنفيذ حالياً.',
      dailyAbsence: null,
      weeklyReports: null,
    };
  }

  waTickRunning = true;
  try {
    if (settings.connection_mode === 'wa_me') {
      return {
        connectionMode: settings.connection_mode,
        canSend: false,
        cairoTime,
        skippedReason: 'الوضع الحالي هو الإرسال السريع (wa.me) ولا يدعم الإرسال التلقائي في الخلفية.',
        dailyAbsence: null,
        weeklyReports: null,
      };
    }

    const canSend =
      settings.connection_mode === 'green_api'
        ? hasGreenApiCredentials(settings)
        : settings.connection_mode === 'webhook'
        ? Boolean(settings.webhook_url)
        : runtime.connectionState === 'connected';

    if (!canSend) {
      return {
        connectionMode: settings.connection_mode,
        canSend: false,
        cairoTime,
        skippedReason:
          settings.connection_mode === 'green_api'
            ? 'بيانات بوابة Green-API (apiUrl و idInstance و apiTokenInstance) غير مكتملة بعد.'
            : settings.connection_mode === 'webhook'
            ? 'رابط بوابة Webhook غير مضاف بعد.'
            : 'واتساب الشيخ (Baileys) غير متصل حالياً.',
        dailyAbsence: null,
        weeklyReports: null,
      };
    }

    const dailyAbsence = await sendDailyAbsenceReportToGroup({ force: false });
    const weeklyReports = await sendWeeklyReportsToParents({ force: false });

    return {
      connectionMode: settings.connection_mode,
      canSend: true,
      cairoTime,
      dailyAbsence,
      weeklyReports,
    };
  } finally {
    waTickRunning = false;
  }
}

export async function runDueWhatsAppJobs(): Promise<void> {
  await runScheduledWhatsAppCron().catch(() => undefined);
}

export function initWhatsAppAutoReconnect(): void {
  if (isServerlessRuntime()) return;
  const credsPath = path.join(getWaAuthDir(), 'creds.json');
  if (fs.existsSync(credsPath)) {
    startWhatsAppConnection().catch((err) => {
      runtime.lastError = err instanceof Error ? err.message : String(err);
    });
  }
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;

export function startWhatsAppScheduler(beforeEachTick?: () => Promise<void>): void {
  if (waSchedulerStarted || isServerlessRuntime()) return;
  waSchedulerStarted = true;
  initWhatsAppAutoReconnect();
  const runTick = async () => {
    if (beforeEachTick) {
      await beforeEachTick().catch(() => undefined);
    }
    await runDueWhatsAppJobs().catch(() => undefined);
  };
  void runTick();
  schedulerTimer = setInterval(() => {
    void runTick();
  }, 30_000);
}

export function stopWhatsAppScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  waSchedulerStarted = false;
}
