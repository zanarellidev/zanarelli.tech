// VIP chat client. Needs an account (assets/auth.js) approved by the owner.
// The server asks auth.zanarelli.dev who owns the session token; this file
// only displays.
(() => {
  'use strict';

  const meta = document.querySelector('meta[name="chat-url"]');
  const url = meta ? meta.content.trim() : '';
  const OPEN_KEY = 'z_chat_open';
  const TOKEN_KEY = 'za_session_token';
  const SHOWN = 100;
  const WARN = {
    rate: 'Calma: uma mensagem a cada 2 segundos.',
    quota: 'Limite de mensagens atingido. Tente mais tarde.',
    long: 'Mensagem longa demais (500 caracteres).',
    link: 'Links não são permitidos.',
    content: 'Mensagem não permitida.',
  };
  const $ = (id) => document.getElementById(id);

  let socket = null;
  let ready = false;
  let retries = 0;
  let timer = 0;
  let notice = '';
  let who = '';
  let problem = '';

  const token = () => {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
  };

  const el = (tag, props, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };

  const clock = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

  function line(message) {
    const mine = message.dir === 'in';
    return el('li', { className: mine ? 'mine' : 'owner' },
      el('strong', { textContent: mine ? 'Você' : 'Raphael' }),
      el('time', { textContent: clock(message.ts * 1000) }),
      el('p', { textContent: message.text }));
  }

  function append(nodes) {
    const log = $('chatLog');
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
    log.append(...nodes);
    while (log.children.length > SHOWN) log.firstChild.remove();
    if (stick) log.scrollTop = log.scrollHeight;
  }

  function refresh() {
    let status = notice;
    if (!status) {
      if (!token()) status = 'Entre na sua conta para falar.';
      else if (problem === 'onboarding') status = 'Escolha seu @handle para falar.';
      else if (problem === 'pending') status = 'Aguardando aprovação de Raphael.';
      else if (problem === 'denied') status = 'Acesso não liberado.';
      else if (problem === 'unavailable') status = 'Chat indisponível agora.';
      else if (problem) status = 'Sessão inválida. Entre de novo.';
      else if (!ready) status = 'Conectando…';
      else status = `Falando como ${who}`;
    }
    $('chatStatus').textContent = status;
    $('chatSignIn').hidden = ready || (Boolean(token()) && problem !== 'auth' && problem !== 'onboarding');
    $('chatSignIn').textContent = problem === 'onboarding' ? 'Concluir cadastro' : 'Entrar';
    $('chatInput').disabled = !ready;
    $('chatSend').disabled = !ready;
  }

  // Sends the current session token; the server answers ready or error.
  function authenticate() {
    ready = false;
    problem = '';
    if (socket && socket.readyState === WebSocket.OPEN && token()) {
      socket.send(JSON.stringify({ type: 'auth', token: token() }));
    }
    refresh();
  }

  function say(text) {
    notice = text;
    refresh();
    clearTimeout(say.timer);
    say.timer = setTimeout(() => { notice = ''; refresh(); }, 3000);
  }

  function connect() {
    if (socket) return;
    socket = new WebSocket(url);
    socket.addEventListener('open', () => {
      retries = 0;
      authenticate();
    });
    socket.addEventListener('message', (event) => {
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.type === 'message') {
        append([line(data)]);
      } else if (data.type === 'ready') {
        ready = true;
        problem = '';
        who = `@${data.handle}`;
        $('chatLog').replaceChildren();
        append(data.history.map(line));
        refresh();
      } else if (data.type === 'error') {
        if (['auth', 'onboarding', 'pending', 'denied', 'unavailable'].includes(data.code) && !ready) {
          problem = data.code;
          refresh();
        } else if (data.code === 'pending' || data.code === 'denied') {
          ready = false;
          problem = data.code;
          refresh();
        } else {
          say(WARN[data.code] || 'Não foi possível enviar.');
        }
      }
    });
    socket.addEventListener('close', () => {
      socket = null;
      ready = false;
      refresh();
      if (!$('chat').hidden) timer = setTimeout(connect, Math.min(30000, 1000 * 2 ** retries++));
    });
  }

  function setOpen(open) {
    $('chat').hidden = !open;
    $('chatToggle').setAttribute('aria-expanded', String(open));
    try { sessionStorage.setItem(OPEN_KEY, open ? '1' : ''); } catch { /* private mode */ }
    clearTimeout(timer);
    if (open) {
      connect();
      refresh();
      $('chatInput').focus({ preventScroll: true });
    } else if (socket) {
      socket.close();
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!url) return;
    $('chatToggle').hidden = false;
    $('chatToggle').addEventListener('click', () => setOpen($('chat').hidden));
    $('chatClose').addEventListener('click', () => { setOpen(false); $('chatToggle').focus(); });
    $('chat').addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { setOpen(false); $('chatToggle').focus(); }
    });
    // The account button (assets/auth.js) owns the login and profile dialogs.
    $('chatSignIn').addEventListener('click', () => {
      const account = document.getElementById('authBtn');
      if (account) account.click();
    });
    // Login, logout or a finished profile change the account button: ask again.
    const account = document.getElementById('authBtn');
    if (account) {
      new MutationObserver(() => { if (socket) authenticate(); })
        .observe(account, { childList: true, characterData: true, subtree: true });
    }
    $('chatForm').addEventListener('submit', (event) => {
      event.preventDefault();
      const text = $('chatInput').value.trim();
      if (!text || !ready || !socket) return;
      socket.send(JSON.stringify({ type: 'say', text }));
      $('chatInput').value = '';
    });
    let reopen = '';
    try { reopen = sessionStorage.getItem(OPEN_KEY); } catch { /* private mode */ }
    if (reopen) setOpen(true);
  });
})();
