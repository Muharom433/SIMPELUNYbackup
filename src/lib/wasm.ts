import initWasm, {
  sanitize_html,
  normalize_wa_phone,
  is_valid_wa_phone,
  compute_client_proof,
} from '../wasm/fv_wasm.js';

let wasmReady = false;
let initPromise: Promise<void> | null = null;

export function ensureWasm(): Promise<void> {
  if (wasmReady) return Promise.resolve();
  if (!initPromise) {
    initPromise = initWasm()
      .then(() => {
        wasmReady = true;
      })
      .catch(() => {
        // Fallback to JS helpers if WASM fails to load
      });
  }
  return initPromise;
}

export function wasmSanitizeHtml(val: unknown): string {
  const s = String(val ?? '');
  if (wasmReady) return sanitize_html(s);
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function wasmNormalizeWaPhone(raw: string): string {
  if (wasmReady) return normalize_wa_phone(raw || '');
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) return '62' + digits.slice(1);
  if (digits.startsWith('8')) return '62' + digits;
  return digits;
}

export function wasmIsValidWaPhone(raw: string): boolean {
  if (wasmReady) return is_valid_wa_phone(raw || '');
  const norm = wasmNormalizeWaPhone(raw);
  return norm.length >= 9 && norm.length <= 16;
}

export async function wasmClientProof(userId: string, path: string): Promise<{ ts: string; proof: string } | null> {
  await ensureWasm();
  if (!wasmReady || !userId) return null;
  const ts = Math.floor(Date.now() / 1000);
  const proof = compute_client_proof(userId, BigInt(ts), path);
  return { ts: String(ts), proof };
}
