import crypto from 'node:crypto';
import { query } from './db.js';

export const ALLOWED_EVENTS = new Set([
  'website_visited',
  'studio_opened',
  'card_generated',
  'card_opened',
  'share_clicked',
  'whatsapp_share_clicked',
  'html_downloaded',
  'candle_blown',
  'gift_1_completed',
  'gift_2_completed',
  'gift_3_completed',
  'memories_visited',
  'ending_reached',
  'experience_completed'
]);

// Events deduplicated once per session + card to prevent artificial inflation
export const SESSION_DEDUPED_EVENTS = new Set([
  'website_visited',
  'studio_opened',
  'card_opened',
  'candle_blown',
  'gift_1_completed',
  'gift_2_completed',
  'gift_3_completed',
  'memories_visited',
  'ending_reached',
  'experience_completed'
]);

export function parseDeviceType(ua = '') {
  const s = String(ua).toLowerCase();
  if (!s) return 'unknown';
  if (/(ipad|tablet|playbook|silk)|(android(?!.*mobi))/i.test(s)) return 'tablet';
  if (/mobile|iphone|ipod|android.*mobile|blackberry|iemobile|opera mini/i.test(s)) return 'mobile';
  return 'desktop';
}

export function parseBrowser(ua = '') {
  const s = String(ua);
  if (!s) return 'Other';
  if (/SamsungBrowser/i.test(s)) return 'Samsung Internet';
  if (/Edg\//i.test(s)) return 'Edge';
  if (/OPR\/|Opera/i.test(s)) return 'Opera';
  if (/Firefox\//i.test(s)) return 'Firefox';
  if (/Chrome\/|CriOS/i.test(s) && !/Edg\//i.test(s)) return 'Chrome';
  if (/Safari\//i.test(s) && !/Chrome\/|CriOS/i.test(s)) return 'Safari';
  return 'Other';
}

export function parseTrafficSource(referrer = '', explicitSource = '') {
  const candidate = String(explicitSource || referrer || '').trim();
  if (!candidate) return 'Direct';

  const lower = candidate.toLowerCase();
  if (lower.includes('whatsapp') || lower.includes('wa.me')) return 'WhatsApp';
  if (lower.includes('instagram')) return 'Instagram';
  if (lower.includes('facebook') || lower.includes('fb.com') || lower.includes('l.facebook')) return 'Facebook';
  if (lower.includes('t.co') || lower.includes('twitter') || lower.includes('x.com')) return 'X / Twitter';
  if (lower.includes('google.')) return 'Google';
  if (lower.includes('youtube.') || lower.includes('youtu.be')) return 'YouTube';
  if (lower.includes('happybirthday16-12-26.vercel.app') || lower.includes('localhost')) return 'Direct';

  try {
    const u = new URL(candidate.startsWith('http') ? candidate : `https://${candidate}`);
    return u.hostname.replace(/^www\./, '').slice(0, 60) || 'Direct';
  } catch {
    return candidate.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 40) || 'Direct';
  }
}

export function sanitizeCardId(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  if (!/^[a-zA-Z0-9_-]{3,80}$/.test(cleaned)) return null;
  return cleaned;
}

export function hashClientIp(request) {
  const fwd = request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || 'local';
  const ip = fwd.split(',')[0].trim();
  const salt = process.env.ADMIN_SESSION_SECRET || 'bday_rate_salt_v1';
  const day = new Date().toISOString().slice(0, 10);
  return crypto.createHash('sha256').update(`${ip}:${day}:${salt}`).digest('hex').slice(0, 32);
}

/**
 * Sliding-window DB rate limiter safe across stateless serverless instances.
 */
export async function checkRateLimit(rateKey, maxHits, windowSeconds) {
  const res = await query(
    `SELECT rate_key, hits, window_start FROM rate_limits WHERE rate_key = $1`,
    [rateKey]
  );

  const now = new Date();
  if (res.rows.length === 0) {
    await query(
      `INSERT INTO rate_limits (rate_key, hits, window_start) VALUES ($1, 1, $2)
       ON CONFLICT (rate_key) DO UPDATE SET hits = rate_limits.hits + 1`,
      [rateKey, now.toISOString()]
    );
    return { allowed: true, remaining: maxHits - 1 };
  }

  const row = res.rows[0];
  const windowStart = new Date(row.window_start);
  const ageSec = (now.getTime() - windowStart.getTime()) / 1000;

  if (ageSec >= windowSeconds) {
    await query(
      `UPDATE rate_limits SET hits = 1, window_start = $2 WHERE rate_key = $1`,
      [rateKey, now.toISOString()]
    );
    return { allowed: true, remaining: maxHits - 1 };
  }

  if (Number(row.hits) >= maxHits) {
    return { allowed: false, retryAfterSec: Math.ceil(windowSeconds - ageSec) };
  }

  await query(`UPDATE rate_limits SET hits = hits + 1 WHERE rate_key = $1`, [rateKey]);
  return { allowed: true, remaining: Math.max(0, maxHits - Number(row.hits) - 1) };
}

/**
 * Resolve date range strictly in IST (+05:30).
 */
export function resolveIstDateRange(range = '7d', fromStr = '', toStr = '') {
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const nowUtc = new Date();
  const nowIst = new Date(nowUtc.getTime() + IST_OFFSET_MS);
  const istYear = nowIst.getUTCFullYear();
  const istMonth = nowIst.getUTCMonth();
  const istDay = nowIst.getUTCDate();

  // Start of today in IST expressed in UTC
  const todayStartUtcMs = Date.UTC(istYear, istMonth, istDay, 0, 0, 0) - IST_OFFSET_MS;
  const tomorrowStartUtcMs = todayStartUtcMs + 24 * 60 * 60 * 1000;

  if (range === 'today') {
    return {
      range: 'today',
      start: new Date(todayStartUtcMs),
      end: new Date(tomorrowStartUtcMs)
    };
  }
  if (range === 'yesterday') {
    return {
      range: 'yesterday',
      start: new Date(todayStartUtcMs - 24 * 60 * 60 * 1000),
      end: new Date(todayStartUtcMs)
    };
  }
  if (range === '7d') {
    return {
      range: '7d',
      start: new Date(todayStartUtcMs - 6 * 24 * 60 * 60 * 1000),
      end: new Date(tomorrowStartUtcMs)
    };
  }
  if (range === '30d') {
    return {
      range: '30d',
      start: new Date(todayStartUtcMs - 29 * 24 * 60 * 60 * 1000),
      end: new Date(tomorrowStartUtcMs)
    };
  }
  if (range === 'custom' && fromStr && toStr) {
    const fMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromStr);
    const tMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toStr);
    if (fMatch && tMatch) {
      const startMs = Date.UTC(+fMatch[1], +fMatch[2] - 1, +fMatch[3], 0, 0, 0) - IST_OFFSET_MS;
      const endMs = Date.UTC(+tMatch[1], +tMatch[2] - 1, +tMatch[3], 23, 59, 59, 999) - IST_OFFSET_MS;
      if (endMs >= startMs) {
        return { range: 'custom', start: new Date(startMs), end: new Date(endMs + 1) };
      }
    }
  }

  return {
    range: 'all',
    start: new Date('2024-01-01T00:00:00.000Z'),
    end: new Date(tomorrowStartUtcMs + 24 * 60 * 60 * 1000)
  };
}

export function getIstCalendarBounds() {
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const nowIst = new Date(Date.now() + IST_OFFSET_MS);
  const y = nowIst.getUTCFullYear();
  const m = nowIst.getUTCMonth();
  const d = nowIst.getUTCDate();
  const dow = nowIst.getUTCDay(); // 0=Sun..6=Sat

  const todayStart = new Date(Date.UTC(y, m, d, 0, 0, 0) - IST_OFFSET_MS);
  const daysSinceMonday = (dow + 6) % 7;
  const weekStart = new Date(todayStart.getTime() - daysSinceMonday * 24 * 60 * 60 * 1000);
  const monthStart = new Date(Date.UTC(y, m, 1, 0, 0, 0) - IST_OFFSET_MS);

  return { todayStart, weekStart, monthStart };
}

export function formatIstDateKey(dateInput) {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

export function formatIstParts(dateInput) {
  if (!dateInput) return { dateIst: '—', timeIst: '—', dateTimeIst: '—' };
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return { dateIst: '—', timeIst: '—', dateTimeIst: '—' };
  const dateIst = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: 'short',
    day: '2-digit'
  }).format(d);
  const timeIst = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  }).format(d) + ' IST';
  return { dateIst, timeIst, dateTimeIst: `${dateIst}, ${timeIst}` };
}

export function sanitizeCsvCell(val) {
  const s = String(val ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

/**
 * Formats a generated_cards DB row for authenticated admin APIs while
 * strictly preserving share_url protections on personal private/unlisted cards.
 */
export function formatCardRecord(r) {
  const created = formatIstParts(r.created_at);
  const lastOpened = formatIstParts(r.last_opened_at);
  const isPublic = Boolean(r.is_public);
  const isAdminTest = Boolean(r.is_admin_test);
  const adminAuthorized = Boolean(r.admin_authorized);
  const canAccess = Boolean((isPublic || isAdminTest || adminAuthorized) && r.share_url);
  return {
    cardId: r.card_id,
    createdAt: r.created_at,
    creationDateIst: created.dateIst,
    creationTimeIst: created.timeIst,
    lastOpenedAt: r.last_opened_at,
    lastOpenedIst: lastOpened.dateTimeIst,
    isPublic,
    isAdminTest,
    adminAuthorized,
    canAccess,
    // Strictly never expose or reconstruct personal private/unlisted access links
    shareUrl: canAccess ? r.share_url : null,
    memoryPhotoCount: Number(r.memory_photo_count) || 0,
    memoryNoteCount: Number(r.memory_note_count) || 0,
    hasMusic: Boolean(r.has_music),
    featuresUsed: Array.isArray(r.features_used) ? r.features_used : [],
    viewCount: Number(r.view_count) || 0,
    completionCount: Number(r.completion_count) || 0,
    sourceOrigin: r.source_origin || 'studio'
  };
}
