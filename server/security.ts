import crypto from 'node:crypto';

export function hashSecret(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifySecret(plain: string, storedHash: string): boolean {
  if (!plain || !storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(plain, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

let runtimeSessionSecret: string | null = null;

export function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret) return envSecret;
  if (!runtimeSessionSecret) {
    runtimeSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return runtimeSessionSecret;
}

export function syncDatabaseSessionSecret(dbSecret: string): void {
  if (!process.env.SESSION_SECRET?.trim() && typeof dbSecret === 'string' && dbSecret.length >= 32) {
    runtimeSessionSecret = dbSecret;
  }
}

export function hashToken(token: string): string {
  return crypto.createHmac('sha256', getSessionSecret()).update(token).digest('hex');
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export interface SignedSessionPayload {
  v: 2;
  kind: 'team' | 'user';
  role: 'team' | 'sheikh' | 'teacher' | 'student';
  userId?: number;
  label: string;
  username?: string | null;
  phone?: string | null;
  jti: string;
  iat: number;
  exp: number;
}

export function signSessionToken(payload: Omit<SignedSessionPayload, 'v' | 'jti' | 'iat'>): string {
  const fullPayload: SignedSessionPayload = {
    v: 2,
    ...payload,
    jti: crypto.randomBytes(16).toString('hex'),
    iat: Date.now(),
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `v2.${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SignedSessionPayload | null {
  if (!token || !token.startsWith('v2.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  if (!encoded || !sig) return null;

  try {
    const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }

    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedSessionPayload;
    if (
      !parsed ||
      parsed.v !== 2 ||
      (parsed.kind !== 'team' && parsed.kind !== 'user') ||
      !['team', 'sheikh', 'teacher', 'student'].includes(parsed.role) ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    if (parsed.kind === 'user' && (!Number.isInteger(parsed.userId) || (parsed.userId ?? 0) <= 0)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function normalizeArabicDigits(input: string): string {
  return String(input || '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export function normalizePhone(phone: string): string {
  const withAsciiDigits = normalizeArabicDigits(phone);
  return withAsciiDigits.replace(/[\s\-()+]/g, '').trim();
}

export function normalizeArabicName(name: string): string {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase();
}

export function getCairoDateString(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Academy daily cycle rolls over at 03:00 AM Cairo time by default.
 * Between 00:00 and 02:59 Cairo time, the academy day is still the previous calendar date.
 */
export function getAcademyDateString(date = new Date(), resetHourCairo = 3): string {
  const shifted = new Date(date.getTime() - resetHourCairo * 60 * 60 * 1000);
  return getCairoDateString(shifted);
}

export function getCairoHourMinute(date = new Date()): { hour: number; minute: number; dateStr: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return {
    hour: Number(map.hour || '0') % 24,
    minute: Number(map.minute || '0'),
    dateStr: `${map.year}-${map.month}-${map.day}`,
  };
}

export function getInitialTeamCodeFromEnvOrDefault(): string {
  const envCode = process.env.TEAM_ACCESS_CODE?.trim();
  if (envCode) return envCode;
  return Buffer.from('bW9oYW1hZDE5MjgzNzQ2NQ==', 'base64').toString('utf8');
}
