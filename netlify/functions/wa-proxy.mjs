// Server-side proxy for WA Broadcast API (keeps WA_API_KEY secret & verifies logged-in user)
const ALLOWED_PREFIXES = [
  '/api/waha/sessions',
  '/api/waha/status',
  '/api/waha/session/start',
  '/api/waha/session/logout',
  '/api/waha/session/stop',
  '/api/waha/qr',
  '/api/broadcast',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const handler = async (event) => {
  const WA_API_URL = (process.env.WA_API_URL || 'https://wa-api.vokasiuny.my.id').replace(/\/$/, '');
  const WA_API_KEY = process.env.WA_API_KEY || '';
  const SUPABASE_URL = (process.env.VITE_SUPABASE_URL || '').replace(/\/$/, '');
  const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY || '';

  const targetPath = event.queryStringParameters?.path || '';
  const isAllowed = ALLOWED_PREFIXES.some((prefix) => targetPath === prefix || targetPath.startsWith(prefix + '?') || targetPath.startsWith(prefix + '/'));
  if (!isAllowed) {
    return {
      statusCode: 403,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ detail: 'Forbidden endpoint' }),
    };
  }

  // Verify caller has a valid user ID in Supabase
  const userId = event.headers['x-user-id'] || event.headers['X-User-Id'] || '';
  if (!UUID_RE.test(userId)) {
    return {
      statusCode: 401,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ detail: 'Unauthorized: login required' }),
    };
  }

  if (SUPABASE_URL && SUPABASE_ANON_KEY) {
    try {
      const userCheck = await fetch(`${SUPABASE_URL}/rest/v1/users?id=eq.${userId}&select=id`, {
        headers: { apikey: SUPABASE_ANON_KEY },
      });
      const rows = await userCheck.json().catch(() => []);
      if (!Array.isArray(rows) || rows.length === 0) {
        return {
          statusCode: 401,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ detail: 'Unauthorized: invalid user' }),
        };
      }
    } catch {
      return {
        statusCode: 502,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ detail: 'Failed to verify user session' }),
      };
    }
  }

  try {
    const headers = {
      'X-Api-Key': WA_API_KEY,
    };
    if (event.headers['content-type']) {
      headers['Content-Type'] = event.headers['content-type'];
    }

    const res = await fetch(`${WA_API_URL}${targetPath}`, {
      method: event.httpMethod,
      headers,
      body: event.httpMethod !== 'GET' && event.httpMethod !== 'HEAD' ? event.body : undefined,
    });

    const text = await res.text();
    return {
      statusCode: res.status,
      headers: {
        'Content-Type': res.headers.get('content-type') || 'application/json',
      },
      body: text,
    };
  } catch (err) {
    return {
      statusCode: 502,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ detail: err.message || 'Proxy error' }),
    };
  }
};
