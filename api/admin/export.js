import { query } from '../../lib/db.js';
import { requireAdmin } from '../../lib/auth.js';
import { resolveIstDateRange, formatIstParts, sanitizeCsvCell } from '../../lib/analytics.js';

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
    const rowsRes = await query(
      `SELECT card_id, created_at, last_opened_at, is_public, is_admin_test, admin_authorized,
              memory_photo_count, memory_note_count, has_music, features_used,
              view_count, completion_count, source_origin
       FROM generated_cards
       ${whereClause}
       ORDER BY ${sortParam} ${orderParam}
       LIMIT 2500`,
      params
    );

    const headers = [
      'Card ID',
      'Creation Date (IST)',
      'Creation Time (IST)',
      'Visibility',
      'Total Views',
      'Last Opened (IST)',
      'Memory Photos',
      'Memory Notes',
      'Background Music',
      'Features Used',
      'Experience Completions',
      'Source'
    ];

    const lines = [headers.map(sanitizeCsvCell).join(',')];

    for (const r of rowsRes.rows) {
      const created = formatIstParts(r.created_at);
      const lastOpened = formatIstParts(r.last_opened_at);
      const feats = Array.isArray(r.features_used) ? r.features_used.join(' | ') : '';
      lines.push(
        [
          r.card_id,
          created.dateIst,
          created.timeIst,
          r.is_public
            ? 'Public'
            : r.is_admin_test
              ? 'Admin Test'
              : r.admin_authorized
                ? 'Authorized'
                : 'Private / Unlisted',
          Number(r.view_count) || 0,
          lastOpened.dateTimeIst,
          Number(r.memory_photo_count) || 0,
          Number(r.memory_note_count) || 0,
          r.has_music ? 'Yes' : 'No',
          feats,
          Number(r.completion_count) || 0,
          r.source_origin || 'studio'
        ]
          .map(sanitizeCsvCell)
          .join(',')
      );
    }

    const csvBody = '\uFEFF' + lines.join('\r\n');
    return new Response(csvBody, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="birthday-cards-analytics.csv"',
        'Cache-Control': 'no-store, private',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow'
      }
    });
  } catch (err) {
    console.error('[api/admin/export] Error:', err);
    return new Response(JSON.stringify({ error: 'Failed to export CSV' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}
