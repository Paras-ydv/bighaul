import { checkProof, fromB64, join, prove, randomBytes, Sealer, transferKey } from './crypto.ts';
import { Peer, type Item, type Manifest, type Pipe } from './peer.ts';
import { Frame, RoomSocket } from './room.ts';
import type { Sink } from '../files/sinks.ts';

type Bytes = Uint8Array<ArrayBuffer>;
const WRITE = 4 * 1024 ** 2;
const STALL = 15_000;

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
  direct = false;
  startedAt = 0;
  endedAt = 0;
  private wanted: Item[] = [];
  private only?: number[];
  private received = 0;
  private who = crypto.randomUUID(); // lets the sender recognise us after a reconnect
  private room: RoomSocket;
  private peer?: Peer;
  private pipe?: Pipe;
  private secret: Bytes;
  private key?: Bytes;
  private hello?: Bytes;
  private nonces?: Bytes;
  private sink?: Sink;
  private queue: Bytes[] = [];
  private early = new Map<number, Bytes>();
  private writing = false;
  private file = -1;
  private left = 0;
  private lastData = 0;
  private directFailures = 0;
  private watch?: ReturnType<typeof setInterval>;

  constructor(room: string, secret: string) {
    this.secret = fromB64(secret);
    this.room = new RoomSocket(room);
    this.room.onstate = (online) => {
      if (online || this.ended || this.peer?.directOpen) return;
      this.interrupted();
    };
    this.room.onevent = (e) => {
      if (e.t !== 'host' || this.ended || this.peer?.directOpen) return;
      if (!e.on) this.sink ? this.interrupted() : this.set('away');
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
      else if (m.t === 'bye') this.fail(m.why ?? 'The sender ended this transfer.');
    };
    peer.ondata = (at, b) => {
      if (this.peer !== peer || this.ended) return;
      this.lastData = Date.now();
      this.startedAt ||= this.lastData;
      if (this.state === 'waiting') this.set('receiving');
      // Lanes run at different speeds; put the pieces back in order.
      if (at >= this.received) this.early.set(at, b);
      for (let next; (next = this.early.get(this.received));) {
        this.early.delete(this.received);
        this.received += next.length;
        this.queue.push(next);
      }
      void this.drain();
    };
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

  /** `chosen` are positions in the manifest's file list. */
  async accept(sink: Sink, chosen: number[]) {
    const { files } = this.manifest!;
    this.wanted = chosen.map((i) => files[i]);
    this.total = this.wanted.reduce((n, f) => n + f.size, 0);
    if (chosen.length < files.length) this.only = chosen;
    this.sink = sink;
    sink.oncancel = () => this.cancel();
    this.set('starting');
    this.watch = setInterval(() => {
      if (this.ended) return clearInterval(this.watch);
      const waiting = this.state === 'receiving' || this.state === 'starting' || this.state === 'reconnecting';
      if (waiting && !this.writing && Date.now() - this.lastData > STALL) this.restart();
    }, 3000);
    this.lastData = Date.now();
    if (this.peer) await this.request();
    else this.restart();
  }

  private async request() {
    const peer = this.peer!;
    if (this.directFailures < 2) await peer.settled;
    if (this.peer !== peer || peer.closed || this.ended) return;
    this.pipe = (this.directFailures < 2 && peer.directPipe) || peer.relay;
    this.direct = this.pipe.direct;
    this.lastData = Date.now();
    this.pipe.json({ t: 'get', from: this.received, who: this.who, only: this.only });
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
          if (this.file >= 0 && this.file < wanted.length) await sink.close();
          if (++this.file >= wanted.length) return await this.finish();
          this.left = wanted[this.file].size;
          await sink.open(wanted[this.file]);
        }
        const batch: Bytes[] = [];
        let size = 0;
        while (this.queue.length && size < Math.min(WRITE, this.left)) {
          const b = this.queue[0];
          const take = Math.min(b.length, this.left - size);
          batch.push(b.subarray(0, take));
          size += take;
          if (take === b.length) this.queue.shift();
          else this.queue[0] = b.subarray(take);
        }
        if (!size) return;
        await sink.write(batch.length === 1 ? batch[0].slice() : join(...batch));
        if (this.ended) return;
        this.left -= size;
        this.saved += size;
        this.pipe?.json({ t: 'ack', at: this.saved });
        this.onchange();
      }
    } catch (e) {
      const full = (e as DOMException)?.name === 'QuotaExceededError';
      this.pipe?.json({ t: 'bye' });
      this.fail(
        full ? 'There is not enough free space to save these files.' : `Could not save: ${(e as Error)?.message ?? e}`,
      );
    } finally {
      this.writing = false;
    }
  }

  private async finish() {
    this.set('saving');
    await this.sink!.finish();
    this.pipe?.json({ t: 'done' });
    this.endedAt = Date.now();
    this.set('done');
    setTimeout(() => this.shutdown(), 1000);
  }

  private fail(message: string) {
    if (this.ended) return;
    this.error = message;
    this.set('failed');
    void this.sink?.abort();
    setTimeout(() => this.shutdown(), 500);
  }

  cancel() {
    (this.pipe ?? this.peer?.relay)?.json({ t: 'bye' });
    this.fail('You stopped this transfer.');
  }

  private shutdown() {
    clearInterval(this.watch);
    this.peer?.close();
    this.room.close();
  }
}
