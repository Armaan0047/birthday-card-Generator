import {
  verifyAdminCredentials,
  createSessionToken,
  buildSessionCookieHeader
} from '../../lib/auth.js';
import { adminJsonResponse, readJsonBody, isHttpsRequest } from '../../lib/http.js';
import { hashClientIp, checkRateLimit } from '../../lib/analytics.js';

export async function POST(request) {
  try {
    const ipHash = hashClientIp(request);
    const rate = await checkRateLimit(`admin_login:${ipHash}`, 10, 900);
    if (!rate.allowed) {
      return adminJsonResponse(
        { error: 'Too many login attempts. Please wait a few minutes and try again.' },
        429,
        { 'Retry-After': String(rate.retryAfterSec || 900) }
      );
    }

    const body = await readJsonBody(request, 2048);
    const check = verifyAdminCredentials(body.username, body.password);

    if (!check.ok) {
      if (check.reason === 'not_configured') {
        return adminJsonResponse(
          { error: 'Admin authentication is not configured on the server.' },
          503
        );
      }
      return adminJsonResponse({ error: 'Invalid username or password.' }, 401);
    }

    const token = createSessionToken(check.username);
    const cookieHeader = buildSessionCookieHeader(token, isHttpsRequest(request));

    return adminJsonResponse(
      { ok: true, user: { username: check.username, role: 'admin' } },
      200,
      { 'Set-Cookie': cookieHeader }
    );
  } catch (err) {
    console.error('[api/admin/login] Error:', err);
    const status = err.status || 500;
    return adminJsonResponse({ error: status < 500 ? err.message : 'Authentication error' }, status);
  }
}
