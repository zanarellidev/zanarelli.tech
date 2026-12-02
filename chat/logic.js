// Pure helpers for the chat Worker: token check, text cleanup, rate limit.
// Kept free of Cloudflare imports so Node can test them.

const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

export const MAX_TEXT = 500;
export const MAX_NAME = 60;
export const MIN_GAP_MS = 2000;
export const KEEP = 100;

// Control, zero-width and bidi characters: none belong in a chat name or line.
const INVISIBLE = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

const bytes = (b64url) => Uint8Array.from(
  atob(b64url.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.codePointAt(0));
const json = (b64url) => JSON.parse(new TextDecoder().decode(bytes(b64url)));

export const cleanName = (name) =>
  String(name ?? '').replace(INVISIBLE, '').trim().slice(0, MAX_NAME) || 'Leitor';

export const cleanText = (text) =>
  typeof text === 'string'
    ? text.replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
    : '';

export const tooFast = (last, now) => now - (last || 0) < MIN_GAP_MS;

let cache = { keys: null, at: 0 };
async function googleKeys(now) {
  if (cache.keys && now - cache.at < 3600_000) return cache.keys;
  const response = await fetch(JWKS_URL);
  if (!response.ok) throw new Error('keys unavailable');
  cache = { keys: (await response.json()).keys, at: now };
  return cache.keys;
}

// Returns { sub, name, exp } (exp in ms) or throws.
export async function verifyIdToken(token, { clientId, now = Date.now(), keys = googleKeys }) {
  if (typeof token !== 'string' || token.length > 4096) throw new Error('malformed');
  const [head, body, signature] = token.split('.');
  if (!signature) throw new Error('malformed');
  const header = json(head);
  const claims = json(body);
  if (header.alg !== 'RS256') throw new Error('algorithm');
  if (!ISSUERS.has(claims.iss)) throw new Error('issuer');
  if (claims.aud !== clientId) throw new Error('audience');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('subject');
  if (claims.exp * 1000 <= now || Number.isNaN(claims.exp)) throw new Error('expired');

  const jwk = (await keys(now)).find((key) => key.kid === header.kid);
  if (!jwk) throw new Error('unknown key');
  const key = await crypto.subtle.importKey('jwk', jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const signed = new TextEncoder().encode(`${head}.${body}`);
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, bytes(signature), signed)) {
    throw new Error('signature');
  }
  return { sub: claims.sub, name: cleanName(claims.name || claims.given_name), exp: claims.exp * 1000 };
}
