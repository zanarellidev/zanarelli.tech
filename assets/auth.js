(() => {
  'use strict';

  const AUTH_API = 'https://auth.zanarelli.dev';
  const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
  const SSO_BROKER_ORIGIN = 'https://zanarelli.tech';
  const ALLOWED_SSO_ORIGINS = new Set(['https://zanarelli.dev', 'https://zanarelli.tech']);
  const TOKEN_KEY = 'za_session_token';
  const FLOW_KEY = 'za_google_flow';

  const meta = document.querySelector('meta[name="google-client-id"]');
  const googleClientId = meta ? meta.content.trim() : '';

  let currentUser = null;
  let checkTimer = null;
  let lastAuthError = '';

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
    node.replaceChildren();
  }

  function createGoogleIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'za-google-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('aria-hidden', 'true');
    const paths = [
      ['#EA4335', 'M12 5.04c1.44 0 2.74.5 3.76 1.47l2.82-2.82C16.87 2.09 14.65 1.2 12 1.2 7.58 1.2 3.76 3.73 1.9 7.42l3.31 2.57C6 7.12 8.75 5.04 12 5.04z'],
      ['#4285F4', 'M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z'],
      ['#FBBC05', 'M5.21 14.01c-.24-.72-.38-1.49-.38-2.28 0-.79.14-1.56.38-2.28L1.9 6.88A10.79 10.79 0 0 0 .8 11.73c0 1.75.42 3.4 1.1 4.85l3.31-2.57z'],
      ['#34A853', 'M12 22.8c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-3.25 0-6-2.08-6.79-4.95L1.9 16.05C3.76 19.74 7.58 22.8 12 22.8z'],
    ];
    for (const [fill, d] of paths) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('fill', fill);
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function createGoogleButton(label, onClick) {
    const btn = el('button', { className: 'za-btn za-btn-google', type: 'button' }, [
      createGoogleIcon(),
      el('span', { text: label }),
    ]);
    btn.addEventListener('click', onClick);
    return btn;
  }

  async function api(path, opts = {}, overrideToken = '') {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    const tok = overrideToken || store.get(localStorage, TOKEN_KEY);
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const res = await fetch(`${AUTH_API}${path}`, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `Erro ${res.status}`);
    return data;
  }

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
      btn.textContent = 'Entrar novamente';
      btn.setAttribute('aria-label', 'Falha no login. Tentar novamente');
    } else if (currentUser) {
      btn.textContent = currentUser.handle ? `@${currentUser.handle}` : 'Concluir cadastro';
      btn.setAttribute('aria-label', currentUser.handle ? `Perfil @${currentUser.handle}` : 'Concluir cadastro');
    } else {
      btn.textContent = 'Entrar';
      btn.setAttribute('aria-label', 'Entrar ou criar conta');
    }
  }

  function startGoogleSignIn(returnOrigin) {
    if (!googleClientId) return;
    const targetOrigin = (returnOrigin && ALLOWED_SSO_ORIGINS.has(returnOrigin)) ? returnOrigin : location.origin;
    if (location.origin !== SSO_BROKER_ORIGIN) {
      location.assign(`${SSO_BROKER_ORIGIN}/?za_sso=${encodeURIComponent(location.origin)}`);
      return;
    }
    const flow = { state: randomHex(), nonce: randomHex(), returnOrigin: targetOrigin };
    store.set(sessionStorage, FLOW_KEY, JSON.stringify(flow));
    const query = new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: `${SSO_BROKER_ORIGIN}/`,
      response_type: 'id_token',
      scope: 'openid email profile',
      state: flow.state,
      nonce: flow.nonce,
      prompt: 'select_account',
    });
    location.assign(`${GOOGLE_AUTH_URL}?${query}`);
  }

  function wireHandleCheck(inputEl, statusEl) {
    inputEl.addEventListener('input', () => {
      clearTimeout(checkTimer);
      checkTimer = setTimeout(async () => {
        const clean = inputEl.value.trim().toLowerCase();
        if (currentUser?.handle && clean === currentUser.handle.toLowerCase()) {
          statusEl.textContent = 'Seu @handle atual.';
          statusEl.className = 'za-msg ok';
          return;
        }
        if (!clean) { statusEl.textContent = ''; statusEl.className = 'za-msg'; return; }
        try {
          const res = await api(`/api/handles/check?handle=${encodeURIComponent(clean)}`);
          if (res.valid && res.available) {
            statusEl.textContent = `@${res.handle} está disponível.`;
            statusEl.className = 'za-msg ok';
          } else {
            statusEl.textContent = res.reason || 'Indisponível.';
            statusEl.className = 'za-msg err';
          }
        } catch {
          statusEl.textContent = 'Erro ao verificar disponibilidade.';
          statusEl.className = 'za-msg err';
        }
      }, 250);
    });
  }

  function buildLoginTab(container) {
    if (googleClientId) {
      container.appendChild(createGoogleButton('Continuar com o Google', () => startGoogleSignIn(location.origin)));
      container.appendChild(el('div', { className: 'za-divider' }, [el('span', { text: 'ou entre com e-mail' })]));
    }

    const emailLbl = el('label', { className: 'za-lbl', for: 'zaEmail', text: 'E-mail' });
    const emailIn = el('input', { className: 'za-input', id: 'zaEmail', type: 'email', required: true, placeholder: 'voce@exemplo.com', autocomplete: 'email' });
    const sendBtn = el('button', { className: 'za-btn za-btn-primary', type: 'submit', text: 'Enviar código de acesso' });
    const reqForm = el('form', { className: 'za-stack' }, [emailLbl, emailIn, sendBtn]);

    const codeLbl = el('label', { className: 'za-lbl', for: 'zaCode', text: 'Código de 6 dígitos' });
    const codeIn = el('input', { className: 'za-input za-mono', id: 'zaCode', type: 'text', inputmode: 'numeric', maxlength: '6', placeholder: '000000', required: true });
    const verBtn = el('button', { className: 'za-btn za-btn-primary', type: 'submit', text: 'Validar e entrar' });
    const verForm = el('form', { className: 'za-stack', hidden: true }, [codeLbl, codeIn, verBtn]);

    const msgEl = el('p', { className: lastAuthError ? 'za-msg err' : 'za-msg', text: lastAuthError || '' });
    lastAuthError = '';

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

    container.appendChild(reqForm);
    container.appendChild(verForm);
    container.appendChild(msgEl);
  }

  function buildRegisterTab(container) {
    if (googleClientId) {
      container.appendChild(createGoogleButton('Cadastrar com o Google', () => startGoogleSignIn(location.origin)));
      container.appendChild(el('div', { className: 'za-divider' }, [el('span', { text: 'ou cadastre-se com e-mail' })]));
    }

    const nameIn = el('input', { className: 'za-input', id: 'zaRegName', type: 'text', required: true, minlength: '2', maxlength: '60', placeholder: 'Seu nome completo', autocomplete: 'name' });
    const hIn = el('input', { className: 'za-input za-mono', id: 'zaRegHandle', type: 'text', required: true, minlength: '3', maxlength: '24', placeholder: 'seunome', autocomplete: 'off' });
    const hStatus = el('p', { className: 'za-msg' });
    wireHandleCheck(hIn, hStatus);

    const bioIn = el('input', { className: 'za-input', id: 'zaRegBio', type: 'text', maxlength: '160', placeholder: 'Ex.: Backend, Cloud, Estudante de Computação' });
    const emailIn = el('input', { className: 'za-input', id: 'zaRegEmail', type: 'email', required: true, placeholder: 'voce@exemplo.com', autocomplete: 'email' });
    const submitBtn = el('button', { className: 'za-btn za-btn-primary', type: 'submit', text: 'Criar conta e enviar código' });

    const regForm = el('form', { className: 'za-stack' }, [
      el('div', {}, [el('label', { className: 'za-lbl', for: 'zaRegName', text: 'Nome completo' }), nameIn]),
      el('div', {}, [
        el('label', { className: 'za-lbl', for: 'zaRegHandle', text: 'Seu @id único' }),
        el('div', { className: 'za-handle-wrap' }, [el('span', { className: 'za-at', text: '@' }), hIn]),
        hStatus,
      ]),
      el('div', {}, [el('label', { className: 'za-lbl', for: 'zaRegBio', text: 'Área ou cargo (opcional)' }), bioIn]),
      el('div', {}, [el('label', { className: 'za-lbl', for: 'zaRegEmail', text: 'E-mail' }), emailIn]),
      submitBtn,
    ]);

    const codeIn = el('input', { className: 'za-input za-mono', id: 'zaRegCode', type: 'text', inputmode: 'numeric', maxlength: '6', placeholder: '000000', required: true });
    const confirmBtn = el('button', { className: 'za-btn za-btn-primary', type: 'submit', text: 'Confirmar código e concluir cadastro' });
    const codeForm = el('form', { className: 'za-stack', hidden: true }, [
      el('label', { className: 'za-lbl', for: 'zaRegCode', text: 'Código de confirmação (6 dígitos)' }),
      codeIn,
      confirmBtn,
    ]);

    const msgEl = el('p', { className: 'za-msg' });

    regForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const handle = hIn.value.trim().toLowerCase();
      const email = emailIn.value.trim();
      submitBtn.disabled = true;
      msgEl.textContent = 'Verificando identificador e enviando código...';
      msgEl.className = 'za-msg';
      try {
        const chk = await api(`/api/handles/check?handle=${encodeURIComponent(handle)}`);
        if (!chk.valid || !chk.available) throw new Error(chk.reason || 'Este @handle não está disponível.');
        await api('/api/otp/request', { method: 'POST', body: JSON.stringify({ email }) });
        msgEl.textContent = `Código enviado para ${email}. Digite-o abaixo para concluir.`;
        msgEl.className = 'za-msg ok';
        codeForm.hidden = false;
        codeIn.focus();
      } catch (err) {
        msgEl.textContent = err.message;
        msgEl.className = 'za-msg err';
      } finally {
        submitBtn.disabled = false;
      }
    });

    codeForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = emailIn.value.trim();
      const code = codeIn.value.trim();
      confirmBtn.disabled = true;
      msgEl.textContent = 'Validando código e criando seu perfil...';
      msgEl.className = 'za-msg';
      try {
        const res = await api('/api/otp/verify', { method: 'POST', body: JSON.stringify({ email, code }) });
        store.set(localStorage, TOKEN_KEY, res.token);
        const prof = await api('/api/profile', {
          method: 'POST',
          body: JSON.stringify({
            handle: hIn.value.trim().toLowerCase(),
            display_name: nameIn.value.trim(),
            bio: bioIn.value.trim(),
          }),
        });
        currentUser = prof.user;
        renderButton(false);
        msgEl.textContent = `Bem-vindo, @${currentUser.handle}!`;
        msgEl.className = 'za-msg ok';
        setTimeout(closeModal, 600);
      } catch (err) {
        msgEl.textContent = err.message;
        msgEl.className = 'za-msg err';
      } finally {
        confirmBtn.disabled = false;
      }
    });

    container.appendChild(regForm);
    container.appendChild(codeForm);
    container.appendChild(msgEl);
  }

  function openAuthModal(initialTab = 'login') {
    let activeTab = initialTab === 'register' ? 'register' : 'login';
    titleEl.textContent = activeTab === 'register' ? 'Criar sua conta' : 'Entrar na conta';
    clearNode(bodyEl);

    const loginTabBtn = el('button', { type: 'button', role: 'tab', text: 'Entrar', 'aria-selected': String(activeTab === 'login') });
    const regTabBtn = el('button', { type: 'button', role: 'tab', text: 'Criar conta', 'aria-selected': String(activeTab === 'register') });
    const tabBar = el('div', { className: 'za-tabs', role: 'tablist' }, [loginTabBtn, regTabBtn]);
    const panel = el('div', { className: 'za-stack' });

    function switchTab(next) {
      activeTab = next;
      titleEl.textContent = activeTab === 'register' ? 'Criar sua conta' : 'Entrar na conta';
      loginTabBtn.setAttribute('aria-selected', String(activeTab === 'login'));
      regTabBtn.setAttribute('aria-selected', String(activeTab === 'register'));
      clearNode(panel);
      if (activeTab === 'register') buildRegisterTab(panel);
      else buildLoginTab(panel);
    }

    loginTabBtn.addEventListener('click', () => switchTab('login'));
    regTabBtn.addEventListener('click', () => switchTab('register'));

    bodyEl.appendChild(tabBar);
    bodyEl.appendChild(panel);
    if (activeTab === 'register') buildRegisterTab(panel);
    else buildLoginTab(panel);
    backdrop.hidden = false;
  }

  function openProfileModal() {
    if (!currentUser) return openAuthModal('login');
    const isNew = Boolean(currentUser.needs_onboarding);
    titleEl.textContent = isNew ? 'Concluir cadastro' : 'Seu perfil';
    clearNode(bodyEl);

    const form = el('form', { className: 'za-stack' });
    if (isNew) {
      form.appendChild(el('p', {
        className: 'za-note',
        text: 'Falta só confirmar seu nome e escolher seu @handle único válido em zanarelli.dev e zanarelli.tech.',
      }));
    }

    const hIn = el('input', {
      className: 'za-input za-mono',
      id: 'zaHandle',
      type: 'text',
      required: true,
      minlength: '3',
      maxlength: '24',
      value: currentUser.handle || '',
      placeholder: 'seunome',
      autocomplete: 'off',
    });
    const hStatus = el('p', { className: 'za-msg' });
    wireHandleCheck(hIn, hStatus);

    const nIn = el('input', {
      className: 'za-input',
      id: 'zaName',
      type: 'text',
      required: true,
      minlength: '2',
      maxlength: '60',
      value: currentUser.display_name || '',
      placeholder: 'Seu nome completo',
    });

    const bIn = el('input', {
      className: 'za-input',
      id: 'zaBio',
      type: 'text',
      maxlength: '160',
      value: currentUser.bio || '',
      placeholder: 'Ex.: Engenheiro de Software, Cloud, Estudante',
    });

    const mailNote = el('p', { className: 'za-note', text: `E-mail verificado: ${currentUser.email}` });
    const saveBtn = el('button', { className: 'za-btn za-btn-primary', type: 'submit', text: isNew ? 'Concluir cadastro' : 'Salvar alterações' });
    const outBtn = el('button', { className: 'za-btn', type: 'button', text: 'Sair' });
    const msgEl = el('p', { className: 'za-msg' });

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

    form.appendChild(el('div', {}, [
      el('label', { className: 'za-lbl', for: 'zaHandle', text: 'Identificador único (@handle)' }),
      el('div', { className: 'za-handle-wrap' }, [el('span', { className: 'za-at', text: '@' }), hIn]),
      hStatus,
    ]));
    form.appendChild(el('div', {}, [el('label', { className: 'za-lbl', for: 'zaName', text: 'Nome completo' }), nIn]));
    form.appendChild(el('div', {}, [el('label', { className: 'za-lbl', for: 'zaBio', text: 'Área ou cargo (opcional)' }), bIn]));
    form.appendChild(mailNote);
    form.appendChild(el('div', { className: 'za-actions' }, [saveBtn, outBtn]));
    form.appendChild(msgEl);
    bodyEl.appendChild(form);
    backdrop.hidden = false;
  }

  function maybeBrokerRedirect() {
    if (location.origin !== SSO_BROKER_ORIGIN) return false;
    const reqSso = new URLSearchParams(location.search).get('za_sso');
    if (!reqSso || !ALLOWED_SSO_ORIGINS.has(reqSso)) return false;
    history.replaceState(null, '', location.pathname);
    startGoogleSignIn(reqSso);
    return true;
  }

  async function exchangeAuthCode(code) {
    history.replaceState(null, '', location.pathname + location.search);
    try {
      const res = await api('/api/session/exchange', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      store.set(localStorage, TOKEN_KEY, res.token);
      currentUser = res.user;
      renderButton(false);
      if (currentUser.needs_onboarding) openProfileModal();
      return 'ok';
    } catch (err) {
      lastAuthError = err.message || 'Sessão expirada ao retornar do Google.';
      return 'failed';
    }
  }

  function readSavedFlow() {
    const rawFlow = store.get(sessionStorage, FLOW_KEY);
    store.drop(sessionStorage, FLOW_KEY);
    try { return JSON.parse(rawFlow); } catch { return null; }
  }

  async function verifyGoogleCallback(params) {
    history.replaceState(null, '', location.pathname + location.search);
    const flow = readSavedFlow();
    const returnOrigin = (flow?.returnOrigin && ALLOWED_SSO_ORIGINS.has(flow.returnOrigin))
      ? flow.returnOrigin
      : location.origin;

    try {
      if (params.has('error')) throw new Error(params.get('error'));
      if (params.get('state') !== flow?.state) throw new Error('Estado de autenticação inválido');
      const res = await api('/api/oauth/google/verify', {
        method: 'POST',
        body: JSON.stringify({ id_token: params.get('id_token'), nonce: flow.nonce }),
      });

      if (returnOrigin !== location.origin) {
        const handoff = await api('/api/session/handoff', { method: 'POST' }, res.token);
        location.assign(`${returnOrigin}/#auth_code=${encodeURIComponent(handoff.code)}`);
        return 'redirecting';
      }

      store.set(localStorage, TOKEN_KEY, res.token);
      currentUser = res.user;
      renderButton(false);
      if (currentUser.needs_onboarding) openProfileModal();
      return 'ok';
    } catch (err) {
      if (returnOrigin !== location.origin) {
        location.assign(`${returnOrigin}/#auth_error=${encodeURIComponent(err.message || 'Falha no login Google')}`);
        return 'redirecting';
      }
      lastAuthError = err.message || 'Login Google falhou.';
      return 'failed';
    }
  }

  async function handleCallbacks() {
    if (maybeBrokerRedirect()) return 'redirecting';
    const params = new URLSearchParams(location.hash.slice(1));
    if (params.has('auth_code')) return exchangeAuthCode(params.get('auth_code'));
    if (params.has('auth_error')) {
      lastAuthError = params.get('auth_error') || 'Falha na autenticação Google.';
      history.replaceState(null, '', location.pathname + location.search);
      return 'failed';
    }
    if (!params.has('id_token') && !params.has('error')) return 'none';
    return verifyGoogleCallback(params);
  }

  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-open-auth]');
    if (!trigger) return;
    if (currentUser) openProfileModal();
    else openAuthModal(trigger.dataset.openAuth === 'register' ? 'register' : 'login');
  });

  document.addEventListener('DOMContentLoaded', async () => {
    document.body.appendChild(backdrop);
    const btn = document.getElementById('authBtn');
    if (btn) {
      btn.addEventListener('click', () => (currentUser ? openProfileModal() : openAuthModal('login')));
    }
    renderButton(false);

    const state = await handleCallbacks();
    if (state === 'redirecting') return;
    if (state === 'failed') {
      renderButton(true);
      openAuthModal('login');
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
