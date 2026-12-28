import { checkProof, join, prove, randomBytes, Sealer, sha256, toB64, toHex, transferKey } from './crypto.ts';
import { Peer, type Manifest, type Message, type Pipe } from './peer.ts';
import { Frame, RoomSocket } from './room.ts';

type Bytes = Uint8Array<ArrayBuffer>;
const BLOCK = 4 * 1024 ** 2;
const MAX_WRONG = 20;

export interface Guest {
  id: number;
  state: 'looking' | 'asking' | 'receiving' | 'paused' | 'done' | 'stopped';
  at: number;
  direct: boolean;
  who?: string;
  /** Bytes this person chose to download. */
  total: number;
  startedAt?: number;
  endedAt?: number;
}
export interface Rules {
  approve: boolean;
  once: boolean;
}

/** Offers files from this browser to whoever opens the link and knows the password. */
export class Host {
  onchange: () => void = () => {};
  onerror: (message: string) => void = () => {};
  guests = new Map<number, Guest>();
  online = false;
  link = '';
  wrong = 0;
  readonly approved = new Set<string>();
  private taker?: string;
  private room!: RoomSocket;
  private key!: Bytes;
  private sessions = new Map<number, Session>();
  readonly total: number;

  constructor(
    readonly files: File[],
    readonly manifest: Manifest,
    private password: string,
    readonly rules: Rules = { approve: false, once: false },
  ) {
    this.total = files.reduce((n, f) => n + f.size, 0);
  }

  async open() {
    const secret = randomBytes(16);
    const token = toB64(randomBytes(24));
    const room = toHex(await sha256(token)).slice(0, 32);
    this.key = await transferKey(secret, this.password);
    this.link = `${location.origin}/#${room}.${toB64(secret)}`;
    this.room = new RoomSocket(room, token);
    this.room.onstate = (online, replaced) => {
      this.online = online;
      if (replaced) this.onerror('This transfer was opened somewhere else.');
      this.onchange();
    };
    this.room.onevent = (e) => {
      if (e.t === 'join' && !this.sessions.get(e.id)?.peer?.directOpen) this.greet(e.id);
      if (e.t === 'leave') {
        // A direct transfer carries on without the room.
        const s = this.sessions.get(e.id);
        if (s && !s.peer?.directOpen) this.drop(e.id);
      }
    };
    this.room.onframe = (id, type, payload) => {
      if (type === Frame.Restart) this.greet(id);
      else this.sessions.get(id)?.frame(type, payload);
    };
  }

  private greet(id: number) {
    this.sessions.get(id)?.close();
    this.sessions.set(id, new Session(this, this.room, id, this.key, !!this.password));
  }

  drop(id: number) {
    this.sessions.get(id)?.close();
    this.sessions.delete(id);
    const g = this.guests.get(id);
    if (g?.state === 'looking' || g?.state === 'asking') this.guests.delete(id);
    else if (g && g.state !== 'done') Object.assign(g, { state: 'stopped', endedAt: Date.now() });
    this.onchange();
  }

  /** With "only one person", whether someone else already has the files or is getting them. */
  taken(who: string) {
    if (!this.rules.once || !this.taker || this.taker === who) return false;
    const g = [...this.guests.values()].find((x) => x.who === this.taker);
    // Someone who dropped off gets a minute to come back.
    return !!g && !(g.state === 'stopped' && Date.now() - g.endedAt! > 60_000);
  }
  claim(who: string) {
    this.taker = who;
  }

  answer(id: number, yes: boolean) {
    const who = this.guests.get(id)?.who;
    if (yes && who) this.approved.add(who);
    this.sessions.get(id)?.answer(yes);
  }

  get busy() {
    return [...this.guests.values()].some((g) => g.state === 'receiving');
  }

  close() {
    for (const s of this.sessions.values()) s.bye();
    // Give the goodbyes a moment to leave.
    setTimeout(() => {
      for (const id of this.sessions.keys()) this.sessions.get(id)!.close();
      this.room.close();
    }, 300);
  }
}

class Session {
  peer?: Peer;
  private nonce = randomBytes(16);
  private closed = false;
  private checking = false;
  private acked = 0;
  private wake = () => {};

  constructor(
    private host: Host,
    private room: RoomSocket,
    private id: number,
    private key: Bytes,
    locked: boolean,
  ) {
    room.send(id, Frame.Hello, join(Uint8Array.of(locked ? 1 : 0), this.nonce));
  }

  async frame(type: Frame, payload: Bytes) {
    if (type === Frame.Sealed) return this.peer?.receive(payload);
    if (type !== Frame.Proof || this.peer || this.checking || payload.length !== 48) return;
    this.checking = true;
    const nonces = join(this.nonce, payload.subarray(0, 16));
    if (this.host.wrong >= MAX_WRONG || !(await checkProof(this.key, 'guest', nonces, payload.slice(16)))) {
      if (++this.host.wrong === MAX_WRONG)
        this.host.onerror(
          'Too many wrong passwords. This link is now blocked. Start a new transfer to get a fresh one.',
        );
      await new Promise((r) => setTimeout(r, 1000)); // slows guessing
      this.checking = false;
      if (!this.closed) this.room.send(this.id, Frame.Wrong, Uint8Array.of(this.host.wrong >= MAX_WRONG ? 1 : 0));
      return;
    }
    const [sealer, proof] = await Promise.all([Sealer.create(this.key, nonces, true), prove(this.key, 'host', nonces)]);
    if (this.closed) return;
    this.room.send(this.id, Frame.Ok, proof);

    const peer = (this.peer = new Peer(this.room, this.id, sealer));
    const known = this.host.guests.get(this.id);
    const guest: Guest = known ?? { id: this.id, state: 'looking', at: 0, direct: false, total: this.host.total };
    this.host.guests.set(this.id, guest);
    this.host.onchange();
    peer.onlost = () => {
      this.close();
      if (guest.state === 'receiving') guest.state = 'paused';
      this.host.onchange();
    };
    peer.onjson = (m, via) => {
      if (m.t === 'ack') {
        this.acked = guest.at = m.at;
        this.wake();
      } else if (m.t === 'get' && Number.isSafeInteger(m.from) && m.from >= 0 && guest.state !== 'receiving')
        this.asked(m, via, guest);
      else if (m.t === 'done') {
        Object.assign(guest, { state: 'done', at: guest.total, endedAt: Date.now() });
      } else if (m.t === 'bye') this.host.drop(this.id);
      this.host.onchange();
    };
    peer.relay.json({ t: 'manifest', ...this.host.manifest });
    void peer.offer();
  }

  private allow?: () => void;

  private asked(m: Extract<Message, { t: 'get' }>, via: Pipe, guest: Guest) {
    for (const [id, g] of this.host.guests) {
      if (id === this.id || g.who !== m.who) continue;
      guest.startedAt = g.startedAt;
      this.host.drop(id);
      this.host.guests.delete(id);
    }
    if (this.host.taken(m.who)) {
      via.json({ t: 'bye', why: 'Someone else has already accepted these files.' });
      this.host.guests.delete(this.id);
      return;
    }
    const only = Array.isArray(m.only) ? new Set(m.only) : undefined;
    const files = only ? this.host.files.filter((_, i) => only.has(i)) : this.host.files;
    Object.assign(guest, { who: m.who, total: files.reduce((n, f) => n + f.size, 0), direct: via.direct, at: m.from });
    this.allow = () => {
      this.allow = undefined;
      this.host.claim(m.who);
      guest.state = 'receiving';
      guest.startedAt ??= Date.now();
      this.acked = m.from;
      void this.stream(via, files, m.from);
    };
    if (!this.host.rules.approve || this.host.approved.has(m.who)) return this.allow();
    guest.state = 'asking';
    via.json({ t: 'wait' });
  }

  answer(yes: boolean) {
    if (yes) this.allow?.();
    else {
      (this.peer?.directPipe ?? this.peer?.relay)?.json({ t: 'bye', why: 'The sender declined.' });
      this.host.guests.delete(this.id);
    }
    this.host.onchange();
  }

  /** Sends every byte from `from` onwards, never more than one window ahead of what was saved. */
  private async stream(pipe: Pipe, files: File[], from: number) {
    let sent = from;
    let base = 0;
    for (const file of files) {
      const start = Math.max(0, from - base);
      base += file.size;
      if (start >= file.size) continue;
      const read = (at: number) => {
        const block = at < file.size ? file.slice(at, at + BLOCK).arrayBuffer() : undefined;
        block?.catch(() => {}); // reported when awaited
        return block;
      };
      let next = read(start);
      for (let at = start; at < file.size; at += BLOCK) {
        let block: Bytes;
        const reading = next!;
        next = read(at + BLOCK); // read ahead while this block is sent
        try {
          block = new Uint8Array(await reading);
        } catch {
          const why = `“${file.name}” can no longer be read. It may have been moved, renamed or changed.`;
          pipe.json({ t: 'bye', why });
          this.host.onerror(why);
          return;
        }
        for (let i = 0; i < block.length;) {
          while (!this.closed && sent - this.acked >= pipe.window) await new Promise<void>((r) => (this.wake = r));
          await pipe.drained();
          if (this.closed) return;
          const chunk = block.subarray(i, i + pipe.chunk);
          pipe.data(sent, chunk);
          sent += chunk.length;
          i += chunk.length;
        }
      }
    }
  }

  bye() {
    (this.peer?.directPipe ?? this.peer?.relay)?.json({ t: 'bye' });
  }

  close() {
    this.closed = true;
    this.peer?.close();
    this.wake();
  }
}
