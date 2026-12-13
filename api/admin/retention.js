import { query } from '../../lib/db.js';
import { requireAdmin } from '../../lib/auth.js';
import { adminJsonResponse, readJsonBody } from '../../lib/http.js';

export async function GET(request) {
  try {
    const auth = requireAdmin(request);
    if (!auth.ok) return auth.response;

    const res = await query(
      `SELECT setting_value, updated_at FROM app_settings WHERE setting_key = 'retention_days'`
    );
    const retentionDays = Number(res.rows[0]?.setting_value || 180);
    return adminJsonResponse({
      retentionDays,
      updatedAt: res.rows[0]?.updated_at || null
    });
  } catch (err) {
    console.error('[api/admin/retention GET] Error:', err);
    return adminJsonResponse({ error: 'Failed to read retention settings' }, 500);
  }
}

export async function POST(request) {
  try {
    const auth = requireAdmin(request);
    if (!auth.ok) return auth.response;

    const body = await readJsonBody(request, 2048);
    const days = Math.trunc(Number(body.retentionDays));
    if (!Number.isFinite(days) || days < 7 || days > 3650) {
      return adminJsonResponse({ error: 'retentionDays must be between 7 and 3650' }, 400);
    }

    await query(
      `INSERT INTO app_settings (setting_key, setting_value, updated_at)
       VALUES ('retention_days', $1::jsonb, now())
       ON CONFLICT (setting_key)
       DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()`,
      [JSON.stringify(days)]
    );

    let deletedEvents = 0;
    if (body.purgeNow === true) {
      const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      const delRes = await query(
        `DELETE FROM analytics_events WHERE created_at < $1`,
        [cutoff]
      );
      deletedEvents = delRes.rowCount || 0;

      const rateCutoff = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
      await query(`DELETE FROM rate_limits WHERE window_start < $1`, [rateCutoff]);
    }

    return adminJsonResponse({
      ok: true,
      retentionDays: days,
      deletedEvents
    });
  } catch (err) {
    console.error('[api/admin/retention POST] Error:', err);
    return adminJsonResponse({ error: 'Failed to update retention policy' }, 500);
  }
}
