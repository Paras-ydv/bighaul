import { join } from './crypto.ts';

type Bytes = Uint8Array<ArrayBuffer>;
export const enum Frame {
  Hello = 1,
  Proof,
  Ok,
  Wrong,
  Sealed,
  Restart,
}
export interface Device {
  id: number;
  name: string;
  kind: string;
  key: string;
}
export type RoomEvent =
  | { t: 'join' | 'leave'; id: number }
  | { t: 'host'; on: boolean }
  | { t: 'devices'; you: number; list: Device[] }
  | { t: 'from'; id: number; box: string };

/** Self-healing WebSocket to the room. */
export class RoomSocket {
  onevent: (e: RoomEvent) => void = () => {};
  onframe: (peer: number, type: Frame, payload: Bytes) => void = () => {};
  onstate: (online: boolean, replaced?: boolean) => void = () => {};
  private ws?: WebSocket;
  private tries = 0;
  private closed = false;
  private alive = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private beat = setInterval(() => this.heartbeat(), 20_000);
  private wake = () => {
    if (this.retry) this.connect();
  };

  // A page that is left may be kept frozen with its connection open, and would seem to be here still.
  // If it is shown again, the usual retry reconnects it.
  private leave = () => this.ws?.close(1000);

  constructor(
    private room: string,
    private token?: string,
  ) {
    addEventListener('online', this.wake);
    addEventListener('pagehide', this.leave);
    this.connect();
  }

  private connect() {
    clearTimeout(this.retry);
    this.retry = undefined;
    const url = new URL(`/ws/${this.room}`, location.href);
    url.protocol = url.protocol.replace('http', 'ws');
    if (this.token) url.searchParams.set('token', this.token);
    const ws = (this.ws = new WebSocket(url));
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      this.tries = 0;
      this.alive = Date.now();
      this.onstate(true);
    };
    ws.onmessage = ({ data }) => {
      this.alive = Date.now();
      if (data === 'pong') return;
      if (typeof data === 'string') return this.onevent(JSON.parse(data));
      this.onframe(new DataView(data).getUint32(0), new Uint8Array(data)[4], new Uint8Array(data, 5));
    };
    ws.onclose = (e) => {
      if (this.closed || this.ws !== ws) return;
      this.onstate(false, e.code === 4001);
      if (e.code === 4001) return this.close();
      this.retry = setTimeout(
        () => this.connect(),
        Math.min(15_000, 500 * 2 ** this.tries++) * (0.7 + Math.random() * 0.6),
      );
    };
  }

  private heartbeat() {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    if (Date.now() - this.alive > 50_000) {
      const dead = this.ws;
      dead.onclose?.(new CloseEvent('close', { code: 1006 }));
      dead.onclose = dead.onmessage = null;
      dead.close();
    } else this.ws.send('ping');
  }

  send(peer: number, type: Frame, payload: Uint8Array = new Uint8Array()) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const head = new Uint8Array(5);
    new DataView(head.buffer).setUint32(0, peer);
    head[4] = type;
    this.ws.send(join(head, payload));
  }

  /** Says something to the room itself, which can read it. */
  tell(message: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  close() {
    this.closed = true;
    clearInterval(this.beat);
    clearTimeout(this.retry);
    removeEventListener('online', this.wake);
    removeEventListener('pagehide', this.leave);
    this.ws?.close(1000);
  }
}
