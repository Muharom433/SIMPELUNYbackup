// Server-side load-balanced proxy for WA Broadcast API
// - Supports multiple upstream nodes via WA_API_URLS (comma-separated) or single WA_API_URL
// - Round-robin selection with automatic failover & health cooldown
// - Per-instance concurrency limiter + bounded queue to prevent RAM spikes
// - Short TTL cache for session/status & user verification lookups

const ALLOWED_PREFIXES = [
  '/api/waha/sessions',
  '/api/waha/status',
  '/api/waha/session/start',
  '/api/waha/session/logout',
  '/api/waha/session/stop',
  '/api/waha/qr',
  '/api/broadcast',
];

const CACHEABLE_READ_PATHS = new Set(['/api/waha/sessions', '/api/waha/status']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_CONCURRENT = Math.max(1, Number(process.env.WA_MAX_CONCURRENT || 2));
const MAX_QUEUE = Math.max(5, Number(process.env.WA_MAX_QUEUE || 30));
const UPSTREAM_TIMEOUT_MS = Math.max(3000, Number(process.env.WA_TIMEOUT_MS || 15000));
const NODE_COOLDOWN_MS = 30_000;
const READ_CACHE_TTL_MS = 15_000;
const USER_CACHE_TTL_MS = 60_000;

let roundRobinIndex = 0;
let activeUpstreamRequests = 0;
const pendingQueue = [];
const nodeUnhealthyUntil = new Map();
const readCache = new Map();
const verifiedUsersCache = new Map();

function getUpstreamNodes() {
  const rawList = process.env.WA_API_URLS || process.env.WA_API_URL || 'https://wa-api.vokasiuny.my.id';
  const nodes = rawList
    .split(',')
    .map((u) => u.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return nodes.length > 0 ? nodes : ['https://wa-api.vokasiuny.my.id'];
}

function pickOrderedNodes(nodes) {
  const now = Date.now();
  const total = nodes.length;
  const start = roundRobinIndex % total;
  roundRobinIndex = (roundRobinIndex + 1) % total;

  const healthy = [];
  const cooling = [];
  for (let i = 0; i < total; i += 1) {
    const node = nodes[(start + i) % total];
    const until = nodeUnhealthyUntil.get(node) || 0;
    if (until <= now) {
      healthy.push(node);
    } else {
      cooling.push(node);
    }
  }
  return [...healthy, ...cooling];
}

function drainQueue() {
  while (activeUpstreamRequests < MAX_CONCURRENT && pendingQueue.length > 0) {
    const job = pendingQueue.shift();
    if (!job) break;
    activeUpstreamRequests += 1;
    job.fn()
      .then(job.resolve, job.reject)
      .finally(() => {
        activeUpstreamRequests = Math.max(0, activeUpstreamRequests - 1);
        drainQueue();
      });
  }
}

function withConcurrencyLimit(fn) {
  if (activeUpstreamRequests < MAX_CONCURRENT) {
    activeUpstreamRequests += 1;
    return fn().finally(() => {
      activeUpstreamRequests = Math.max(0, activeUpstreamRequests - 1);
      drainQueue();
    });
  }

  if (pendingQueue.length >= MAX_QUEUE) {
    const err = new Error('Server busy, please retry shortly');
    err.statusCode = 429;
    return Promise.reject(err);
  }

  return new Promise((resolve, reject) => {
    pendingQueue.push({ fn, resolve, reject });
  });
}

async function verifyUser(userId, SUPABASE_URL, SUPABASE_ANON_KEY) {
  const now = Date.now();
  const cachedUntil = verifiedUsersCache.get(userId);
  if (cachedUntil && cachedUntil > now) {
    return { ok: true };
  }

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return { ok: true };
  }

  try {
    const userCheck = await fetch(`${SUPABASE_URL}/rest/v1/users?id=eq.${userId}&select=id`, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      },
      signal: AbortSignal.timeout(8000),
    });
    const contentType = userCheck.headers.get('content-type') || '';
    if (!userCheck.ok) {
      const errText = await userCheck.text().catch(() => '');
      if (userCheck.status === 403 && !contentType.includes('application/json')) {
        console.warn('Supabase userCheck blocked by Cloudflare challenge; skipping remote lookup');
        verifiedUsersCache.set(userId, now + USER_CACHE_TTL_MS);
        return { ok: true };
      }
      return {
        ok: false,
        statusCode: 502,
        detail: `User check failed (${userCheck.status}): ${errText.slice(0, 120)}`,
      };
    }

    const rows = await userCheck.json().catch(() => []);
    if (!Array.isArray(rows) || rows.length === 0) {
      return { ok: false, statusCode: 401, detail: 'Unauthorized: invalid user' };
    }

    verifiedUsersCache.set(userId, now + USER_CACHE_TTL_MS);
    if (verifiedUsersCache.size > 500) {
      const firstKey = verifiedUsersCache.keys().next().value;
      if (firstKey) verifiedUsersCache.delete(firstKey);
    }
    return { ok: true };
  } catch {
    return { ok: false, statusCode: 502, detail: 'Failed to verify user session' };
  }
}

export const handler = async (event) => {
  const WA_API_KEY = (process.env.WA_API_KEY || '').trim();
  const SUPABASE_URL = (process.env.VITE_SUPABASE_URL || '').trim().replace(/\/$/, '');
  const SUPABASE_ANON_KEY = (process.env.VITE_SUPABASE_ANON_KEY || '').trim();

  const targetPath = event.queryStringParameters?.path || '';
  const isAllowed = ALLOWED_PREFIXES.some(
    (prefix) => targetPath === prefix || targetPath.startsWith(prefix + '?') || targetPath.startsWith(prefix + '/')
  );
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

  const userAuth = await verifyUser(userId, SUPABASE_URL, SUPABASE_ANON_KEY);
  if (!userAuth.ok) {
    return {
      statusCode: userAuth.statusCode,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ detail: userAuth.detail }),
    };
  }

  // Serve lightweight GET status/sessions from short TTL cache to reduce RAM load
  const isCacheableGet = event.httpMethod === 'GET' && CACHEABLE_READ_PATHS.has(targetPath);
  if (isCacheableGet) {
    const cached = readCache.get(targetPath);
    if (cached && cached.expiresAt > Date.now()) {
      return {
        statusCode: cached.statusCode,
        headers: {
          'Content-Type': cached.contentType,
          'X-WA-Cache': 'HIT',
        },
        body: cached.body,
      };
    }
  }

  try {
    return await withConcurrencyLimit(async () => {
      const nodes = pickOrderedNodes(getUpstreamNodes());
      const headers = {
        'X-Api-Key': WA_API_KEY,
      };
      if (event.headers['content-type']) {
        headers['Content-Type'] = event.headers['content-type'];
      }

      let lastErr = null;
      for (const baseUrl of nodes) {
        try {
          const res = await fetch(`${baseUrl}${targetPath}`, {
            method: event.httpMethod,
            headers,
            body: event.httpMethod !== 'GET' && event.httpMethod !== 'HEAD' ? event.body : undefined,
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
          });

          const text = await res.text();
          const contentType = res.headers.get('content-type') || 'application/json';

          // Failover to next node if this upstream returned 5xx
          if (res.status >= 500 && nodes.length > 1) {
            nodeUnhealthyUntil.set(baseUrl, Date.now() + NODE_COOLDOWN_MS);
            lastErr = new Error(`Upstream ${baseUrl} returned ${res.status}`);
            continue;
          }

          nodeUnhealthyUntil.delete(baseUrl);

          if (isCacheableGet && res.ok) {
            readCache.set(targetPath, {
              statusCode: res.status,
              contentType,
              body: text,
              expiresAt: Date.now() + READ_CACHE_TTL_MS,
            });
          }

          return {
            statusCode: res.status,
            headers: {
              'Content-Type': contentType,
              'X-WA-Upstream': baseUrl,
            },
            body: text,
          };
        } catch (err) {
          nodeUnhealthyUntil.set(baseUrl, Date.now() + NODE_COOLDOWN_MS);
          lastErr = err;
        }
      }

      return {
        statusCode: 502,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ detail: lastErr?.message || 'All WhatsApp API nodes unavailable' }),
      };
    });
  } catch (err) {
    const status = err?.statusCode === 429 ? 429 : 502;
    return {
      statusCode: status,
      headers: {
        'Content-Type': 'application/json',
        ...(status === 429 ? { 'Retry-After': '2' } : {}),
      },
      body: JSON.stringify({ detail: err?.message || 'Proxy error' }),
    };
  }
};
