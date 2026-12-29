import { checkProof, fromB64, join, prove, randomBytes, Sealer, toB64, transferKey } from './crypto.ts';
import { LATE, Peer, type Gift, type Item, type Manifest, type Pipe } from './peer.ts';
import { canPack } from './pack.ts';
import { Frame, RoomSocket } from './room.ts';
import { Disk, type Sink } from '../files/sinks.ts';

type Bytes = Uint8Array<ArrayBuffer>;
const WRITE = 4 * 1024 ** 2;
const STALL = 15_000;
const SILENT = 8000;
const LOOK = 500;
const SLACK = 2 * 1024 ** 2;
const MUCH = 8 * 1024 ** 2; // overtaken by this much, a piece is late
const HASHES = 24 * 1024; // bytes of hashes in one message

/** A run of bytes: either the bytes, or how many of them are the same as in the file that is already here. */
type Run = Bytes | number;
const length = (r: Run) => (typeof r === 'number' ? r : r.length);

/** Where an earlier visit stopped: `have` bytes into a file, or before it if `have` is missing. */
export interface From {
  file: number;
  have?: number;
}

export type GuestState =
  | 'connecting'
  | 'away' // the sender's page is not open
  | 'locked'
  | 'checking'
  | 'wrong'
  | 'blocked'
  | 'offered'
  | 'starting'
  | 'waiting' // waiting for the sender to approve
  | 'receiving'
  | 'reconnecting'
  | 'saving'
  | 'done'
  | 'failed';

/** Receives files from the host behind a link, resuming by itself when a connection drops. */
export class Receiver {
  onchange: () => void = () => {};
  state: GuestState = 'connecting';
  error = '';
  manifest?: Manifest;
  total = 0;
  /** Bytes safely handed to the disk. */
  saved = 0;
  /** How many of those were already here. */
  skipped = 0;
  direct = false;
  startedAt = 0;
  endedAt = 0;
  private wanted: Item[] = [];
  private only?: number[];
  private received = 0;
  /** Lets the sender recognise us after a reconnect. */
  readonly who: string;
  /** Set when saving failed but what was saved is still good. */
  kept = false;
  ontook = () => {};
  private began = 0;
  private room: RoomSocket;
  private peer?: Peer;
  private pipe?: Pipe;
  private secret: Bytes;
  key?: Bytes;
  private hello?: Bytes;
  private nonces?: Bytes;
  private sink?: Sink;
  private queue: Run[] = [];
  private early = new Map<number, Run>();
  private outlines = new Map<number, Bytes>();
  private writing = false;
  private file = -1;
  private left = 0;
  private lastData = 0;
  private directFailures = 0;
  /** Bytes that arrived since the last look for gaps, and where we were then. */
  private arrived = 0;
  private stuck = { at: -1, since: 0 };
  /** Bytes a millisecond lately. */
  private pace = 0;
  private asked = 0;
  private silence?: ReturnType<typeof setTimeout>;
  private watch?: ReturnType<typeof setInterval>;

  /** `before` comes from an earlier visit to the same link. */
  constructor(room: string, secret: string, before?: { who: string; key: Bytes }) {
    this.secret = fromB64(secret);
    this.who = before?.who ?? crypto.randomUUID();
    this.key = before?.key;
    this.room = new RoomSocket(room);
    this.room.onstate = (online) => {
      if (online || this.ended || this.peer?.directOpen) return;
      this.interrupted();
    };
    this.room.onevent = (e) => {
      if (e.t !== 'host' || this.ended || this.peer?.directOpen) return;
      clearTimeout(this.silence);
      if (!e.on) return this.sink ? this.interrupted() : this.set('away');
      // The room can miss someone leaving. A sender who is there says hello within a moment.
      this.silence = setTimeout(() => this.state === 'connecting' && this.set('away'), SILENT);
    };
    this.room.onframe = (_, type, payload) => void this.frame(type, payload);
  }

  private get ended() {
    return this.state === 'done' || this.state === 'failed' || this.state === 'saving';
  }
  private set(state: GuestState) {
    this.state = state;
    this.onchange();
  }

  private interrupted() {
    this.peer?.close();
    this.peer = this.pipe = undefined;
    this.early.clear();
    this.set(this.sink ? 'reconnecting' : 'connecting');
  }

  private async frame(type: Frame, payload: Bytes) {
    if (type === Frame.Sealed) return this.peer?.receive(payload);
    if (this.ended) return;
    if (type === Frame.Hello) {
      if (this.peer?.directOpen && this.state === 'receiving') return;
      this.peer?.close();
      this.peer = this.pipe = undefined;
      this.early.clear();
      this.hello = payload.slice(1);
      if (!payload[0]) this.key = this.secret;
      if (this.key) await this.answer();
      else this.set('locked');
    } else if (type === Frame.Wrong) {
      this.key = undefined;
      this.set(payload[0] ? 'blocked' : 'wrong');
    } else if (type === Frame.Ok && this.key && this.nonces && !this.peer) {
      const { key, nonces } = this;
      if (!(await checkProof(key, 'host', nonces, payload))) return this.fail('The sender could not be verified.');
      this.attach(new Peer(this.room, 0, this.sealer!));
    }
  }

  private sealer?: Sealer;
  private async answer() {
    const mine = randomBytes(16);
    const nonces = (this.nonces = join(this.hello!, mine));
    // Ready before the reply arrives, so no sealed frame can overtake it.
    const [proof, sealer] = await Promise.all([
      prove(this.key!, 'guest', nonces),
      Sealer.create(this.key!, nonces, false),
    ]);
    if (this.nonces !== nonces) return;
    this.sealer = sealer;
    this.room.send(0, Frame.Proof, join(mine, proof));
  }

  async unlock(password: string) {
    this.set('checking');
    this.key = await transferKey(this.secret, password);
    if (this.hello) await this.answer();
  }

  private attach(peer: Peer) {
    this.peer = peer;
    peer.onjson = (m) => {
      if (m.t === 'manifest') {
        if (!this.sink) {
          this.manifest = m;
          this.total = m.files.reduce((n, f) => n + f.size, 0);
          this.set('offered');
        } else void this.request();
      } else if (m.t === 'wait') this.set('waiting');
      else if (m.t === 'same') {
        if (Number.isSafeInteger(m.size) && m.size > 0) take(m.at, m.size);
      } else if (m.t === 'took') this.ontook();
      else if (m.t === 'bye') this.fail(m.why ?? 'The sender ended this transfer.');
    };
    const take = (at: number, b: Run) => {
      if (this.peer !== peer || this.ended) return;
      this.lastData = Date.now();
      this.arrived += length(b);
      this.startedAt ||= this.lastData;
      if (this.state === 'waiting') this.set('receiving');
      // Lanes run at different speeds; put the pieces back in order.
      if (at >= this.received) this.early.set(at, b);
      for (let next; (next = this.early.get(this.received));) {
        this.early.delete(this.received);
        this.received += length(next);
        this.queue.push(next);
      }
      void this.drain();
    };
    peer.ondata = take;
    peer.onlost = () => {
      if (this.peer === peer && !this.ended) this.restart();
    };
  }

  /** Asks the sender for a fresh session, then carries on from the last byte received. */
  private restart() {
    if (this.pipe?.direct) this.directFailures++;
    this.interrupted();
    this.lastData = Date.now();
    this.room.send(0, Frame.Restart);
  }

  /**
   * `chosen` are positions in the manifest's file list. `from` is where an earlier visit stopped. `outlines` describe
   * files that are already here, by position in `chosen`.
   */
  async accept(sink: Sink, chosen: number[], from?: From, outlines?: Map<number, Bytes>) {
    const { files } = this.manifest!;
    this.wanted = chosen.map((i) => files[i]);
    this.total = this.wanted.reduce((n, f) => n + f.size, 0);
    if (chosen.length < files.length) this.only = chosen;
    if (from) {
      const base = this.wanted.slice(0, from.file).reduce((n, f) => n + f.size, 0);
      this.file = from.have === undefined ? from.file - 1 : from.file;
      this.opened = from.have !== undefined;
      if (from.have !== undefined) this.left = this.wanted[from.file].size - from.have;
      this.received = this.saved = this.began = base + (from.have ?? 0);
    }
    for (const [i, o] of outlines ?? []) this.outlines.set(chosen[i], o);
    this.sink = sink;
    sink.oncancel = () => this.cancel();
    this.set('starting');
    this.watch = setInterval(() => {
      if (this.ended) return clearInterval(this.watch);
      const waiting = this.state === 'receiving' || this.state === 'starting' || this.state === 'reconnecting';
      if (waiting && !this.writing && Date.now() - this.lastData > STALL) this.restart();
    }, 3000);
    const gaps = setInterval(() => (this.ended ? clearInterval(gaps) : this.gap()), LOOK);
    this.lastData = Date.now();
    if (this.peer) await this.request();
    else this.restart();
  }

  /** Asks again for a piece that is stuck, usually while others overtake it. */
  private gap() {
    const now = Date.now();
    const rate = this.arrived / LOOK;
    this.arrived = 0;
    let waiting = 0;
    for (const r of this.early.values()) waiting += length(r);
    if (this.stuck.at !== this.received) this.stuck = { at: this.received, since: now };
    // On a slow line pieces simply take long.
    const patience = Math.max(LATE, Math.min(STALL, SLACK / (rate || Infinity)));
    this.pace = Math.max(rate, this.pace * 0.95);
    // With nothing overtaking it, the piece may just be on its way, or there may be nothing to send.
    const quiet = Math.max(2 * LATE, Math.min(STALL, SLACK / (this.pace || Infinity)));
    const late = now - this.stuck.since >= (waiting ? patience : quiet);
    if (!(late || waiting > MUCH) || now - this.asked < LATE) return;
    this.asked = now;
    this.pipe?.json({
      t: 'gap',
      from: this.received,
      to: waiting ? Math.min(...this.early.keys()) : this.received + 1,
    });
  }

  private async request() {
    const peer = this.peer!;
    if (this.directFailures < 2) await peer.settled;
    if (this.peer !== peer || peer.closed || this.ended) return;
    this.pipe = (this.directFailures < 2 && peer.directPipe) || peer.relay;
    this.direct = this.pipe.direct;
    this.lastData = Date.now();
    for (const [file, o] of this.outlines)
      for (let i = 0; i < o.length; i += HASHES)
        this.pipe.json({ t: 'have', file, part: toB64(o.subarray(i, i + HASHES)) });
    this.pipe.json({ t: 'get', from: this.received, who: this.who, only: this.only, packs: canPack });
    this.set('receiving');
    void this.drain(); // empty files need no data
  }

  /** Writes queued bytes to disk one batch at a time, splitting them at file boundaries. */
  private async drain() {
    if (this.writing || !this.sink) return;
    this.writing = true;
    const { sink, wanted } = this;
    try {
      for (;;) {
        while (this.left === 0) {
          if (this.opened) await sink.close();
          this.opened = false;
          if (++this.file >= wanted.length) return await this.finish();
          this.left = wanted[this.file].size;
          await sink.open(wanted[this.file], this.file);
          this.opened = true;
        }
        const same = this.queue[0];
        if (typeof same === 'number') {
          if (same > this.left || !sink.skip) throw new Error('The sender’s files don’t match.');
          this.queue.shift();
          await sink.skip(same);
          this.skipped += same;
          this.wrote(same);
          continue;
        }
        const batch: Bytes[] = [];
        let size = 0;
        while (this.queue.length && size < Math.min(WRITE, this.left)) {
          const b = this.queue[0];
          if (typeof b === 'number') break;
          const take = Math.min(b.length, this.left - size);
          batch.push(b.subarray(0, take));
          size += take;
          if (take === b.length) this.queue.shift();
          else this.queue[0] = b.subarray(take);
        }
        if (!size) return;
        await sink.write(batch.length === 1 ? batch[0].slice() : join(...batch));
        if (this.ended) return;
        this.wrote(size);
      }
    } catch (e) {
      const full = (e as DOMException)?.name === 'QuotaExceededError';
      this.kept = !this.ended && this.sink instanceof Disk;
      this.pipe?.json({ t: 'bye' });
      this.fail(
        full ? 'There is not enough free space to save these files.' : `Could not save: ${(e as Error)?.message ?? e}`,
      );
    } finally {
      this.writing = false;
    }
  }

  private opened = false;
  private wrote(size: number) {
    this.left -= size;
    this.saved += size;
    this.pipe?.json({ t: 'ack', at: this.saved });
    this.onchange();
  }

  private async finish() {
    this.set('saving');
    await this.sink!.finish();
    this.pipe?.json({ t: 'done' });
    // Only a number, for the total on the home page. Automated tests don't count.
    if (!navigator.webdriver) this.room.tell({ t: 'hauled', bytes: this.total - this.began - this.skipped });
    this.endedAt = Date.now();
    this.set('done');
    setTimeout(() => this.shutdown(), 1000);
  }

  private fail(message: string) {
    if (this.ended) return;
    this.error = message;
    this.set('failed');
    if (this.kept) void (this.sink as Disk).keep();
    else void this.sink?.abort();
    setTimeout(() => this.shutdown(), 500);
  }

  cancel() {
    (this.pipe ?? this.peer?.relay)?.json({ t: 'bye' });
    this.fail('You stopped this transfer.');
  }

  /** For requests: says where the files are. */
  give(gift: Gift) {
    this.peer?.relay.json({ t: 'give', ...gift });
  }

  shutdown() {
    clearInterval(this.watch);
    clearTimeout(this.silence);
    this.peer?.close();
    this.room.close();
  }
}
