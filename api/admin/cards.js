import { query } from '../../lib/db.js';
import { requireAdmin } from '../../lib/auth.js';
import { adminJsonResponse } from '../../lib/http.js';
import { resolveIstDateRange, formatCardRecord } from '../../lib/analytics.js';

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
      `SELECT card_id, created_at, last_opened_at, is_public, is_admin_test, admin_authorized, share_url,
              memory_photo_count, memory_note_count, has_music, features_used,
              view_count, completion_count, source_origin
       FROM generated_cards
       ${whereClause}
       ORDER BY ${sortParam} ${orderParam}, created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );

    const items = rowsRes.rows.map(formatCardRecord);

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
