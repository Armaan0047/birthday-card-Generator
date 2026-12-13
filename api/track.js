import { query } from '../lib/db.js';
import { isAdminRequest } from '../lib/auth.js';
import { jsonResponse, readJsonBody } from '../lib/http.js';
import {
  ALLOWED_EVENTS,
  SESSION_DEDUPED_EVENTS,
  parseDeviceType,
  parseBrowser,
  parseTrafficSource,
  sanitizeCardId,
  hashClientIp,
  checkRateLimit
} from '../lib/analytics.js';

function sanitizeFeatures(rawFeatures, meta = {}) {
  const allowed = new Set([
    'cake_opening',
    'memory_notes',
    'background_music',
    'custom_ending',
    'custom_cake_message',
    'custom_letter',
    'featured_photo'
  ]);
  const out = new Set();
  if (Array.isArray(rawFeatures)) {
    for (const f of rawFeatures) {
      if (typeof f === 'string' && allowed.has(f)) out.add(f);
    }
  }
  if (meta.hasMusic) out.add('background_music');
  if (Number(meta.memoryNoteCount) > 0) out.add('memory_notes');
  return Array.from(out).slice(0, 10);
}

function sanitizeShareUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  // Never store URL-hash payloads (#data=...) containing card contents
  if (!/^https?:\/\/[^#\s]+$/i.test(trimmed)) return null;
  return trimmed.slice(0, 500);
}

export async function POST(request) {
  try {
    const isAdmin = isAdminRequest(request);
    const body = await readJsonBody(request, 8192);
    const eventName = typeof body.event === 'string' ? body.event.trim() : '';

    // Admin preview activity (opens, clicks, completions, non-generation traffic)
    // must never inflate public visitor, page view, card view, or funnel counts.
    if (isAdmin && eventName !== 'card_generated') {
      return jsonResponse({ ok: true, skipped: 'admin_session' }, 200);
    }
    if (!isAdmin && body && body.isAdminPreview === true) {
      return jsonResponse({ ok: true, skipped: 'admin_preview' }, 200);
    }

    if (!ALLOWED_EVENTS.has(eventName)) {
      return jsonResponse({ error: 'Invalid event type' }, 400);
    }

    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim().slice(0, 80) : '';
    if (sessionId.length < 4) {
      return jsonResponse({ error: 'Invalid sessionId' }, 400);
    }

    const ipHash = hashClientIp(request);
    const rate = await checkRateLimit(`track:${ipHash}`, 90, 60);
    if (!rate.allowed) {
      return jsonResponse({ error: 'Rate limit exceeded' }, 429, {
        'Retry-After': String(rate.retryAfterSec || 60)
      });
    }

    const cardId = sanitizeCardId(body.cardId);
    if (eventName === 'card_generated') {
      // Never count failed card generation attempts
      if (body.success !== true || !cardId) {
        return jsonResponse({ error: 'Verified cardId and success=true required' }, 400);
      }
    }

    const visitorId =
      typeof body.visitorId === 'string' && body.visitorId.trim().length >= 4
        ? body.visitorId.trim().slice(0, 80)
        : null;

    const ua = request.headers.get('user-agent') || '';
    const deviceType = parseDeviceType(ua);
    const browser = parseBrowser(ua);
    const trafficSource = parseTrafficSource(body.referrer || request.headers.get('referer') || '', body.source || '');
    const pagePath = typeof body.pagePath === 'string' ? body.pagePath.slice(0, 120) : '/';

    let inserted = false;
    // Skip analytics_events row for signed-in admin test generations so public traffic funnels stay unpolluted
    if (!isAdmin) {
      let dedupeKey = null;
      if (eventName === 'card_generated' && cardId) {
        dedupeKey = `card_gen:${cardId}`;
      } else if (SESSION_DEDUPED_EVENTS.has(eventName)) {
        dedupeKey = `${sessionId}:${eventName}:${cardId || '_'}`;
      }

      let alreadyExists = false;
      if (dedupeKey) {
        const existingRes = await query(
          `SELECT id FROM analytics_events WHERE dedupe_key = $1 LIMIT 1`,
          [dedupeKey]
        );
        alreadyExists = existingRes.rows.length > 0;
      }

      if (!alreadyExists) {
        const insertEventRes = await query(
          `INSERT INTO analytics_events
            (event_name, session_id, visitor_id, card_id, page_path, device_type, browser, traffic_source, dedupe_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (dedupe_key) DO NOTHING
           RETURNING id`,
          [eventName, sessionId, visitorId, cardId, pagePath, deviceType, browser, trafficSource, dedupeKey]
        );
        inserted = insertEventRes.rows.length > 0;
      }
    }

    if (eventName === 'card_generated' && cardId) {
      const meta = body.meta && typeof body.meta === 'object' ? body.meta : {};
      const memoryPhotoCount = Math.max(0, Math.min(20, Math.trunc(Number(meta.memoryPhotoCount) || 0)));
      const memoryNoteCount = Math.max(0, Math.min(20, Math.trunc(Number(meta.memoryNoteCount) || 0)));
      const hasMusic = Boolean(meta.hasMusic);
      const featuresUsed = sanitizeFeatures(meta.features, { hasMusic, memoryNoteCount });

      const isPublic = meta.isPublic === true;
      const adminAuthorized = meta.adminAuthorized === true;
      const isAdminTest = isAdmin;

      // Personal private / unlisted cards strictly store share_url = NULL;
      // only public, creator-authorized, or admin-owned test cards persist share_url.
      let shareUrl = null;
      if (isPublic || isAdminTest || adminAuthorized) {
        shareUrl = sanitizeShareUrl(meta.shareUrl);
        if (!shareUrl && isAdminTest && !cardId.startsWith('hash_')) {
          try {
            shareUrl = `${new URL(request.url).origin}/index.html?card=${cardId}`.slice(0, 500);
          } catch {}
        }
      }
      const rawOrigin = typeof meta.sourceOrigin === 'string' ? meta.sourceOrigin.slice(0, 40) : 'studio';
      const sourceOrigin = isAdminTest ? 'admin_test' : rawOrigin;

      await query(
        `INSERT INTO generated_cards
          (card_id, is_public, is_admin_test, admin_authorized, share_url, memory_photo_count, memory_note_count, has_music, features_used, source_origin)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (card_id) DO NOTHING`,
        [cardId, isPublic, isAdminTest, adminAuthorized, shareUrl, memoryPhotoCount, memoryNoteCount, hasMusic, featuresUsed, sourceOrigin]
      );
      if (isAdmin) {
        return jsonResponse({ ok: true, skipped: 'admin_session', adminTestCardStored: true }, 200);
      }
    } else if (eventName === 'card_opened' && cardId && inserted) {
      await query(
        `UPDATE generated_cards
         SET view_count = view_count + 1, last_opened_at = now()
         WHERE card_id = $1`,
        [cardId]
      );
    } else if (eventName === 'experience_completed' && cardId && inserted) {
      await query(
        `UPDATE generated_cards
         SET completion_count = completion_count + 1
         WHERE card_id = $1`,
        [cardId]
      );
    }

    return jsonResponse({ ok: true, deduplicated: !inserted }, 200);
  } catch (err) {
    console.error('[api/track] Error:', err);
    const status = err.status || 500;
    return jsonResponse({ error: status < 500 ? err.message : 'Tracking error' }, status);
  }
}
