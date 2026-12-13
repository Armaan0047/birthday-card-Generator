import crypto from 'node:crypto';
import { adminJsonResponse } from './http.js';

export const SESSION_COOKIE_NAME = 'bday_admin_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours

function sha256Buffer(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return crypto.timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

function verifyPasswordHash(plainPassword, storedHash) {
  if (typeof plainPassword !== 'string' || typeof storedHash !== 'string') return false;
  if (storedHash.startsWith('scrypt:')) {
    const parts = storedHash.split(':');
    if (parts.length !== 3) return false;
    const [, salt, hexDigest] = parts;
    const derived = crypto.scryptSync(plainPassword, salt, 64);
    const expected = Buffer.from(hexDigest, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }
  return timingSafeEqualString(plainPassword, storedHash);
}

export function getAuthConfig() {
  const username = process.env.ADMIN_USERNAME || '';
  const passwordHash = process.env.ADMIN_PASSWORD_HASH || '';
  const plainPassword = process.env.ADMIN_PASSWORD || '';
  const sessionSecret = process.env.ADMIN_SESSION_SECRET || '';
  const configured = Boolean(username && (passwordHash || plainPassword) && sessionSecret);
  return { username, passwordHash, plainPassword, sessionSecret, configured };
}

export function verifyAdminCredentials(inputUsername, inputPassword) {
  const cfg = getAuthConfig();
  if (!cfg.configured) {
    return { ok: false, reason: 'not_configured' };
  }
  if (!inputUsername || !inputPassword) {
    return { ok: false, reason: 'missing_credentials' };
  }
  const userOk = timingSafeEqualString(String(inputUsername).trim(), cfg.username.trim());
  const passOk = cfg.passwordHash
    ? verifyPasswordHash(String(inputPassword), cfg.passwordHash)
    : timingSafeEqualString(String(inputPassword), cfg.plainPassword);

  if (!userOk || !passOk) {
    return { ok: false, reason: 'invalid_credentials' };
  }
  return { ok: true, username: cfg.username.trim() };
}

function signPayload(base64Payload, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(base64Payload, 'utf8')
    .digest('base64url');
}

export function createSessionToken(username) {
  const { sessionSecret } = getAuthConfig();
  if (!sessionSecret) throw new Error('ADMIN_SESSION_SECRET is missing');
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    sub: username,
    role: 'admin',
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
    jti: crypto.randomBytes(12).toString('hex')
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(encoded, sessionSecret);
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const { sessionSecret } = getAuthConfig();
  if (!sessionSecret) return null;

  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = signPayload(encoded, sessionSecret);
  if (!timingSafeEqualString(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    const nowSec = Math.floor(Date.now() / 1000);
    if (!parsed || parsed.role !== 'admin' || !parsed.sub || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp <= nowSec) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(request) {
  const header = request.headers.get('cookie') || '';
  const map = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try {
        map[k] = decodeURIComponent(v);
      } catch {
        map[k] = v;
      }
    }
  }
  return map;
}

export function buildSessionCookieHeader(token, isSecure = true) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${SESSION_TTL_SECONDS}`,
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

export function buildLogoutCookieHeader(isSecure = true) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

export function getAdminSession(request) {
  const cookies = parseCookies(request);
  const token = cookies[SESSION_COOKIE_NAME];
  return verifySessionToken(token);
}

export function isAdminRequest(request) {
  return Boolean(getAdminSession(request));
}

export function requireAdmin(request) {
  const session = getAdminSession(request);
  if (!session) {
    return {
      ok: false,
      response: adminJsonResponse({ error: 'Unauthorized' }, 401)
    };
  }
  return { ok: true, session };
}
