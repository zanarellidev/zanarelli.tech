(() => {
  'use strict';

  const AUTH_API = 'https://auth.zanarelli.dev';
  const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
  const TOKEN_KEY = 'za_session_token';
  const FLOW_KEY = 'za_google_flow';

  const meta = document.querySelector('meta[name="google-client-id"]');
  const googleClientId = meta ? meta.content.trim() : '';

  let currentUser = null;
  let checkTimer = null;

  const store = {
    get(area, key) {
      try { return area.getItem(key); } catch { return null; }
    },
    set(area, key, val) {
      try { area.setItem(key, val); } catch { /* private mode */ }
    },
    drop(area, key) {
      try { area.removeItem(key); } catch { /* private mode */ }
    },
  };

  const randomHex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
    (b) => b.toString(16).padStart(2, '0')).join('');

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'text') node.textContent = v;
      else if (k === 'className') node.className = v;
      else if (v === true) node.setAttribute(k, '');
      else node.setAttribute(k, String(v));
    }
    for (const child of children) {
      if (child) node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  async function api(path, opts = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    const tok = store.get(localStorage, TOKEN_KEY);
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const res = await fetch(`${AUTH_API}${path}`, Object.assign({}, opts, { headers }));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `Erro ${res.status}`);
    return data;
  }

  // Build modal once using DOM APIs (Trusted Types safe: zero innerHTML)
  const backdrop = el('div', { className: 'za-backdrop', hidden: true });
  const modal = el('div', { className: 'za-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'zaTitle' });
  const head = el('div', { className: 'za-modal-head' });
  const titleEl = el('h2', { id: 'zaTitle', text: 'Conta' });
  const closeBtn = el('button', { className: 'za-close', type: 'button', 'aria-label': 'Fechar', text: '\u00d7' });
  const bodyEl = el('div', { className: 'za-modal-body' });

  head.appendChild(titleEl);
  head.appendChild(closeBtn);
  modal.appendChild(head);
  modal.appendChild(bodyEl);
  backdrop.appendChild(modal);

  const closeModal = () => { backdrop.hidden = true; };
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
  closeBtn.addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !backdrop.hidden) closeModal(); });

  function renderButton(failed) {
    const btn = document.getElementById('authBtn');
    if (!btn) return;
    btn.hidden = false;
    if (failed) {
      btn.textContent = 'Falha no login';
      btn.setAttribute('aria-label', 'Falha no login. Tentar novamente');
    } else if (currentUser) {
      btn.textContent = currentUser.handle ? `@${currentUser.handle}` : 'Concluir cadastro';
      btn.setAttribute('aria-label', currentUser.handle ? `Perfil @${currentUser.handle}` : 'Concluir cadastro');
    } else {
      btn.textContent = 'Entrar';
      btn.setAttribute('aria-label', 'Entrar ou criar conta');
    }
  }

  function startGoogleSignIn() {
    const flow = { state: randomHex(), nonce: randomHex() };
    store.set(sessionStorage, FLOW_KEY, JSON.stringify(flow));
    const query = new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: `${location.origin}/`,
      response_type: 'id_token',
      scope: 'openid email profile',
      state: flow.state,
      nonce: flow.nonce,
      prompt: 'select_account',
    });
    location.assign(`${GOOGLE_AUTH_URL}?${query}`);
  }

  function openAuthModal() {
    titleEl.textContent = 'Entrar ou criar conta';
    clearNode(bodyEl);

    const wrap = el('div', { className: 'za-stack' });

    if (googleClientId) {
      const gBtn = el('button', { className: 'za-btn za-btn-google', type: 'button', text: 'Continuar com Google (OpenID)' });
      gBtn.addEventListener('click', startGoogleSignIn);
      wrap.appendChild(gBtn);

      const div = el('div', { className: 'za-divider' }, [el('span', { text: 'ou por e-mail' })]);
      wrap.appendChild(div);
    }

    const emailLbl = el('label', { className: 'za-lbl', for: 'zaEmail', text: 'E-mail' });
    const emailIn = el('input', { className: 'za-input', id: 'zaEmail', type: 'email', required: true, placeholder: 'voce@exemplo.com', autocomplete: 'email' });
    const sendBtn = el('button', { className: 'za-btn za-btn-primary', type: 'submit', text: 'Enviar código de acesso' });
    const reqForm = el('form', { className: 'za-stack' }, [emailLbl, emailIn, sendBtn]);

    const codeLbl = el('label', { className: 'za-lbl', for: 'zaCode', text: 'Código de 6 dígitos' });
    const codeIn = el('input', { className: 'za-input za-mono', id: 'zaCode', type: 'text', inputmode: 'numeric', maxlength: '6', placeholder: '000000', required: true });
    const verBtn = el('button', { className: 'za-btn za-btn-primary', type: 'submit', text: 'Validar e entrar' });
    const verForm = el('form', { className: 'za-stack', hidden: true }, [codeLbl, codeIn, verBtn]);

    const msgEl = el('p', { className: 'za-msg' });

    reqForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = emailIn.value.trim();
      sendBtn.disabled = true;
      msgEl.textContent = 'Enviando código...';
      msgEl.className = 'za-msg';
      try {
        await api('/api/otp/request', { method: 'POST', body: JSON.stringify({ email }) });
        msgEl.textContent = `Código enviado para ${email}.`;
        msgEl.className = 'za-msg ok';
        verForm.hidden = false;
        codeIn.focus();
      } catch (err) {
        msgEl.textContent = err.message;
        msgEl.className = 'za-msg err';
      } finally {
        sendBtn.disabled = false;
      }
    });

    verForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = emailIn.value.trim();
      const code = codeIn.value.trim();
      verBtn.disabled = true;
      msgEl.textContent = 'Validando...';
      msgEl.className = 'za-msg';
      try {
        const res = await api('/api/otp/verify', { method: 'POST', body: JSON.stringify({ email, code }) });
        store.set(localStorage, TOKEN_KEY, res.token);
        currentUser = res.user;
        renderButton(false);
        if (currentUser.needs_onboarding) openProfileModal();
        else closeModal();
      } catch (err) {
        msgEl.textContent = err.message;
        msgEl.className = 'za-msg err';
      } finally {
        verBtn.disabled = false;
      }
    });

    wrap.appendChild(reqForm);
    wrap.appendChild(verForm);
    wrap.appendChild(msgEl);
    bodyEl.appendChild(wrap);
    backdrop.hidden = false;
  }

  function openProfileModal() {
    if (!currentUser) return openAuthModal();
    const isNew = Boolean(currentUser.needs_onboarding);
    titleEl.textContent = isNew ? 'Escolha seu @id único' : 'Perfil da conta';
    clearNode(bodyEl);

    const form = el('form', { className: 'za-stack' });
    if (isNew) {
      form.appendChild(el('p', {
        className: 'za-note',
        text: 'Escolha um identificador único (@handle) válido nos portais zanarelli.tech e zanarelli.dev.',
      }));
    }

    const hLbl = el('label', { className: 'za-lbl', for: 'zaHandle', text: 'Identificador único (@handle)' });
    const hIn = el('input', {
      className: 'za-input za-mono',
      id: 'zaHandle',
      type: 'text',
      required: true,
      minlength: '3',
      maxlength: '24',
      value: currentUser.handle || '',
      placeholder: 'raphael',
      autocomplete: 'off',
    });
    const hWrap = el('div', { className: 'za-handle-wrap' }, [el('span', { className: 'za-at', text: '@' }), hIn]);
    const hStatus = el('p', { className: 'za-msg' });
    const hGroup = el('div', {}, [hLbl, hWrap, hStatus]);

    const nLbl = el('label', { className: 'za-lbl', for: 'zaName', text: 'Nome de exibição' });
    const nIn = el('input', {
      className: 'za-input',
      id: 'zaName',
      type: 'text',
      required: true,
      minlength: '2',
      maxlength: '60',
      value: currentUser.display_name || '',
      placeholder: 'Raphael Zanarelli',
    });
    const nGroup = el('div', {}, [nLbl, nIn]);

    const bLbl = el('label', { className: 'za-lbl', for: 'zaBio', text: 'Bio / Cargo (opcional)' });
    const bIn = el('input', {
      className: 'za-input',
      id: 'zaBio',
      type: 'text',
      maxlength: '160',
      value: currentUser.bio || '',
      placeholder: 'Staff Software Engineer',
    });
    const bGroup = el('div', {}, [bLbl, bIn]);

    const mailNote = el('p', { className: 'za-note', text: `E-mail verificado: ${currentUser.email}` });
    const saveBtn = el('button', { className: 'za-btn za-btn-primary', type: 'submit', text: 'Salvar perfil' });
    const outBtn = el('button', { className: 'za-btn', type: 'button', text: 'Sair' });
    const actions = el('div', { className: 'za-actions' }, [saveBtn, outBtn]);
    const msgEl = el('p', { className: 'za-msg' });

    hIn.addEventListener('input', () => {
      clearTimeout(checkTimer);
      checkTimer = setTimeout(async () => {
        const clean = hIn.value.trim().toLowerCase();
        if (currentUser.handle && clean === currentUser.handle.toLowerCase()) {
          hStatus.textContent = 'Seu @handle atual.';
          hStatus.className = 'za-msg ok';
          return;
        }
        if (!clean) { hStatus.textContent = ''; return; }
        try {
          const res = await api(`/api/handles/check?handle=${encodeURIComponent(clean)}`);
          if (res.valid && res.available) {
            hStatus.textContent = `@${res.handle} está disponível.`;
            hStatus.className = 'za-msg ok';
          } else {
            hStatus.textContent = res.reason || 'Indisponível.';
            hStatus.className = 'za-msg err';
          }
        } catch {
          hStatus.textContent = 'Erro ao verificar disponibilidade.';
          hStatus.className = 'za-msg err';
        }
      }, 250);
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      saveBtn.disabled = true;
      msgEl.textContent = 'Salvando...';
      msgEl.className = 'za-msg';
      try {
        const res = await api('/api/profile', {
          method: 'POST',
          body: JSON.stringify({
            handle: hIn.value.trim().toLowerCase(),
            display_name: nIn.value.trim(),
            bio: bIn.value.trim(),
          }),
        });
        currentUser = res.user;
        renderButton(false);
        msgEl.textContent = 'Perfil salvo.';
        msgEl.className = 'za-msg ok';
        setTimeout(closeModal, 500);
      } catch (err) {
        msgEl.textContent = err.message;
        msgEl.className = 'za-msg err';
      } finally {
        saveBtn.disabled = false;
      }
    });

    outBtn.addEventListener('click', async () => {
      try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
      store.drop(localStorage, TOKEN_KEY);
      currentUser = null;
      renderButton(false);
      closeModal();
    });

    form.appendChild(hGroup);
    form.appendChild(nGroup);
    form.appendChild(bGroup);
    form.appendChild(mailNote);
    form.appendChild(actions);
    form.appendChild(msgEl);
    bodyEl.appendChild(form);
    backdrop.hidden = false;
  }

  async function finishGoogleCallback() {
    const params = new URLSearchParams(location.hash.slice(1));
    if (!params.has('id_token') && !params.has('error')) return false;
    history.replaceState(null, '', location.pathname + location.search);

    const rawFlow = store.get(sessionStorage, FLOW_KEY);
    store.drop(sessionStorage, FLOW_KEY);
    let flow = null;
    try { flow = JSON.parse(rawFlow); } catch { flow = null; }

    try {
      if (params.has('error')) throw new Error(params.get('error'));
      if (!flow || params.get('state') !== flow.state) throw new Error('state inválido');
      const res = await api('/api/oauth/google/verify', {
        method: 'POST',
        body: JSON.stringify({ id_token: params.get('id_token'), nonce: flow.nonce }),
      });
      store.set(localStorage, TOKEN_KEY, res.token);
      currentUser = res.user;
      renderButton(false);
      if (currentUser.needs_onboarding) openProfileModal();
      return false;
    } catch (err) {
      console.warn(`Login Google falhou: ${err.message}`);
      return true;
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    document.body.appendChild(backdrop);
    const btn = document.getElementById('authBtn');
    if (!btn) return;
    btn.addEventListener('click', () => (currentUser ? openProfileModal() : openAuthModal()));
    renderButton(false);

    const failed = await finishGoogleCallback();
    if (failed) {
      renderButton(true);
      return;
    }
    if (!currentUser && store.get(localStorage, TOKEN_KEY)) {
      try {
        const res = await api('/api/me');
        currentUser = res.user;
        renderButton(false);
        if (currentUser.needs_onboarding) openProfileModal();
      } catch {
        store.drop(localStorage, TOKEN_KEY);
        currentUser = null;
        renderButton(false);
      }
    }
  });
})();
