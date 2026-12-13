import { buildLogoutCookieHeader } from '../../lib/auth.js';
import { adminJsonResponse, isHttpsRequest } from '../../lib/http.js';

export async function POST(request) {
  try {
    const cookieHeader = buildLogoutCookieHeader(isHttpsRequest(request));
    return adminJsonResponse({ ok: true }, 200, { 'Set-Cookie': cookieHeader });
  } catch (err) {
    console.error('[api/admin/logout] Error:', err);
    return adminJsonResponse({ error: 'Logout failed' }, 500);
  }
}
