export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders
    }
  });
}

export function adminJsonResponse(data, status = 200, extraHeaders = {}) {
  return jsonResponse(data, status, {
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'Pragma': 'no-cache',
    'X-Robots-Tag': 'noindex, nofollow',
    ...extraHeaders
  });
}

export async function readJsonBody(request, maxBytes = 8192) {
  const lenHeader = request.headers.get('content-length');
  if (lenHeader && Number(lenHeader) > maxBytes) {
    throw Object.assign(new Error('Payload too large'), { status: 413 });
  }
  const raw = await request.text();
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    throw Object.assign(new Error('Payload too large'), { status: 413 });
  }
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON payload'), { status: 400 });
  }
}

export function isHttpsRequest(request) {
  const proto = request.headers.get('x-forwarded-proto') || '';
  if (proto.includes('https')) return true;
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return process.env.NODE_ENV === 'production';
  }
}
