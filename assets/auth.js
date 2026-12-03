// Google sign-in through OpenID Connect (implicit flow, response_type=id_token).
// The site is static, so the session is cosmetic: it shows who is reading and
// protects nothing here. The ID token is fully checked (signature, iss, aud,
// exp, nonce, state). The name and subject are kept for 30 days; the token
// itself stays only in sessionStorage (until the tab closes or it expires, at
// most an hour) so the chat server can verify who is writing.
(() => {
  'use strict';

  const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
  const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
  const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
  const USER_KEY = 'z_user';
  const FLOW_KEY = 'z_auth';
  const TOKEN_KEY = 'z_token';
  const SESSION_MS = 30 * 24 * 3600 * 1000;

  const meta = document.querySelector('meta[name="google-client-id"]');
  const clientId = meta ? meta.content.trim() : '';

  const store = {
    get(area, key) {
      try { return JSON.parse(area.getItem(key)); } catch { return null; }
    },
    set(area, key, value) {
      try { area.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
    },
    drop(area, key) {
      try { area.removeItem(key); } catch { /* private mode */ }
    },
  };

  const bytes = (b64url) => Uint8Array.from(
    atob(b64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const json = (b64url) => JSON.parse(new TextDecoder().decode(bytes(b64url)));
  const random = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
    (b) => b.toString(16).padStart(2, '0')).join('');

  async function verify(token, flow) {
    const [head, body, signature] = token.split('.');
    if (!signature) throw new Error('token malformado');
    const header = json(head);
    const claims = json(body);
    if (header.alg !== 'RS256') throw new Error('algoritmo inesperado');
    if (!ISSUERS.includes(claims.iss)) throw new Error('emissor inválido');
    if (claims.aud !== clientId) throw new Error('público inválido');
    if (claims.nonce !== flow.nonce) throw new Error('nonce inválido');
    if (!(claims.exp > Date.now() / 1000) || !claims.sub) throw new Error('token expirado');

    const response = await fetch(JWKS_URL);
    if (!response.ok) throw new Error(`chaves indisponíveis (${response.status})`);
    const jwk = (await response.json()).keys.find((key) => key.kid === header.kid);
    if (!jwk) throw new Error('chave desconhecida');
    const key = await crypto.subtle.importKey('jwk', jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const signed = new TextEncoder().encode(`${head}.${body}`);
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, bytes(signature), signed)) {
      throw new Error('assinatura inválida');
    }
    return claims;
  }

  function signIn() {
    const flow = { state: random(), nonce: random() };
    store.set(sessionStorage, FLOW_KEY, flow);
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: `${location.origin}/`,
      response_type: 'id_token',
      scope: 'openid profile',
      state: flow.state,
      nonce: flow.nonce,
      prompt: 'select_account',
    });
    location.assign(`${AUTH_URL}?${query}`);
  }

  function signOut() {
    store.drop(localStorage, USER_KEY);
    store.drop(sessionStorage, TOKEN_KEY);
    render();
  }

  // The raw ID token, or null when missing or about to expire.
  function currentToken() {
    const saved = store.get(sessionStorage, TOKEN_KEY);
    return saved && currentUser() && saved.until > Date.now() + 30000 ? saved.token : null;
  }

  window.zAuth = { enabled: Boolean(clientId), user: () => currentUser(), token: currentToken, signIn };

  function currentUser() {
    const user = store.get(localStorage, USER_KEY);
    return user && user.until > Date.now() ? user : null;
  }

  function render(failed) {
    const button = document.getElementById('authBtn');
    const user = currentUser();
    if (failed) {
      button.textContent = 'Falha no login. Tentar de novo';
      button.setAttribute('aria-label', 'Falha no login. Tentar entrar com Google de novo');
    } else if (user) {
      const first = user.name.split(' ')[0];
      button.textContent = `Sair, ${first}`;
      button.setAttribute('aria-label', `Sair da conta de ${user.name}`);
    } else {
      button.textContent = 'Entrar com Google';
      button.setAttribute('aria-label', 'Entrar com Google');
    }
  }

  // Returns true when the page was opened by Google's redirect and failed.
  async function finish() {
    const params = new URLSearchParams(location.hash.slice(1));
    if (!params.has('id_token') && !params.has('error')) return false;
    history.replaceState(null, '', location.pathname + location.search);

    const flow = store.get(sessionStorage, FLOW_KEY);
    store.drop(sessionStorage, FLOW_KEY);
    try {
      if (params.has('error')) throw new Error(params.get('error'));
      if (!flow || params.get('state') !== flow.state) throw new Error('state inválido');
      const claims = await verify(params.get('id_token'), flow);
      store.set(sessionStorage, TOKEN_KEY, { token: params.get('id_token'), until: claims.exp * 1000 });
      store.set(localStorage, USER_KEY, {
        sub: claims.sub,
        name: String(claims.name || claims.given_name || 'Leitor'),
        until: Date.now() + SESSION_MS,
      });
      return false;
    } catch (error) {
      console.warn(`Login com Google falhou: ${error.message}`);
      return true;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('authBtn');
    if (!button || !clientId) return;
    button.hidden = false;
    button.addEventListener('click', () => (currentUser() ? signOut() : signIn()));
    render();
    finish().then(render).catch(console.error);
  });
})();
