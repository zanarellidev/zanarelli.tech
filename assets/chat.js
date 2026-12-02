// Live chat client. Anyone can read; writing needs a Google sign-in (assets/auth.js).
// The server verifies the ID token and picks the name; this file only displays.
(() => {
  'use strict';

  const meta = document.querySelector('meta[name="chat-url"]');
  const url = meta ? meta.content.trim() : '';
  const OPEN_KEY = 'z_chat_open';
  const SHOWN = 100;
  const $ = (id) => document.getElementById(id);

  let socket = null;
  let ready = false;
  let retries = 0;
  let timer = 0;
  let notice = '';

  const el = (tag, props, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };

  const clock = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

  function line(message) {
    const item = el('li', {},
      el('strong', { textContent: message.name }),
      el('time', { textContent: clock(message.ts) }),
      el('p', { textContent: message.text }));
    item.dataset.id = message.id;
    return item;
  }

  function append(nodes) {
    const log = $('chatLog');
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
    log.append(...nodes);
    while (log.children.length > SHOWN) log.firstChild.remove();
    if (stick) log.scrollTop = log.scrollHeight;
  }

  function refresh() {
    const auth = window.zAuth;
    const user = auth && auth.user();
    const needsLogin = !auth || !auth.enabled || !user || !auth.token();
    let status = notice;
    if (!status) {
      if (!auth || !auth.enabled) status = 'Login indisponível.';
      else if (!user) status = 'Entre com Google para falar.';
      else if (!auth.token()) status = 'Sessão expirada. Entre de novo para falar.';
      else if (!ready) status = 'Conectando…';
      else status = `Falando como ${user.name}`;
    }
    $('chatStatus').textContent = status;
    $('chatSignIn').hidden = !(auth && auth.enabled && needsLogin);
    $('chatInput').disabled = !ready;
    $('chatSend').disabled = !ready;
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
      const token = window.zAuth && window.zAuth.token();
      if (token) socket.send(JSON.stringify({ type: 'auth', token }));
      refresh();
    });
    socket.addEventListener('message', (event) => {
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.type === 'history') {
        $('chatLog').replaceChildren();
        append(data.messages.map(line));
      } else if (data.type === 'message') {
        append([line(data.message)]);
      } else if (data.type === 'deleted') {
        for (const item of $('chatLog').children) if (item.dataset.id === data.id) item.remove();
      } else if (data.type === 'ready') {
        ready = true;
        refresh();
      } else if (data.type === 'error') {
        if (data.code === 'auth') ready = false;
        say({ auth: 'Sessão inválida. Entre de novo.', rate: 'Calma: uma mensagem a cada 2 segundos.' }[data.code]
          || 'Não foi possível enviar.');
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
    $('chatSignIn').addEventListener('click', () => window.zAuth.signIn());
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
