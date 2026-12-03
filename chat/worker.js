// One public chat room. Anyone may read; only a verified Google account may write,
// and the name shown always comes from the verified token, never from the client.
import { DurableObject } from 'cloudflare:workers';
import { verifyIdToken, cleanText, tooFast, KEEP } from './logic.js';

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/ws') return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
    if (request.headers.get('Origin') !== env.ALLOWED_ORIGIN) return new Response('Forbidden', { status: 403 });
    return env.ROOM.get(env.ROOM.idFromName('main')).fetch(request);
  },
};

const view = ({ id, name, text, ts }) => ({ id, name, text, ts });
const send = (ws, payload) => { try { ws.send(JSON.stringify(payload)); } catch { /* socket gone */ } };

export class Room extends DurableObject {
  lastSent = new Map();

  async fetch() {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    send(server, { type: 'history', messages: (await this.load()).map(view) });
    return new Response(null, { status: 101, webSocket: client });
  }

  async load() {
    return (await this.ctx.storage.get('messages')) || [];
  }

  broadcast(payload) {
    for (const ws of this.ctx.getWebSockets()) send(ws, payload);
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 6000) return ws.close(1009, 'too big');
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    const now = Date.now();

    if (message.type === 'auth') {
      try {
        const user = await verifyIdToken(message.token, { clientId: this.env.CLIENT_ID });
        ws.serializeAttachment(user);
        send(ws, { type: 'ready', name: user.name });
      } catch {
        send(ws, { type: 'error', code: 'auth' });
      }
      return;
    }

    const who = ws.deserializeAttachment();
    if (!who || who.exp <= now) return send(ws, { type: 'error', code: 'auth' });

    if (message.type === 'say') {
      const text = cleanText(message.text);
      if (!text) return;
      if (tooFast(this.lastSent.get(who.sub), now)) return send(ws, { type: 'error', code: 'rate' });
      this.lastSent.set(who.sub, now);
      const entry = { id: crypto.randomUUID(), sub: who.sub, name: who.name, text, ts: now };
      const messages = [...await this.load(), entry].slice(-KEEP);
      await this.ctx.storage.put('messages', messages);
      this.broadcast({ type: 'message', message: view(entry) });
      return;
    }

    if (message.type === 'delete') {
      const admins = String(this.env.ADMIN_SUBS || '').split(',').filter(Boolean);
      if (!admins.includes(who.sub)) return send(ws, { type: 'error', code: 'forbidden' });
      const messages = (await this.load()).filter((entry) => entry.id !== message.id);
      await this.ctx.storage.put('messages', messages);
      this.broadcast({ type: 'deleted', id: message.id });
    }
  }

  webSocketClose(ws) {
    try { ws.close(1000); } catch { /* already closed */ }
  }
}
