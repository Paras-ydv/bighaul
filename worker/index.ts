import { DurableObject } from 'cloudflare:workers';

// A room introduces one sender ("host") to the people receiving ("guests") and,
// when their networks refuse a direct connection, passes encrypted frames
// between them. It never writes anything to storage.
//
// Text messages are between a browser and the room. Binary frames are between
// browsers: [u32 guest id][payload the room cannot read].

const MAX_GUESTS = 16;
const MAX_FRAME = 2 * 1024 ** 2;

interface Tag {
  id: number;
} // 0 is the host

const toHex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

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
      server.serializeAttachment({ id: 0 } satisfies Tag);
      for (const g of guests) {
        send(g, { t: 'host', on: true });
        send(server, { t: 'join', id: (g.deserializeAttachment() as Tag).id });
      }
    } else {
      if (guests.length >= MAX_GUESTS) return new Response('Room is full', { status: 503 });
      const id = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
      this.ctx.acceptWebSocket(server, ['guest', `g${id}`]);
      server.serializeAttachment({ id } satisfies Tag);
      const host = this.host();
      send(server, { t: 'host', on: !!host });
      if (host) send(host, { t: 'join', id });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, frame: string | ArrayBuffer) {
    if (typeof frame === 'string') return;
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

function trySend(ws: WebSocket, data: string | ArrayBuffer) {
  try {
    ws.send(data);
  } catch {
    /* it is closing; webSocketClose follows */
  }
}
const send = (ws: WebSocket, message: unknown) => trySend(ws, JSON.stringify(message));

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const room = url.pathname.match(/^\/ws\/([0-9a-f]{32})$/)?.[1];
    if (!room || req.headers.get('upgrade') !== 'websocket') return new Response('Not found', { status: 404 });
    if (req.headers.get('origin') !== url.origin) return new Response('Forbidden', { status: 403 });
    const { success } = await env.LIMITER.limit({ key: req.headers.get('cf-connecting-ip') ?? 'local' });
    if (!success) return new Response('Too many connections', { status: 429 });

    // The room's name is the hash of the host's token, so the host can be
    // recognised without the server remembering anything.
    const token = url.searchParams.get('token');
    if (token !== null) {
      const hash = toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
      if (hash.slice(0, 32) !== room) return new Response('Forbidden', { status: 403 });
    }
    return env.ROOM.get(env.ROOM.idFromName(room)).fetch(req);
  },
} satisfies ExportedHandler<Env>;
