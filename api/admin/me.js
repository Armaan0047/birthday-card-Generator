import { requireAdmin } from '../../lib/auth.js';
import { adminJsonResponse } from '../../lib/http.js';

export async function GET(request) {
  try {
    const auth = requireAdmin(request);
    if (!auth.ok) return auth.response;

    return adminJsonResponse({
      authenticated: true,
      username: auth.session.sub,
      expiresAt: auth.session.exp * 1000
    });
  } catch (err) {
    console.error('[api/admin/me] Error:', err);
    return adminJsonResponse({ error: 'Failed to inspect session' }, 500);
  }
}
