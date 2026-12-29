import { inflate } from './pack.ts';
import { join, type Sealer } from './crypto.ts';
import { Frame, type RoomSocket } from './room.ts';

type Bytes = Uint8Array<ArrayBuffer>;
export interface Item {
  name: string;
  size: number;
  type: string;
  thumb?: string;
}
export interface Manifest {
  sender: string;
  note: string;
  files: Item[];
  /** Set when this isn't an offer but a request for files. */
  ask?: boolean;
}
/** Tells someone who is waiting for files where to get them. */
export interface Gift {
  link: string;
  sender: string;
  count: number;
  size: number;
}
export type Message =
  | ({ t: 'manifest' } & Manifest)
  | { t: 'sdp'; k: number; sdp: RTCSessionDescriptionInit }
  | { t: 'ice'; k: number; ice: RTCIceCandidateInit }
  // `from` is a byte offset into the chosen files laid end to end. `packs`: compressed blocks are welcome.
  | { t: 'get'; from: number; who: string; only?: number[]; packs?: boolean }
  | { t: 'have'; file: number; part: string } // hashes of a file the recipient already has, see same.ts
  | { t: 'same'; at: number; size: number } // instead of data
  | { t: 'wait' } // the sender has to approve first
  | { t: 'ack'; at: number }
  | { t: 'done' }
  | ({ t: 'give' } & Gift)
  | { t: 'took' }
  | { t: 'bye'; why?: string };

/** One way of moving bytes to the other browser. */
export interface Pipe {
  direct: boolean;
  chunk: number;
  /** Bytes allowed to be sent but not yet saved on the other side. */
  window: number;
  json(m: Message): void;
  /** `at` is the bytes' offset into all files laid end to end. */
  data(at: number, b: Bytes): void;
  /** A piece of a compressed block. The whole block starts at `at` and unpacks to `size` bytes. */
  packed(at: number, size: number, length: number, from: number, b: Bytes): void;
  /** Resolves when there is room to send more. */
  drained(): Promise<void> | undefined;
}

const KiB = 1024;
// Each connection has its own congestion control. Measured through a home router,
// four moved data 2.4 times as fast as one; on a local path they make no difference.
const LANES = 4;
const HIGH = 2048 * KiB;

const tagged = (at: number, b: Bytes) => {
  const head = new Uint8Array(8);
  new DataView(head.buffer).setFloat64(0, at);
  return join(head, b);
};
// A negative offset marks a piece of a compressed block.
const PACKED = 20;
const packedPiece = (at: number, size: number, length: number, from: number, b: Bytes) => {
  const head = new Uint8Array(PACKED);
  const v = new DataView(head.buffer);
  v.setFloat64(0, -1 - at);
  v.setUint32(8, size);
  v.setUint32(12, length);
  v.setUint32(16, from);
  return join(head, b);
};
const LARGEST_BLOCK = 8 * 1024 ** 2;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** An authenticated session with the other browser: sealed relay from the start, direct channel once it opens. */
export class Peer {
  onjson: (m: Message, via: Pipe) => void = () => {};
  ondata: (at: number, b: Bytes) => void = () => {};
  onlost: () => void = () => {};
  closed = false;
  directPipe?: Pipe;
  /** Settles once we know whether a direct connection is possible. */
  readonly settled: Promise<void>;
  private settle!: () => void;
  private pcs: RTCPeerConnection[] = [];
  private lanes: RTCDataChannel[] = [];
  private outbox = Promise.resolve();
  private inbox = Promise.resolve();
  readonly relay: Pipe;

  constructor(
    private room: RoomSocket,
    private id: number,
    private sealer: Sealer,
  ) {
    this.settled = new Promise((r) => (this.settle = r));
    if (typeof RTCPeerConnection === 'undefined') this.settle();
    else setTimeout(this.settle, 8000); // some networks never answer
    this.relay = {
      direct: false,
      chunk: 512 * KiB,
      window: 6 * KiB * KiB, // held in the room's memory at most, across the two hops
      json: (m) => this.seal(0, enc.encode(JSON.stringify(m))),
      data: (at, b) => this.seal(1, tagged(at, b)),
      packed: (...p) => this.seal(1, packedPiece(...p)),
      drained: () => undefined,
    };
  }

  get directOpen() {
    return !!this.directPipe && !this.closed;
  }

  private seal(kind: 0 | 1, b: Uint8Array) {
    this.outbox = this.outbox
      .then(async () => {
        if (this.closed) return;
        const sealed = await this.sealer.seal(join(Uint8Array.of(kind), b));
        if (!this.closed) this.room.send(this.id, Frame.Sealed, sealed);
      })
      .catch(() => this.lost());
  }

  /** Handles a sealed frame. Frames are processed strictly in order. */
  receive(payload: Bytes) {
    this.inbox = this.inbox
      .then(async () => {
        if (this.closed) return;
        const b = await this.sealer.open(payload);
        if (this.closed) return;
        if (b[0] === 1) return this.arrived(b.subarray(1));
        const m = JSON.parse(dec.decode(b.subarray(1))) as Message;
        if (m.t === 'sdp' || m.t === 'ice') await this.signal(m).catch(() => {});
        else this.onjson(m, this.relay);
      })
      .catch(() => this.lost());
  }

  private arrived(b: Bytes) {
    const v = new DataView(b.buffer, b.byteOffset);
    const at = v.getFloat64(0);
    if (at >= 0) return this.ondata(at, b.subarray(8));
    this.collect(-1 - at, v.getUint32(8), v.getUint32(12), v.getUint32(16), b.subarray(PACKED));
  }

  private blocks = new Map<number, { b: Bytes; left: number }>();
  /** Puts a compressed block together and unpacks it. */
  private collect(at: number, size: number, length: number, from: number, piece: Bytes) {
    let block = this.blocks.get(at);
    if (!block) {
      if (size > LARGEST_BLOCK || length > size || this.blocks.size > 64) return this.lost();
      this.blocks.set(at, (block = { b: new Uint8Array(length), left: length }));
    }
    if (from + piece.length > block.b.length) return this.lost();
    block.b.set(piece, from);
    block.left -= piece.length;
    if (block.left > 0) return;
    this.blocks.delete(at);
    inflate(block.b, size).then(
      (b) => this.closed || this.ondata(at, b),
      () => this.lost(),
    );
  }

  private connection(k: number) {
    if (this.pcs[k]) return this.pcs[k];
    const pc = (this.pcs[k] = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] }));
    pc.onicecandidate = (e) => {
      if (e.candidate) this.relay.json({ t: 'ice', k, ice: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState !== 'failed') return;
      if (this.pcs.every((p) => p.connectionState === 'failed')) this.settle();
      if (pc === this.pcs[k] && this.opened.has(k)) this.lost();
    };
    return pc;
  }
  private opened = new Set<number>();

  private adopt(k: number, dc: RTCDataChannel) {
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = HIGH / 4;
    dc.onopen = () => {
      this.opened.add(k);
      this.lanes.push(dc);
      const max = this.pcs[k].sctp?.maxMessageSize || 64 * KiB;
      const chunk = Math.min(256 * KiB, max) - PACKED;
      if (this.directPipe) this.directPipe.chunk = Math.min(this.directPipe.chunk, chunk);
      else this.directPipe = this.striped(chunk);
      this.settle();
    };
    dc.onmessage = ({ data }) => {
      if (this.closed) return;
      if (typeof data === 'string') this.onjson(JSON.parse(data), this.directPipe!);
      else this.arrived(new Uint8Array(data));
    };
    dc.onclose = () => {
      if (this.opened.has(k)) this.lost();
    };
  }

  /** Spreads data over every open lane, always using the one with the shortest queue. */
  private striped(chunk: number): Pipe {
    const freest = () => this.lanes.reduce((a, b) => (b.bufferedAmount < a.bufferedAmount ? b : a));
    const send = (lane: RTCDataChannel, m: string | Bytes) => {
      if (this.closed || lane.readyState !== 'open') return;
      if (typeof m === 'string') lane.send(m);
      else lane.send(m);
    };
    return {
      direct: true,
      chunk,
      window: 32 * KiB * KiB,
      json: (m) => send(this.lanes[0], JSON.stringify(m)),
      data: (at, b) => send(freest(), tagged(at, b)),
      packed: (...p) => send(freest(), packedPiece(...p)),
      drained: () => {
        if (this.closed || freest().bufferedAmount < HIGH) return undefined;
        return new Promise((resolve) => {
          const lanes = [...this.lanes];
          const done = () => {
            for (const l of lanes) {
              l.removeEventListener('bufferedamountlow', done);
              l.removeEventListener('close', done);
            }
            this.unblock = () => {};
            resolve();
          };
          this.unblock = done;
          for (const l of lanes) {
            l.addEventListener('bufferedamountlow', done);
            l.addEventListener('close', done);
          }
        });
      },
    };
  }
  private unblock = () => {};

  /** Host only: offers a direct connection. */
  async offer() {
    if (typeof RTCPeerConnection === 'undefined') return;
    await Promise.all(
      Array.from({ length: LANES }, async (_, k) => {
        const pc = this.connection(k);
        this.adopt(k, pc.createDataChannel('haul'));
        await pc.setLocalDescription();
        this.relay.json({ t: 'sdp', k, sdp: pc.localDescription!.toJSON() });
      }),
    ).catch(() => {}); // the relay still works
  }

  private async signal(m: Extract<Message, { t: 'sdp' | 'ice' }>) {
    if (typeof RTCPeerConnection === 'undefined' || !(m.k >= 0 && m.k < LANES)) return;
    const pc = this.connection(m.k);
    if (m.t === 'ice') return void (await pc.addIceCandidate(m.ice).catch(() => {}));
    if (m.sdp.type === 'offer') pc.ondatachannel = (e) => this.adopt(m.k, e.channel);
    await pc.setRemoteDescription(m.sdp);
    if (m.sdp.type === 'offer') {
      await pc.setLocalDescription();
      this.relay.json({ t: 'sdp', k: m.k, sdp: pc.localDescription!.toJSON() });
    }
  }

  private lost() {
    if (this.closed) return;
    this.close();
    this.onlost();
  }

  close() {
    this.closed = true;
    this.settle();
    this.unblock();
    for (const pc of this.pcs) pc?.close();
  }
}
