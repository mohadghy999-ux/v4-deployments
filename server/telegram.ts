import crypto from 'node:crypto';
import { db, logAudit, logTechnical } from './db.ts';
import { broadcastCommunityEvent } from './realtime.ts';
import { getCairoDateString, getCairoHourMinute, getSessionSecret, normalizeArabicDigits } from './security.ts';
import {
  buildAllWeeklyStudentReportsMap,
  buildDailyAbsenceReport,
  buildWeeklyStudentReport,
  formatCairoTime12Ar,
  getCairoDayOfWeek,
  getCairoWeekKeyForDate,
  getDateDaysAgoCairo,
  getWhatsAppSettings,
  logWhatsAppMessage,
  normalizeWhatsAppPhone,
  type WhatsAppSettingsRow,
} from './whatsapp.ts';

const TELEGRAM_API_ORIGIN = 'https://api.telegram.org';
const PLATFORM_BRAND_NAME = 'إدارة مكتب الشيخ عماره السعدني رحمه الله';

export function createStudentTelegramStartToken(studentId: number): string {
  const ts36 = Math.floor(Date.now() / 1000).toString(36);
  const body = `${studentId}_${ts36}`;
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`tg_student_link:${body}`)
    .digest('base64url')
    .slice(0, 18);
  return `st_${body}_${sig}`;
}

export function verifyStudentTelegramStartToken(token: string): number | null {
  const m = /^st_(\d+)_([0-9a-z]+)_([A-Za-z0-9_-]{12,32})$/.exec(String(token || '').trim());
  if (!m) return null;
  const studentId = Number(m[1]);
  const ts36 = m[2];
  const providedSig = m[3];
  if (!Number.isInteger(studentId) || studentId <= 0) return null;

  const issuedSec = parseInt(ts36, 36);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(issuedSec) || issuedSec > nowSec + 300) return null;
  // Valid for 30 days
  if (nowSec - issuedSec > 30 * 24 * 60 * 60) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`tg_student_link:${studentId}_${ts36}`)
    .digest('base64url')
    .slice(0, 18);

  const bufA = Buffer.from(expectedSig, 'utf8');
  const bufB = Buffer.from(providedSig, 'utf8');
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return null;
  }
  return studentId;
}

export function getEffectiveTelegramBotToken(settings?: Partial<WhatsAppSettingsRow> | null): string {
  const dbToken = typeof settings?.telegram_bot_token === 'string' ? settings.telegram_bot_token.trim() : '';
  if (dbToken) return dbToken;
  const envToken = typeof process.env.TELEGRAM_BOT_TOKEN === 'string' ? process.env.TELEGRAM_BOT_TOKEN.trim() : '';
  return envToken;
}

export function validateTelegramBotTokenFormat(token: string): boolean {
  return /^\d{5,15}:[A-Za-z0-9_-]{20,120}$/.test(token.trim());
}

export function formatWhatsAppTextToTelegramHtml(raw: string): string {
  const escaped = raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped.replace(/\*([^\n*]+?)\*/g, (_m, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed) return inner;
    return `<b>${inner}</b>`;
  });
}

function splitTelegramText(text: string, maxLen = 3900): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n', maxLen);
    if (splitIdx < maxLen * 0.4) {
      splitIdx = maxLen;
    }
    chunks.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

async function callTelegramApi<T = unknown>(
  botToken: string,
  method: string,
  payload?: Record<string, unknown>,
  timeoutMs = 10_000
): Promise<T> {
  const cleanToken = botToken.trim();
  if (!validateTelegramBotTokenFormat(cleanToken)) {
    throw new Error('صيغة توكن بوت تليجرام (TELEGRAM_BOT_TOKEN) غير صالحة.');
  }
  if (!/^[a-zA-Z0-9_]+$/.test(method)) {
    throw new Error('اسم عملية Telegram غير صالح.');
  }
  const url = `${TELEGRAM_API_ORIGIN}/bot${cleanToken}/${method}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = (await resp.json().catch(() => null)) as {
    ok?: boolean;
    result?: T;
    description?: string;
    error_code?: number;
  } | null;
  if (!resp.ok || !data?.ok) {
    throw new Error(data?.description || `Telegram API error (${resp.status})`);
  }
  return data.result as T;
}

export async function sendTelegramMessage(params: {
  botToken: string;
  chatId: string | number;
  text: string;
  replyMarkup?: Record<string, unknown>;
  isPreformattedHtml?: boolean;
}): Promise<{ ok: boolean; error?: string; messageId?: number }> {
  const cleanChatId = String(params.chatId || '').trim();
  if (!cleanChatId) {
    return { ok: false, error: 'معرّف محادثة تليجرام (chat_id) غير موجود.' };
  }

  const rawChunks = splitTelegramText(params.text, 3600);
  let lastMessageId: number | undefined;

  for (let idx = 0; idx < rawChunks.length; idx++) {
    const chunk = rawChunks[idx];
    const isLast = idx === rawChunks.length - 1;
    const htmlChunk = params.isPreformattedHtml ? chunk : formatWhatsAppTextToTelegramHtml(chunk);
    try {
      const result = await callTelegramApi<{ message_id?: number }>(params.botToken, 'sendMessage', {
        chat_id: cleanChatId,
        text: htmlChunk,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(isLast && params.replyMarkup ? { reply_markup: params.replyMarkup } : {}),
      });
      lastMessageId = result?.message_id;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/can't parse entities/i.test(msg)) {
        try {
          const fallbackRes = await callTelegramApi<{ message_id?: number }>(params.botToken, 'sendMessage', {
            chat_id: cleanChatId,
            text: chunk.replace(/<[^>]+>/g, ''),
            disable_web_page_preview: true,
            ...(isLast && params.replyMarkup ? { reply_markup: params.replyMarkup } : {}),
          });
          lastMessageId = fallbackRes?.message_id;
          continue;
        } catch (fallbackErr) {
          return {
            ok: false,
            error: fallbackErr instanceof Error ? fallbackErr.message : 'فشل الإرسال عبر تليجرام.',
          };
        }
      }
      return { ok: false, error: msg };
    }
  }

  return { ok: true, messageId: lastMessageId };
}

export async function configureTelegramBotAndWebhook(options: {
  botTokenInput?: string;
  sheikhChatIdInput?: string;
  enabled?: boolean;
  originUrl?: string | null;
  actorLabel?: string;
}): Promise<{
  ok: boolean;
  botUsername: string;
  botLink: string;
  webhookUrl: string | null;
  webhookSet: boolean;
  webhookWarning?: string;
}> {
  const settings = await getWhatsAppSettings();
  const nextToken =
    typeof options.botTokenInput === 'string' && options.botTokenInput.trim()
      ? options.botTokenInput.trim()
      : getEffectiveTelegramBotToken(settings);

  if (!nextToken) {
    throw new Error('يرجى إدخال رمز التوكن الخاص بالبوت (TELEGRAM_BOT_TOKEN) أولاً.');
  }
  if (!validateTelegramBotTokenFormat(nextToken)) {
    throw new Error('صيغة TELEGRAM_BOT_TOKEN غير صحيحة — يجب أن تكون مثل 123456789:ABCdef...');
  }

  const me = await callTelegramApi<{ id: number; username?: string; first_name?: string }>(nextToken, 'getMe');
  const botUsername = String(me?.username || '').trim();
  if (!botUsername) {
    throw new Error('تعذر جلب اسم مستخدم البوت من تليجرام.');
  }

  const webhookSecret =
    settings.telegram_webhook_secret && settings.telegram_webhook_secret.trim().length >= 16
      ? settings.telegram_webhook_secret.trim()
      : crypto.randomBytes(24).toString('hex');

  const nextEnabled = options.enabled === undefined ? 1 : options.enabled ? 1 : 0;
  const nextSheikhChatId =
    typeof options.sheikhChatIdInput === 'string'
      ? options.sheikhChatIdInput.trim() || null
      : settings.telegram_sheikh_chat_id || null;

  let webhookUrl: string | null = null;
  let webhookSet = false;
  let webhookWarning: string | undefined;

  const trimmedOrigin = (options.originUrl || '').trim().replace(/\/+$/, '');
  if (trimmedOrigin.startsWith('https://')) {
    webhookUrl = `${trimmedOrigin}/api/telegram/webhook`;
    await callTelegramApi(nextToken, 'setWebhook', {
      url: webhookUrl,
      secret_token: webhookSecret,
      allowed_updates: ['message'],
    });
    webhookSet = true;
  } else {
    webhookWarning =
      'تم حفظ التوكن والتحقق من البوت بنجاح، لكن تفعيل Webhook التلقائي يتطلب رابط HTTPS عام (مثل النشر على Vercel أو دومين بشهادة SSL).';
  }

  await callTelegramApi(nextToken, 'setMyCommands', {
    commands: [
      { command: 'start', description: 'ربط رقم الهاتف وتفعيل استلام التقارير' },
      { command: 'report', description: 'عرض أحدث تقرير أسبوعي للطالب' },
    ],
  }).catch(() => undefined);

  const now = new Date().toISOString();
  await db.run(
    `UPDATE whatsapp_settings SET
       telegram_bot_token = ?,
       telegram_bot_username = ?,
       telegram_webhook_secret = ?,
       telegram_enabled = ?,
       telegram_sheikh_chat_id = ?,
       updated_at = ?
     WHERE id = 1`,
    nextToken,
    botUsername,
    webhookSecret,
    nextEnabled,
    nextSheikhChatId,
    now
  );

  await logAudit({
    actorType: 'sheikh',
    actorLabel: options.actorLabel || 'فضيلة الشيخ المالك',
    action: 'telegram_bot_configured',
    targetType: 'telegram_bot',
    targetId: botUsername,
    details: `البوت: @${botUsername} | Webhook: ${webhookSet ? webhookUrl : 'في انتظار رابط HTTPS'}`,
  });

  broadcastCommunityEvent('platform:data_changed', { reason: 'telegram_bot_configured' });

  return {
    ok: true,
    botUsername,
    botLink: `https://t.me/${botUsername}`,
    webhookUrl,
    webhookSet,
    webhookWarning,
  };
}

export async function verifyTelegramWebhookSecret(headerSecret?: string): Promise<boolean> {
  const settings = await getWhatsAppSettings();
  const expected = (settings.telegram_webhook_secret || '').trim();
  if (!expected) return true;
  const provided = String(headerSecret || '').trim();
  if (!provided) return false;
  const bufA = Buffer.from(expected, 'utf8');
  const bufB = Buffer.from(provided, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function buildPhoneMatchKeys(raw: string | null | undefined): Set<string> {
  const keys = new Set<string>();
  if (!raw) return keys;
  const ascii = normalizeArabicDigits(String(raw)).trim();
  const digits = ascii.replace(/\D/g, '');
  if (digits.length < 7) return keys;

  keys.add(digits);
  const normalized = normalizeWhatsAppPhone(digits);
  if (normalized) {
    keys.add(normalized);
    if (normalized.startsWith('20') && normalized.length === 12) {
      keys.add('0' + normalized.slice(2));
    }
  }
  if (digits.startsWith('00') && digits.length > 8) {
    keys.add(digits.slice(2));
  }
  if (digits.length >= 10) {
    keys.add('s10:' + digits.slice(-10));
  }
  return keys;
}

function phonesMatch(rawA: string | null | undefined, rawB: string | null | undefined): boolean {
  const keysA = buildPhoneMatchKeys(rawA);
  if (keysA.size === 0) return false;
  const keysB = buildPhoneMatchKeys(rawB);
  for (const k of keysA) {
    if (keysB.has(k)) return true;
  }
  return false;
}

const SHARE_PHONE_KEYBOARD = {
  keyboard: [[{ text: '📱 مشاركة رقم الهاتف لتفعيل التقارير', request_contact: true }]],
  resize_keyboard: true,
  one_time_keyboard: true,
};

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

interface TelegramWebhookMessage {
  message_id?: number;
  from?: {
    id?: number;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  chat?: {
    id?: number | string;
    type?: string;
    title?: string;
  };
  text?: string;
  contact?: {
    phone_number?: string;
    user_id?: number;
    first_name?: string;
  };
}

export async function handleTelegramWebhookUpdate(update: unknown): Promise<{
  handled: boolean;
  action?: string;
}> {
  const payload = update as { message?: TelegramWebhookMessage } | null;
  const msg = payload?.message;
  if (!msg?.chat?.id) {
    return { handled: false };
  }

  const settings = await getWhatsAppSettings();
  const botToken = getEffectiveTelegramBotToken(settings);
  if (!botToken) {
    return { handled: false };
  }

  const chatId = String(msg.chat.id);
  const chatType = String(msg.chat.type || 'private');
  const text = String(msg.text || '').trim();
  const tgUsername = msg.from?.username
    ? `@${msg.from.username}`
    : [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ').trim() || null;

  if (chatType === 'group' || chatType === 'supergroup') {
    if (/^\/(start|chatid|id)\b/i.test(text)) {
      await sendTelegramMessage({
        botToken,
        chatId,
        isPreformattedHtml: true,
        text:
          `🕌 <b>${PLATFORM_BRAND_NAME}</b>\n\n` +
          `معرّف هذه المجموعة على تليجرام هو:\n<code>${escapeHtml(chatId)}</code>\n\n` +
          `يمكن لفضيلة الشيخ لصق هذا المعرّف في خانة «معرّف محادثة/جروب الشيخ على تليجرام» داخل صفحة <b>ربط الواتساب والتقارير</b> لاستلام ملخص الغياب اليومي تلقائياً.`,
      });
      return { handled: true, action: 'group_chatid_sent' };
    }
    return { handled: false };
  }

  if (/^\/start\b/i.test(text) || /^\/help\b/i.test(text)) {
    const startArgMatch = /^\/start\s+(\S+)/i.exec(text);
    const startParam = startArgMatch?.[1]?.trim() || '';
    if (startParam.startsWith('st_')) {
      const tokenStudentId = verifyStudentTelegramStartToken(startParam);
      if (tokenStudentId) {
        const targetStudent = await db.get<{
          id: number;
          full_name: string;
          student_code: string | null;
          group_name: string | null;
        }>(
          `SELECT u.id, u.full_name, u.student_code, g.name as group_name
           FROM users u
           LEFT JOIN groups g ON g.id = u.group_id
           WHERE u.id = ? AND u.role = 'student' AND u.status = 'active'`,
          tokenStudentId
        );
        if (targetStudent) {
          const linkedAt = new Date().toISOString();
          await db.run(
            `UPDATE users
             SET telegram_chat_id = ?, telegram_username = ?, telegram_linked_at = ?, updated_at = ?
             WHERE id = ?`,
            chatId,
            tgUsername,
            linkedAt,
            linkedAt,
            targetStudent.id
          );
          await logAudit({
            actorType: 'student',
            actorId: targetStudent.id,
            actorLabel: targetStudent.full_name,
            action: 'telegram_student_deep_linked',
            targetType: 'telegram_chat',
            targetId: chatId,
            details: `تم ربط الطالب ${targetStudent.full_name} مباشرة من زر المنصة`,
          });
          broadcastCommunityEvent('platform:data_changed', {
            reason: 'telegram_student_linked',
            studentId: targetStudent.id,
          });
          await sendTelegramMessage({
            botToken,
            chatId,
            isPreformattedHtml: true,
            text:
              `✅ <b>تم ربط حسابك في ${PLATFORM_BRAND_NAME} بنجاح!</b>\n\n` +
              `👤 الطالب: <b>${escapeHtml(targetStudent.full_name)}</b>${
                targetStudent.student_code ? ` (${escapeHtml(targetStudent.student_code)})` : ''
              }${targetStudent.group_name ? `\n📚 الحلقة: ${escapeHtml(targetStudent.group_name)}` : ''}\n\n` +
              `🔔 ستصلك تقارير الغياب اليومية والتقارير الأسبوعية المفصلة تلقائياً هنا.\n` +
              `📊 يمكنك في أي وقت إرسال /report لعرض أحدث تقرير الآن.`,
            replyMarkup: { remove_keyboard: true },
          });
          return { handled: true, action: 'student_deep_linked' };
        }
      }
    }

    const existingLinked = await db.all<{ full_name: string; student_code: string | null }>(
      `SELECT full_name, student_code FROM users WHERE role = 'student' AND status = 'active' AND telegram_chat_id = ?`,
      chatId
    );
    const linkedSuffix =
      existingLinked.length > 0
        ? `\n\n✅ <b>الأبناء المربوطون حالياً بهذا الحساب:</b>\n${existingLinked
            .map((s) => `• ${escapeHtml(s.full_name)}${s.student_code ? ` (${escapeHtml(s.student_code)})` : ''}`)
            .join('\n')}\n\nيمكنكم إرسال /report لعرض أحدث تقرير الآن، أو مشاركة رقم هاتف آخر لإضافة طالب جديد.`
        : '';

    await sendTelegramMessage({
      botToken,
      chatId,
      isPreformattedHtml: true,
      text:
        `السلام عليكم ورحمة الله وبركاته 🌿\n` +
        `أهلاً بكم في بوت متابعة <b>${PLATFORM_BRAND_NAME}</b>.\n\n` +
        `لتفعيل استلام تقارير الغياب اليومية والتقارير الأسبوعية المفصلة لنجلكم تلقائياً، يُرجى الضغط على زر:\n` +
        `<b>«📱 مشاركة رقم الهاتف لتفعيل التقارير»</b> بالأسفل، أو كتابة رقم الهاتف المسجل في المنصة (مثال: <code>01012345678</code>).` +
        linkedSuffix,
      replyMarkup: SHARE_PHONE_KEYBOARD,
    });
    return { handled: true, action: 'start_welcome' };
  }

  if (/^\/report\b/i.test(text)) {
    const linkedStudents = await db.all<{ id: number; full_name: string }>(
      `SELECT id, full_name FROM users WHERE role = 'student' AND status = 'active' AND telegram_chat_id = ? ORDER BY id ASC`,
      chatId
    );
    if (linkedStudents.length === 0) {
      await sendTelegramMessage({
        botToken,
        chatId,
        isPreformattedHtml: true,
        text:
          `لم يتم ربط حسابكم بأي طالب بعد.\n` +
          `اضغط على زر <b>«📱 مشاركة رقم الهاتف لتفعيل التقارير»</b> بالأسفل أو اكتب رقم الهاتف المسجل في المنصة أولاً.`,
        replyMarkup: SHARE_PHONE_KEYBOARD,
      });
      return { handled: true, action: 'report_not_linked' };
    }

    for (const st of linkedStudents) {
      const built = await buildWeeklyStudentReport(st.id);
      await sendTelegramMessage({
        botToken,
        chatId,
        text: built.message,
      });
    }
    return { handled: true, action: 'report_sent' };
  }

  let candidatePhone = '';
  if (msg.contact?.phone_number) {
    if (msg.contact.user_id && msg.from?.id && Number(msg.contact.user_id) !== Number(msg.from.id)) {
      await sendTelegramMessage({
        botToken,
        chatId,
        isPreformattedHtml: true,
        text:
          `يُرجى مشاركة رقم هاتفك الشخصي عبر الضغط على زر <b>«📱 مشاركة رقم الهاتف لتفعيل التقارير»</b> أو كتابة رقم هاتفك يدوياً.`,
        replyMarkup: SHARE_PHONE_KEYBOARD,
      });
      return { handled: true, action: 'contact_mismatch_rejected' };
    }
    candidatePhone = String(msg.contact.phone_number);
  } else if (text && !text.startsWith('/')) {
    const digitsOnly = normalizeArabicDigits(text).replace(/[^\d]/g, '');
    if (digitsOnly.length >= 7 && digitsOnly.length <= 16) {
      candidatePhone = digitsOnly;
    }
  }

  if (!candidatePhone) {
    await sendTelegramMessage({
      botToken,
      chatId,
      isPreformattedHtml: true,
      text:
        `لتفعيل استلام تقارير الأبناء، يُرجى الضغط على زر <b>«📱 مشاركة رقم الهاتف لتفعيل التقارير»</b> بالأسفل أو إرسال رقم الهاتف المسجل في المنصة بالأرقام (مثال: <code>01012345678</code>).`,
      replyMarkup: SHARE_PHONE_KEYBOARD,
    });
    return { handled: true, action: 'prompted_for_phone' };
  }

  const allCandidates = await db.all<{
    id: number;
    role: string;
    full_name: string;
    student_code: string | null;
    phone: string | null;
    parent_whatsapp: string | null;
    parent_relation: string | null;
    group_name: string | null;
  }>(
    `SELECT u.id, u.role, u.full_name, u.student_code, u.phone, u.parent_whatsapp, u.parent_relation,
            g.name as group_name
     FROM users u
     LEFT JOIN groups g ON g.id = u.group_id
     WHERE u.status = 'active' AND u.role IN ('student', 'sheikh')
     ORDER BY u.id ASC`
  );

  const matchedSheikh = allCandidates.find((u) => u.role === 'sheikh' && phonesMatch(candidatePhone, u.phone));
  const matchedStudents = allCandidates.filter(
    (u) =>
      u.role === 'student' &&
      (phonesMatch(candidatePhone, u.parent_whatsapp) || phonesMatch(candidatePhone, u.phone))
  );

  const now = new Date().toISOString();

  if (matchedSheikh) {
    await db.run(
      `UPDATE whatsapp_settings SET telegram_sheikh_chat_id = ?, updated_at = ? WHERE id = 1`,
      chatId,
      now
    );
  }

  if (matchedStudents.length > 0) {
    for (const st of matchedStudents) {
      await db.run(
        `UPDATE users
         SET telegram_chat_id = ?, telegram_username = ?, telegram_linked_at = ?, updated_at = ?
         WHERE id = ?`,
        chatId,
        tgUsername,
        now,
        now,
        st.id
      );
    }

    await logAudit({
      actorType: 'system',
      actorLabel: 'بوت تليجرام التلقائي',
      action: 'telegram_parent_linked',
      targetType: 'telegram_chat',
      targetId: chatId,
      details: `تم ربط ${matchedStudents.length} طالب (${matchedStudents.map((s) => s.full_name).join('، ')}) بالرقم ${candidatePhone}`,
    });

    broadcastCommunityEvent('platform:data_changed', {
      reason: 'telegram_parent_linked',
      count: matchedStudents.length,
    });

    const studentLines = matchedStudents
      .map(
        (s) =>
          `• <b>${escapeHtml(s.full_name)}</b>${s.student_code ? ` (${escapeHtml(s.student_code)})` : ''}${
            s.group_name ? ` — ${escapeHtml(s.group_name)}` : ''
          }`
      )
      .join('\n');

    await sendTelegramMessage({
      botToken,
      chatId,
      isPreformattedHtml: true,
      text:
        `✅ <b>تم الربط وتفعيل التقارير بنجاح!</b>\n\n` +
        `تم ربط حسابكم بملف ${matchedStudents.length > 1 ? 'الأبناء' : 'الطالب'}:\n` +
        `${studentLines}\n\n` +
        `🔔 ستصلكم تقارير الغياب اليومية والتقارير الأسبوعية المفصلة تلقائياً هنا في المواعيد المحددة.\n` +
        `📊 يمكنكم في أي وقت إرسال /report لعرض أحدث تقرير أسبوعي فوراً.`,
      replyMarkup: { remove_keyboard: true },
    });
    return { handled: true, action: 'students_linked' };
  }

  if (matchedSheikh) {
    await logAudit({
      actorType: 'sheikh',
      actorLabel: matchedSheikh.full_name,
      action: 'telegram_sheikh_linked',
      targetType: 'telegram_chat',
      targetId: chatId,
    });
    broadcastCommunityEvent('platform:data_changed', { reason: 'telegram_sheikh_linked' });
    await sendTelegramMessage({
      botToken,
      chatId,
      isPreformattedHtml: true,
      text:
        `✅ مرحباً فضيلة <b>${escapeHtml(matchedSheikh.full_name)}</b>!\n` +
        `تم ربط حساب تليجرام الخاص بكم (<code>${escapeHtml(chatId)}</code>) لاستلام تقارير الغياب اليومية تلقائياً.`,
      replyMarkup: { remove_keyboard: true },
    });
    return { handled: true, action: 'sheikh_linked' };
  }

  await sendTelegramMessage({
    botToken,
    chatId,
    isPreformattedHtml: true,
    text:
      `⚠️ عذراً، لم نجد طالباً مسجلاً في المنصة برقم الهاتف (<code>${escapeHtml(candidatePhone)}</code>).\n\n` +
      `• تأكد من تسجيل الرقم نفسه في خانة <b>واتساب/هاتف ولي الأمر</b> أو رقم الطالب داخل المنصة.\n` +
      `• أو أعد كتابة الرقم المسجل صحيحاً الآن.`,
    replyMarkup: SHARE_PHONE_KEYBOARD,
  });
  return { handled: true, action: 'phone_not_found' };
}

export async function sendTelegramDailyAbsenceReports(options?: {
  force?: boolean;
  actorLabel?: string;
}): Promise<{
  executed: boolean;
  skippedReason?: string;
  date: string;
  sheikhSent: boolean;
  parentAlertsSent: number;
  failedCount: number;
  error?: string;
}> {
  const settings = await getWhatsAppSettings();
  const botToken = getEffectiveTelegramBotToken(settings);
  const cairo = getCairoHourMinute();
  const todayCairo = cairo.dateStr;

  if (!botToken) {
    return {
      executed: false,
      skippedReason: 'لم يتم إدخال توكن بوت تليجرام (TELEGRAM_BOT_TOKEN) بعد.',
      date: todayCairo,
      sheikhSent: false,
      parentAlertsSent: 0,
      failedCount: 0,
    };
  }

  if (!options?.force) {
    if (!settings.telegram_enabled) {
      return {
        executed: false,
        skippedReason: 'الإرسال عبر بوت تليجرام غير مفعّل.',
        date: todayCairo,
        sheikhSent: false,
        parentAlertsSent: 0,
        failedCount: 0,
      };
    }
    if (!settings.daily_absence_enabled) {
      return {
        executed: false,
        skippedReason: 'إرسال تقرير الغياب اليومي معطل.',
        date: todayCairo,
        sheikhSent: false,
        parentAlertsSent: 0,
        failedCount: 0,
      };
    }
    const targetHour = Number(settings.daily_absence_hour ?? 8);
    const targetMinute = Number(settings.daily_absence_minute ?? 30);
    if (cairo.hour < targetHour || (cairo.hour === targetHour && cairo.minute < targetMinute)) {
      return {
        executed: false,
        skippedReason: `لم يحن موعد الإرسال (${formatCairoTime12Ar(targetHour, targetMinute)} بتوقيت القاهرة)`,
        date: todayCairo,
        sheikhSent: false,
        parentAlertsSent: 0,
        failedCount: 0,
      };
    }
    if (settings.telegram_last_daily_absence_date === todayCairo) {
      return {
        executed: false,
        skippedReason: 'تم إرسال تقارير الغياب عبر تليجرام لهذا اليوم مسبقاً.',
        date: todayCairo,
        sheikhSent: false,
        parentAlertsSent: 0,
        failedCount: 0,
      };
    }
  }

  const report = await buildDailyAbsenceReport(settings);
  if (report.holidayTitle && !options?.force) {
    await db.run(
      'UPDATE whatsapp_settings SET telegram_last_daily_absence_date = ?, updated_at = ? WHERE id = 1',
      todayCairo,
      new Date().toISOString()
    );
    return {
      executed: false,
      skippedReason: `اليوم عطلة رسمية: ${report.holidayTitle}`,
      date: todayCairo,
      sheikhSent: false,
      parentAlertsSent: 0,
      failedCount: 0,
    };
  }

  let sheikhSent = false;
  let parentAlertsSent = 0;
  let failedCount = 0;
  let firstError: string | undefined;

  if (settings.telegram_sheikh_chat_id && settings.telegram_sheikh_chat_id.trim()) {
    const sheikhChatId = settings.telegram_sheikh_chat_id.trim();
    const res = await sendTelegramMessage({
      botToken,
      chatId: sheikhChatId,
      text: report.message,
    });
    await logWhatsAppMessage({
      jobType: 'telegram_daily_absence_group',
      recipient: `tg:${sheikhChatId}`,
      recipientName: 'تليجرام فضيلة الشيخ (الغياب اليومي)',
      messageBody: report.message,
      status: res.ok ? 'sent' : 'failed',
      errorMessage: res.error,
    });
    if (res.ok) {
      sheikhSent = true;
    } else {
      failedCount++;
      firstError = firstError || res.error;
    }
  }

  if (report.absentStudents.length > 0) {
    const absentIds = report.absentStudents.map((s) => s.id);
    const placeholders = absentIds.map(() => '?').join(',');
    const linkedAbsent = await db.all<{
      id: number;
      full_name: string;
      student_code: string;
      parent_relation: string | null;
      telegram_chat_id: string | null;
      group_name: string | null;
    }>(
      `SELECT u.id, u.full_name, u.student_code, u.parent_relation, u.telegram_chat_id, g.name as group_name
       FROM users u
       LEFT JOIN groups g ON g.id = u.group_id
       WHERE u.id IN (${placeholders}) AND u.telegram_chat_id IS NOT NULL AND u.telegram_chat_id != ''`,
      ...absentIds
    );

    const statusById = new Map(report.absentStudents.map((s) => [s.id, s.status]));
    const BATCH_SIZE = 5;
    for (let i = 0; i < linkedAbsent.length; i += BATCH_SIZE) {
      const chunk = linkedAbsent.slice(i, i + BATCH_SIZE);
      await Promise.all(
        chunk.map(async (st) => {
          const chatId = st.telegram_chat_id!.trim();
          const stStatus = statusById.get(st.id) === 'absent' ? 'غائب اليوم' : 'لم يُسجل حضوره حتى الآن';
          const alertMsg = [
            `🕌 *${PLATFORM_BRAND_NAME}*`,
            `⚠️ *تنبيه المتابعة اليومي للغياب (${todayCairo})*`,
            ``,
            `السلام عليكم ورحمة الله وبركاته،`,
            `نحيطكم علماً بأن الطالب: *${st.full_name}* (${st.student_code})`,
            `📚 الحلقة: ${st.group_name || 'غير محددة'}`,
            `📌 الحالة: *${stStatus}* (فحص الساعة ${report.scheduledTime12} بتوقيت القاهرة).`,
            ``,
            `نرجو المتابعة والاطمئنان على الطالب، بارك الله فيكم 🌿`,
          ].join('\n');

          const res = await sendTelegramMessage({
            botToken,
            chatId,
            text: alertMsg,
          });
          await logWhatsAppMessage({
            jobType: 'telegram_daily_absence_parent',
            recipient: `tg:${chatId}`,
            recipientName: `تليجرام: ${st.parent_relation || 'ولي أمر'} ${st.full_name}`,
            studentId: st.id,
            messageBody: alertMsg,
            status: res.ok ? 'sent' : 'failed',
            errorMessage: res.error,
          });
          if (res.ok) {
            parentAlertsSent++;
          } else {
            failedCount++;
            firstError = firstError || res.error;
          }
        })
      );
      if (i + BATCH_SIZE < linkedAbsent.length) {
        await new Promise((r) => setTimeout(r, 120));
      }
    }
  }

  const executed = sheikhSent || parentAlertsSent > 0 || (failedCount === 0 && !settings.telegram_sheikh_chat_id);

  if (!options?.force && (sheikhSent || parentAlertsSent > 0 || failedCount === 0)) {
    await db.run(
      'UPDATE whatsapp_settings SET telegram_last_daily_absence_date = ?, updated_at = ? WHERE id = 1',
      todayCairo,
      new Date().toISOString()
    );
  }

  if (sheikhSent || parentAlertsSent > 0) {
    await logAudit({
      actorType: options?.force ? 'sheikh' : 'system',
      actorLabel: options?.actorLabel || 'مجدول تليجرام اليومي',
      action: 'telegram_daily_absence_sent',
      targetType: 'telegram_daily',
      details: `التاريخ: ${todayCairo} | الشيخ: ${sheikhSent ? 'تم' : 'غير مربوط'} | تنبيهات أولياء الأمور: ${parentAlertsSent}`,
    });
  } else if (failedCount > 0) {
    await logTechnical('warn', 'telegram_daily_absence', 'فشل إرسال بعض تنبيهات الغياب عبر تليجرام', firstError);
  }

  return {
    executed,
    skippedReason:
      !sheikhSent && parentAlertsSent === 0 && failedCount === 0
        ? 'لا توجد محادثات تليجرام مربوطة أو حالات غياب للإرسال حالياً.'
        : undefined,
    date: todayCairo,
    sheikhSent,
    parentAlertsSent,
    failedCount,
    error: firstError,
  };
}

export async function sendTelegramWeeklyReportsToParents(options?: {
  force?: boolean;
  onlyStudentId?: number;
  actorLabel?: string;
}): Promise<{
  executed: boolean;
  skippedReason?: string;
  weekKey: string;
  totalLinked: number;
  sentCount: number;
  failedCount: number;
  errors: Array<{ studentName: string; error: string }>;
}> {
  const settings = await getWhatsAppSettings();
  const botToken = getEffectiveTelegramBotToken(settings);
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

  if (!botToken) {
    return {
      executed: false,
      skippedReason: 'لم يتم إدخال توكن بوت تليجرام (TELEGRAM_BOT_TOKEN) بعد.',
      weekKey,
      totalLinked: 0,
      sentCount: 0,
      failedCount: 0,
      errors: [{ studentName: 'البوت', error: 'لم يتم إدخال TELEGRAM_BOT_TOKEN بعد.' }],
    };
  }

  if (!options?.force) {
    if (!settings.telegram_enabled) {
      return {
        executed: false,
        skippedReason: 'الإرسال عبر بوت تليجرام غير مفعّل.',
        weekKey,
        totalLinked: 0,
        sentCount: 0,
        failedCount: 0,
        errors: [],
      };
    }
    if (!settings.weekly_reports_enabled) {
      return {
        executed: false,
        skippedReason: 'التقارير الأسبوعية لولي الأمر معطلة.',
        weekKey,
        totalLinked: 0,
        sentCount: 0,
        failedCount: 0,
        errors: [],
      };
    }
    if (!isExactScheduledDayReady && !isNextDayCatchup) {
      return {
        executed: false,
        skippedReason: 'لم يحن الموعد الأسبوعي المحدد لإرسال التقارير.',
        weekKey,
        totalLinked: 0,
        sentCount: 0,
        failedCount: 0,
        errors: [],
      };
    }
    if (settings.telegram_last_weekly_report_week_key === weekKey) {
      return {
        executed: false,
        skippedReason: 'تم إرسال تقارير تليجرام لهذا الأسبوع بالفعل.',
        weekKey,
        totalLinked: 0,
        sentCount: 0,
        failedCount: 0,
        errors: [],
      };
    }
  }

  const students = options?.onlyStudentId
    ? await db.all<{
        id: number;
        full_name: string;
        parent_relation: string | null;
        telegram_chat_id: string | null;
      }>(
        `SELECT id, full_name, parent_relation, telegram_chat_id
         FROM users WHERE id = ? AND role = 'student'`,
        options.onlyStudentId
      )
    : await db.all<{
        id: number;
        full_name: string;
        parent_relation: string | null;
        telegram_chat_id: string | null;
      }>(
        `SELECT id, full_name, parent_relation, telegram_chat_id
         FROM users
         WHERE role = 'student' AND status = 'active' AND telegram_chat_id IS NOT NULL AND telegram_chat_id != ''
         ORDER BY id ASC`
      );

  if (options?.onlyStudentId && students.length > 0 && !students[0].telegram_chat_id) {
    return {
      executed: false,
      skippedReason: 'ولي أمر الطالب لم يربط حسابه ببوت تليجرام بعد.',
      weekKey,
      totalLinked: 0,
      sentCount: 0,
      failedCount: 0,
      errors: [
        {
          studentName: students[0].full_name,
          error: 'ولي أمر الطالب لم يربط حسابه ببوت تليجرام بعد — أرسل له رابط البوت ليضغط /start ويشارك رقمه.',
        },
      ],
    };
  }

  const built = await buildAllWeeklyStudentReportsMap(options?.onlyStudentId);

  let sentCount = 0;
  let failedCount = 0;
  const errors: Array<{ studentName: string; error: string }> = [];

  const linkedStudents = students.filter((st) => Boolean(st.telegram_chat_id && built.reportsByStudentId[st.id]));
  const BATCH_SIZE = 5;

  for (let i = 0; i < linkedStudents.length; i += BATCH_SIZE) {
    const chunk = linkedStudents.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      chunk.map(async (st) => {
        const chatId = st.telegram_chat_id!.trim();
        const message = built.reportsByStudentId[st.id].message;
        const recipientLabel =
          st.parent_relation === 'الطالب نفسه'
            ? `تليجرام: ${st.full_name}`
            : `تليجرام: ${st.parent_relation || 'ولي أمر'} ${st.full_name}`;
        const res = await sendTelegramMessage({
          botToken,
          chatId,
          text: message,
        });
        await logWhatsAppMessage({
          jobType: options?.onlyStudentId ? 'telegram_student_instant_report' : 'telegram_weekly_parent_report',
          recipient: `tg:${chatId}`,
          recipientName: recipientLabel,
          studentId: st.id,
          messageBody: message,
          status: res.ok ? 'sent' : 'failed',
          errorMessage: res.error,
        });
        return { st, res };
      })
    );

    for (const { st, res } of results) {
      if (res.ok) {
        sentCount++;
      } else {
        failedCount++;
        errors.push({ studentName: st.full_name, error: res.error || 'فشل الإرسال على تليجرام' });
      }
    }

    if (i + BATCH_SIZE < linkedStudents.length) {
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  if (!options?.force && !options?.onlyStudentId && (sentCount > 0 || linkedStudents.length === 0)) {
    await db.run(
      'UPDATE whatsapp_settings SET telegram_last_weekly_report_week_key = ?, updated_at = ? WHERE id = 1',
      weekKey,
      new Date().toISOString()
    );
  }

  await logAudit({
    actorType: options?.force ? 'sheikh' : 'system',
    actorLabel: options?.actorLabel || 'مجدول التقارير الأسبوعية على تليجرام',
    action: 'telegram_weekly_reports_sent',
    targetType: 'telegram_weekly',
    details: `الأسبوع: ${weekKey} | تم الإرسال: ${sentCount} | فشل: ${failedCount}`,
  });

  if (failedCount > 0) {
    await logTechnical(
      'warn',
      'telegram_weekly_parents',
      `تعذر إرسال ${failedCount} من تقارير تليجرام`,
      errors
        .slice(0, 5)
        .map((e) => `${e.studentName}: ${e.error}`)
        .join(' | ')
    ).catch(() => undefined);
  }

  return {
    executed: sentCount > 0 || (failedCount === 0 && linkedStudents.length === 0),
    skippedReason:
      linkedStudents.length === 0 ? 'لا يوجد أولياء أمور مربوطون ببوت تليجرام بعد.' : undefined,
    weekKey,
    totalLinked: linkedStudents.length,
    sentCount,
    failedCount,
    errors,
  };
}

let tgTickRunning = false;

export async function runScheduledTelegramCron(): Promise<{
  enabled: boolean;
  configured: boolean;
  cairoTime: string;
  skippedReason?: string;
  dailyAbsence: Awaited<ReturnType<typeof sendTelegramDailyAbsenceReports>> | null;
  weeklyReports: Awaited<ReturnType<typeof sendTelegramWeeklyReportsToParents>> | null;
}> {
  const cairo = getCairoHourMinute();
  const cairoTime = `${cairo.dateStr} ${String(cairo.hour).padStart(2, '0')}:${String(cairo.minute).padStart(2, '0')}`;
  const settings = await getWhatsAppSettings();
  const botToken = getEffectiveTelegramBotToken(settings);

  if (!settings.telegram_enabled || !botToken) {
    return {
      enabled: Boolean(settings.telegram_enabled),
      configured: Boolean(botToken),
      cairoTime,
      skippedReason: !botToken
        ? 'لم يتم إدخال توكن بوت تليجرام بعد.'
        : 'بوت تليجرام غير مفعّل بعد.',
      dailyAbsence: null,
      weeklyReports: null,
    };
  }

  if (tgTickRunning) {
    return {
      enabled: true,
      configured: true,
      cairoTime,
      skippedReason: 'يوجد فحص مجدول لبوت تليجرام قيد التنفيذ حالياً.',
      dailyAbsence: null,
      weeklyReports: null,
    };
  }

  tgTickRunning = true;
  try {
    const dailyAbsence = await sendTelegramDailyAbsenceReports({ force: false });
    const weeklyReports = await sendTelegramWeeklyReportsToParents({ force: false });
    return {
      enabled: true,
      configured: true,
      cairoTime,
      dailyAbsence,
      weeklyReports,
    };
  } finally {
    tgTickRunning = false;
  }
}
