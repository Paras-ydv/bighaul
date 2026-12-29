import { DurableObject } from 'cloudflare:workers';
import { counter } from './counter.ts';
import { send, trySend } from './send.ts';

// A room introduces one sender ("host") to the people receiving ("guests") and,
// when their networks refuse a direct connection, passes encrypted frames
// between them. It never writes anything to storage.
//
// Text messages are between a browser and the room. Binary frames are between
// browsers: [u32 guest id][payload the room cannot read].

const MAX_GUESTS = 16;
const MAX_FRAME = 2 * 1024 ** 2;

interface Tag {
  id: number; // 0 is the host
  since: number;
}

// Browsers report what they received, so the total can only ever be an estimate.
// These limits stop one connection from inventing a silly number.
const FASTEST = 250e6; // bytes a second
const LARGEST = 200e9;

export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered by the runtime without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private host() {
    return this.ctx.getWebSockets('host').find((ws) => ws.readyState === WebSocket.OPEN);
  }

  async fetch(req: Request) {
    const isHost = new URL(req.url).searchParams.has('token');
    const guests = this.ctx.getWebSockets('guest');
    const { 0: client, 1: server } = new WebSocketPair();

    if (isHost) {
      for (const old of this.ctx.getWebSockets('host')) old.close(4001, 'replaced');
      this.ctx.acceptWebSocket(server, ['host']);
      server.serializeAttachment({ id: 0, since: Date.now() } satisfies Tag);
      for (const g of guests) {
        send(g, { t: 'host', on: true });
        send(server, { t: 'join', id: (g.deserializeAttachment() as Tag).id });
      }
    } else {
      if (guests.length >= MAX_GUESTS) return new Response('Room is full', { status: 503 });
      const id = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
      this.ctx.acceptWebSocket(server, ['guest', `g${id}`]);
      server.serializeAttachment({ id, since: Date.now() } satisfies Tag);
      const host = this.host();
      send(server, { t: 'host', on: !!host });
      if (host) send(host, { t: 'join', id });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, frame: string | ArrayBuffer) {
    if (typeof frame === 'string') return this.hauled(ws, frame);
    if (frame.byteLength < 5 || frame.byteLength > MAX_FRAME) return ws.close(1009, 'bad frame');
    const { id } = ws.deserializeAttachment() as Tag;
    const head = new DataView(frame);
    if (id === 0) {
      const [guest] = this.ctx.getWebSockets(`g${head.getUint32(0)}`);
      if (guest) trySend(guest, frame);
    } else {
      head.setUint32(0, id); // guests cannot speak for each other
      const host = this.host();
      if (host) trySend(host, frame);
    }
  }

  /** A guest finished. Counted once for each connection. */
  private async hauled(ws: WebSocket, frame: string) {
    const tag = ws.deserializeAttachment() as Tag;
    if (!tag.id || !tag.since || frame.length > 200) return;
    let bytes = 0;
    try {
      const m = JSON.parse(frame);
      if (m?.t === 'hauled' && Number.isSafeInteger(m.bytes)) bytes = m.bytes;
    } catch {
      /* not for us */
    }
    if (bytes <= 0) return;
    const most = Math.min(LARGEST, ((Date.now() - tag.since) / 1000) * FASTEST);
    ws.serializeAttachment({ ...tag, since: 0 } satisfies Tag);
    await counter(this.env).add(Math.round(Math.min(bytes, most)));
  }

  webSocketClose(ws: WebSocket) {
    this.left(ws);
  }
  webSocketError(ws: WebSocket) {
    this.left(ws);
  }

  private left(ws: WebSocket) {
    const { id } = ws.deserializeAttachment() as Tag;
    const host = this.ctx.getWebSockets('host').find((h) => h !== ws && h.readyState === WebSocket.OPEN);
    if (id) {
      if (host) send(host, { t: 'leave', id });
    } else if (!host) {
      for (const g of this.ctx.getWebSockets('guest')) send(g, { t: 'host', on: false });
    }
  }
}
