import { wasmClientProof } from './wasm';

export const WA_PROXY_BASE = import.meta.env.DEV
  ? '/api/wa-proxy'
  : '/.netlify/functions/wa-proxy';

const MAX_CONCURRENT_REQUESTS = 2;
const MIN_DISPATCH_SPACING_MS = 200;
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const SESSION_CACHE_TTL_MS = 30_000;

interface QueuedTask {
  run: () => Promise<void>;
}

const taskQueue: QueuedTask[] = [];
let activeCount = 0;
let lastDispatchAt = 0;

function drainQueue() {
  while (activeCount < MAX_CONCURRENT_REQUESTS && taskQueue.length > 0) {
    const task = taskQueue.shift();
    if (!task) break;
    activeCount += 1;
    const now = Date.now();
    const waitMs = Math.max(0, lastDispatchAt + MIN_DISPATCH_SPACING_MS - now);
    lastDispatchAt = now + waitMs;

    setTimeout(() => {
      task.run().finally(() => {
        activeCount = Math.max(0, activeCount - 1);
        drainQueue();
      });
    }, waitMs);
  }
}

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    taskQueue.push({
      run: async () => {
        try {
          resolve(await fn());
        } catch (err) {
          reject(err);
        }
      },
    });
    drainQueue();
  });
}

let cachedSession: { name: string; expiresAt: number } | null = null;

/**
 * Fetch via the load-balanced WhatsApp proxy with client-side concurrency
 * throttling and automatic retry on transient 429/5xx responses.
 */
export async function waFetch<T = any>(
  path: string,
  options: RequestInit = {},
  maxRetries = 2
): Promise<T> {
  return enqueue(async () => {
    const headers: Record<string, string> = {
      ...(options.headers as Record<string, string>),
    };

    if (!headers['X-User-Id']) {
      try {
        const cached = localStorage.getItem('faculty_user');
        const parsed = cached ? JSON.parse(cached) : null;
        if (parsed?.id) {
          headers['X-User-Id'] = String(parsed.id);
        }
      } catch {
        // Ignore malformed localStorage cache
      }
    }

    if (headers['X-User-Id']) {
      const proof = await wasmClientProof(headers['X-User-Id'], path);
      if (proof) {
        headers['X-Client-Ts'] = proof.ts;
        headers['X-Client-Proof'] = proof.proof;
      }
    }

    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const url = `${WA_PROXY_BASE}?path=${encodeURIComponent(path)}`;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const res = await fetch(url, { ...options, headers });
        const data = await res.json().catch(() => ({}));

        if (res.ok) {
          return data as T;
        }

        const msg = data.detail || data.message || `HTTP ${res.status}`;
        lastError = new Error(msg);

        if (RETRYABLE_STATUSES.has(res.status) && attempt < maxRetries) {
          const retryAfterSec = Number(res.headers.get('Retry-After') || 0);
          const backoffMs = retryAfterSec > 0
            ? retryAfterSec * 1000
            : 600 * Math.pow(2, attempt);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }

        throw lastError;
      } catch (err: any) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 600 * Math.pow(2, attempt)));
          continue;
        }
        throw lastError;
      }
    }

    throw lastError || new Error('WhatsApp request failed');
  });
}

/**
 * Resolve the active WAHA session name with a 30s in-memory cache so
 * consecutive actions do not hammer /api/waha/sessions.
 */
export async function getActiveWaSession(fallback = 'muharom'): Promise<string> {
  if (cachedSession && cachedSession.expiresAt > Date.now()) {
    return cachedSession.name;
  }

  try {
    const sessions = await waFetch<any[]>('/api/waha/sessions');
    const active = Array.isArray(sessions)
      ? sessions.find((s: any) => s.status === 'WORKING')
      : null;
    const name = active?.name || fallback;
    cachedSession = { name, expiresAt: Date.now() + SESSION_CACHE_TTL_MS };
    return name;
  } catch {
    return fallback;
  }
}
