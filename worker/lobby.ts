import { DurableObject } from 'cloudflare:workers';
import { send } from './send.ts';

// Introduces devices that share an internet connection and have chosen to be
// seen. It passes on names, public keys and sealed notes, and stores nothing.

const MAX_DEVICES = 40;
const MAX_NOTE = 4096;

interface Seen {
  id: number;
  name: string;
  kind: string;
  key: string;
}

export class Lobby extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch() {
    if (this.ctx.getWebSockets().length >= MAX_DEVICES) return new Response('Too many devices', { status: 503 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, frame: string | ArrayBuffer) {
    if (typeof frame !== 'string' || frame.length > MAX_NOTE) return;
    let m;
    try {
      m = JSON.parse(frame);
    } catch {
      return;
    }
    const me = ws.deserializeAttachment() as Seen | null;
    const short = (x: unknown, n: number) => String(x ?? '').slice(0, n);
    if (m?.t === 'me' && me) {
      ws.serializeAttachment({ ...me, name: short(m.name, 40) }); // a new name, still the same device
      this.announce();
    } else if (m?.t === 'me') {
      const id = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
      ws.serializeAttachment({ id, name: short(m.name, 40), kind: short(m.kind, 20), key: short(m.key, 120) });
      this.announce();
    } else if (m?.t === 'to' && me && typeof m.box === 'string') {
      const to = this.ctx.getWebSockets().find((x) => (x.deserializeAttachment() as Seen | null)?.id === m.id);
      if (to) send(to, { t: 'from', id: me.id, box: m.box });
    }
  }
  webSocketClose(ws: WebSocket) {
    this.announce(ws);
  }
  webSocketError(ws: WebSocket) {
    this.announce(ws);
  }

  private announce(gone?: WebSocket) {
    const here = this.ctx
      .getWebSockets()
      .filter((x) => x !== gone && x.readyState === WebSocket.OPEN)
      .map((ws) => ({ ws, seen: ws.deserializeAttachment() as Seen | null }))
      .filter((x) => x.seen);
    const list = here.map((x) => x.seen);
    for (const { ws, seen } of here) send(ws, { t: 'devices', you: seen!.id, list });
  }
}
