import { inflate } from './pack.ts';
import { join, type Sealer } from './crypto.ts';
import { Frame, type RoomSocket } from './room.ts';

type Bytes = Uint8Array<ArrayBuffer>;
export interface Item {
  name: string;
  size: number;
  type: string;
  thumb?: string;
  /** What a short text file says. */
  text?: string;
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
  | { t: 'gap'; from: number; to: number } // these bytes are late, although later ones have arrived
  | { t: 'wait' } // the sender has to approve first
  | { t: 'ack'; at: number }
  | { t: 'done' }
  | ({ t: 'give' } & Gift)
  | { t: 'took' }
  | { t: 'bye'; why?: string };

/** One way of moving bytes to the other browser. */
export interface Pipe {
  direct: boolean;
  readonly chunk: number;
  /** Bytes allowed to be sent but not yet saved on the other side. */
  window: number;
  json(m: Message): void;
  /** `at` is the bytes' offset into all files laid end to end. */
  data(at: number, b: Bytes): void;
  /** A piece of a compressed block. The whole block starts at `at` and unpacks to `size` bytes. */
  packed(at: number, size: number, length: number, from: number, b: Bytes): void;
  /** Bytes a recipient already has. */
  same(at: number, size: number): void;
  /** Everything before `at` was saved. */
  saved(at: number): void;
  /** Sends bytes again that got stuck on the way. */
  again(from: number, to: number): void;
  /** Resolves when there is room to send more. */
  drained(): Promise<void> | undefined;
}

const KiB = 1024;
// Each connection has its own congestion control, and slows down by itself when a packet is lost. Over a long distance
// more of them are much faster. On a slow line they get in each other's way. So a transfer starts with a few and tries
// more, see `Peer.tune`.
const LANES = 4;
const MOST = 32;
const PIECE = 64 * KiB;
const LARGEST_PIECE = 256 * KiB;
const NEAR = 0.012; // seconds there and back. Closer than this, lost packets are made up for at once
export const LATE = 1000; // milliseconds before a missing piece is asked for again
const SETTLE = 1500; // milliseconds for new lanes to get up to speed
const MEASURE = 2500;
const BETTER = 1.15;
const LIMIT = 128; // connections in one session, counting the ones given up on
const CRAWL = 8; // this many times slower than before is a crawl
const PATIENCE = 3; // seconds of it before starting afresh

/** One connection. It is given only what it can send in about half a second, or one slow lane would hold up the rest. */
class Lane {
  pushed = 0;
  private limit = 512 * KiB;
  private rate = 0;
  private seen = 0;
  private when = performance.now();
  private rests = 0;
  private until = 0;
  /**
   * After losing many packets at once, a lane can crawl for seconds or minutes. It gets nothing new until it is empty,
   * and for longer each time.
   */
  rest() {
    if (!this.until) this.until = performance.now() + 2000 * 2 ** this.rests++;
  }
  /** For good. What is still on it has to go another way. */
  retire() {
    this.until = Infinity;
  }
  get tired() {
    if (this.until && !this.dc.bufferedAmount && performance.now() > this.until) {
      this.until = 0;
      this.rate = 0;
      this.limit = 2 * PIECE;
    }
    return !!this.until;
  }
  /** When something last came in here. */
  heard = 0;
  constructor(readonly dc: RTCDataChannel) {}

  get sent() {
    return this.pushed - this.dc.bufferedAmount;
  }
  /** From 0, empty, to 1, as full as it should get. */
  get load() {
    const now = performance.now();
    const passed = (now - this.when) / 1000;
    if (passed > 0.25) {
      const rate = (this.sent - this.seen) / passed;
      if (this.dc.bufferedAmount) this.rate = this.rate ? this.rate * 0.6 + rate * 0.4 : rate;
      if (this.rate) this.limit = Math.min(2048 * KiB, Math.max(PIECE, this.rate / 2));
      this.seen = this.sent;
      this.when = now;
    }
    return this.dc.bufferedAmount / this.limit;
  }
  /** Small pieces on a slow lane, so that none takes long. Large ones are less work. */
  get piece() {
    return Math.min(LARGEST_PIECE, Math.max(PIECE, this.rate / 8));
  }
  /** Asks for an event once half of what is waiting may be added again. */
  watch() {
    this.dc.bufferedAmountLowThreshold = this.limit / 2;
  }
  send(b: Bytes | string) {
    if (typeof b === 'string') this.dc.send(b);
    else this.dc.send(b);
    this.pushed += b.length;
  }
}
/** Something sent that may have to be sent again. */
interface Parcel {
  at: number;
  end: number;
  b: Bytes | string;
  lane: Lane;
  when: number;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  private lanes: Lane[] = [];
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
      same: (at, size) => this.relay.json({ t: 'same', at, size }),
      saved: () => {},
      again: () => {}, // one connection, nothing overtakes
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

  private blocks = new Map<number, { b: Bytes; left: number; have: Set<number> }>();
  private unpacked = new Set<number>();
  /** Puts a compressed block together and unpacks it. */
  private collect(at: number, size: number, length: number, from: number, piece: Bytes) {
    if (this.unpacked.has(at)) return; // sent twice
    let block = this.blocks.get(at);
    if (!block) {
      if (size > LARGEST_BLOCK || length > size || this.blocks.size > 64) return this.lost();
      this.blocks.set(at, (block = { b: new Uint8Array(length), left: length, have: new Set() }));
    }
    if (from + piece.length > block.b.length) return this.lost();
    if (block.have.has(from)) return;
    block.have.add(from);
    block.b.set(piece, from);
    block.left -= piece.length;
    if (block.left > 0) return;
    this.blocks.delete(at);
    this.unpacked.add(at);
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
    const lane = new Lane(dc);
    dc.onopen = () => {
      this.opened.add(k);
      this.lanes.push(lane);
      const max = this.pcs[k].sctp?.maxMessageSize || 64 * KiB;
      this.largest = Math.min(this.largest, max);
      this.directPipe ??= this.striped();
      this.settle();
    };
    dc.onmessage = ({ data }) => {
      if (this.closed) return;
      lane.heard = Date.now();
      if (typeof data === 'string') this.onjson(JSON.parse(data), this.directPipe!);
      else this.arrived(new Uint8Array(data));
    };
    dc.onclose = () => {
      if (this.opened.has(k)) this.lost();
    };
  }

  /** Spreads data over every open lane, always using the one with the shortest queue. */
  private largest = LARGEST_PIECE;
  private striped(): Pipe {
    const largest = () => Math.floor(Math.min(freest().piece, this.largest)) - PACKED;
    const using = () => {
      const fit = this.lanes.filter((l) => !l.tired);
      return (fit.length ? fit : this.lanes).slice(0, this.using);
    };
    const freest = () => using().reduce((a, b) => (b.load < a.load ? b : a));
    let sent: Parcel[] = [];
    const send = (at: number, end: number, b: Bytes | string) => {
      const lane = freest();
      if (this.closed || lane.dc.readyState !== 'open') return;
      lane.send(b);
      sent.push({ at, end, b, lane, when: Date.now() });
      if (!this.tuning) {
        void this.tune();
        void this.guard();
      }
    };
    /** Sends parcels another way, as many as the lanes take in about a second. The other side asks for the rest. */
    const resend = (parcels: Parcel[]) => {
      for (const p of parcels) {
        const lane = freest();
        if (lane.load > 2 || lane.dc.readyState !== 'open') break;
        lane.send(p.b);
        p.lane = lane;
        p.when = Date.now();
      }
      this.unblock();
    };
    this.rescue = (old) => resend(sent.filter((p) => old.has(p.lane)));
    return {
      direct: true,
      get chunk() {
        return largest();
      },
      window: 32 * KiB * KiB,
      json: (m) => {
        // Whichever lane was heard from last is surely working.
        const { dc } = this.lanes.reduce((a, b) => (b.heard > a.heard ? b : a));
        if (!this.closed && dc.readyState === 'open') dc.send(JSON.stringify(m));
      },
      data: (at, b) => send(at, at + b.length, tagged(at, b)),
      packed: (at, size, ...p) => send(at, at + size, packedPiece(at, size, ...p)),
      same: (at, size) => send(at, at + size, JSON.stringify({ t: 'same', at, size } satisfies Message)),
      saved: (at) => {
        const first = sent.findIndex((p) => p.end > at);
        sent = first < 0 ? [] : sent.slice(first);
      },
      again: (from, to) => {
        const old = sent.filter((p) => p.end > from && Date.now() - p.when > LATE);
        // The lanes holding these up may take seconds more, so everything on them goes another way too.
        const stuck = new Set(old.filter((p) => p.at < to).map((p) => p.lane));
        const late = old.filter((p) => stuck.has(p.lane) || p.lane.tired);
        for (const l of stuck) l.rest();
        if (this.lanes.some((l) => !l.tired)) resend(late);
      },
      drained: () => {
        if (this.closed || freest().load < 1) return undefined;
        this.full = true;
        return new Promise((resolve) => {
          const lanes = using();
          const done = () => {
            for (const { dc: l } of lanes) {
              l.removeEventListener('bufferedamountlow', done);
              l.removeEventListener('close', done);
            }
            this.unblock = () => {};
            resolve();
          };
          this.unblock = done;
          for (const lane of lanes) {
            const l = lane.dc;
            lane.watch();
            l.addEventListener('bufferedamountlow', done);
            l.addEventListener('close', done);
          }
        });
      },
    };
  }
  private unblock = () => {};
  private rescue: (old: Set<Lane>) => void = () => {};

  /**
   * After an outage or many lost packets, connections can crawl for minutes on a network that is fine again.
   * New ones start at full speed, so when most lanes are stuck they are all replaced.
   */
  private async guard() {
    let best = 0;
    let slow = 0;
    let pause = 3;
    let since = pause; // seconds since the lanes were replaced
    while (!this.closed) {
      const lanes = [...this.lanes];
      const before = lanes.map((l) => l.sent);
      await wait(1000);
      since++;
      const rate = lanes.reduce((n, l, i) => n + l.sent - before[i], 0);
      best = Math.max(best * 0.98, rate); // forgotten over time, in case the network did get slower
      const fit = this.lanes.filter((l) => !l.tired);
      const busy = fit.slice(0, this.using).every((l) => l.dc.bufferedAmount); // or a disk is what is slow
      slow = busy && rate < best / CRAWL ? slow + 1 : 0;
      if ((fit.length >= LANES / 2 && slow < PATIENCE) || since < pause) continue;
      pause = Math.min(120, pause * 2);
      since = slow = 0;
      const old = new Set(this.lanes);
      if (!(await this.widen(LANES, old))) continue;
      // The old ones stay open: closing one would end the session, and what is on its way may still arrive.
      this.lanes = this.lanes.filter((l) => !old.has(l));
      for (const l of old) l.retire();
      this.rescue(old);
    }
  }

  private using = LANES;
  /** Whether the network, and not a disk, has been holding things up. */
  private full = false;
  private tuning = false;

  /** Bytes a second leaving this device. */
  private async rate() {
    const left = () => this.lanes.reduce((n, l) => n + l.sent, 0);
    this.full = false;
    const [bytes, since] = [left(), performance.now()];
    await wait(MEASURE);
    return this.full ? ((left() - bytes) / (performance.now() - since)) * 1000 : 0;
  }

  /** Tries more lanes for as long as that moves data faster, and goes back when it doesn't. */
  private async tune() {
    this.tuning = true;
    let step = 4;
    let rest = 20_000;
    await wait(SETTLE);
    if ((await this.distance()) < NEAR) return;
    while (!this.closed && this.using < MOST) {
      const before = await this.rate();
      if (!before) continue; // something else is the limit
      const now = this.using;
      const more = Math.min(MOST, now * step);
      if (!(await this.widen(more))) return;
      this.using = more;
      this.unblock();
      await wait(SETTLE);
      const after = await this.rate();
      if (after > before * BETTER) continue;
      this.using = now;
      this.unblock();
      step = 2;
      await wait(rest);
      rest *= 2;
    }
  }

  /** Seconds a packet takes there and back. */
  private async distance() {
    let least = Infinity;
    (await this.pcs[0].getStats()).forEach((x) => {
      if (x.type === 'candidate-pair' && x.nominated && x.currentRoundTripTime) {
        // The average includes queues that this transfer fills, so use whichever is lower.
        const average = x.totalRoundTripTime / x.responsesReceived || Infinity;
        least = Math.min(least, x.currentRoundTripTime, average);
      }
    });
    return least;
  }

  /** Opens lanes until there are `n`, not counting `old` ones. An older version on the other side may never answer. */
  private async widen(n: number, old = new Set<Lane>()) {
    const count = () => this.lanes.filter((l) => !old.has(l)).length;
    const from = this.pcs.length;
    const more = n - count();
    if (more > 0 && from + more <= LIMIT) await this.open(from, from + more);
    for (let i = 0; i < 80 && !this.closed; i++) {
      if (count() >= n) return true;
      await wait(100);
    }
    return false;
  }

  /** Host only: offers a direct connection. */
  async offer() {
    if (typeof RTCPeerConnection !== 'undefined') await this.open(0, LANES);
  }
  private async open(from: number, to: number) {
    await Promise.all(
      Array.from({ length: to - from }, async (_, i) => {
        const k = from + i;
        const pc = this.connection(k);
        this.adopt(k, pc.createDataChannel('haul'));
        await pc.setLocalDescription();
        this.relay.json({ t: 'sdp', k, sdp: pc.localDescription!.toJSON() });
      }),
    ).catch(() => {}); // the relay still works
  }

  private async signal(m: Extract<Message, { t: 'sdp' | 'ice' }>) {
    if (typeof RTCPeerConnection === 'undefined' || !(m.k >= 0 && m.k < LIMIT)) return;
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
