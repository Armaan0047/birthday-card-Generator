import { query } from '../../lib/db.js';
import { requireAdmin } from '../../lib/auth.js';
import { adminJsonResponse } from '../../lib/http.js';
import { resolveIstDateRange, formatIstParts } from '../../lib/analytics.js';

export async function GET(request) {
  try {
    const auth = requireAdmin(request);
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const search = (url.searchParams.get('search') || '').trim();
    const sortParam = url.searchParams.get('sort') === 'view_count' ? 'view_count' : 'created_at';
    const orderParam = url.searchParams.get('order') === 'asc' ? 'ASC' : 'DESC';
    const rangeParam = url.searchParams.get('range') || 'all';
    const fromParam = url.searchParams.get('from') || '';
    const toParam = url.searchParams.get('to') || '';
    const page = Math.max(1, Math.trunc(Number(url.searchParams.get('page')) || 1));
    const limit = Math.max(1, Math.min(50, Math.trunc(Number(url.searchParams.get('limit')) || 10)));
    const offset = (page - 1) * limit;

    const conditions = [];
    const params = [];

    if (rangeParam !== 'all') {
      const { start, end } = resolveIstDateRange(rangeParam, fromParam, toParam);
      params.push(start.toISOString(), end.toISOString());
      conditions.push(`created_at >= $${params.length - 1} AND created_at < $${params.length}`);
    }

    if (search) {
      params.push(`%${search}%`);
      conditions.push(`card_id ILIKE $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await query(
      `SELECT COUNT(*) AS total FROM generated_cards ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const listParams = [...params, limit, offset];
    const rowsRes = await query(
      `SELECT card_id, created_at, last_opened_at, is_public, share_url,
              memory_photo_count, memory_note_count, has_music, features_used,
              view_count, completion_count, source_origin
       FROM generated_cards
       ${whereClause}
       ORDER BY ${sortParam} ${orderParam}, created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );

    const items = rowsRes.rows.map((r) => {
      const created = formatIstParts(r.created_at);
      const lastOpened = formatIstParts(r.last_opened_at);
      return {
        cardId: r.card_id,
        createdAt: r.created_at,
        creationDateIst: created.dateIst,
        creationTimeIst: created.timeIst,
        lastOpenedAt: r.last_opened_at,
        lastOpenedIst: lastOpened.dateTimeIst,
        isPublic: Boolean(r.is_public),
        // Private / unlisted cards never expose an access link to admins
        shareUrl: r.is_public && r.share_url ? r.share_url : null,
        memoryPhotoCount: Number(r.memory_photo_count) || 0,
        memoryNoteCount: Number(r.memory_note_count) || 0,
        hasMusic: Boolean(r.has_music),
        featuresUsed: Array.isArray(r.features_used) ? r.features_used : [],
        viewCount: Number(r.view_count) || 0,
        completionCount: Number(r.completion_count) || 0,
        sourceOrigin: r.source_origin || 'studio'
      };
    });

    return adminJsonResponse({
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    console.error('[api/admin/cards] Error:', err);
    return adminJsonResponse({ error: 'Failed to load generated cards' }, 500);
  }
}
