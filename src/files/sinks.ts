// Where received bytes go. Nothing here holds more than a few megabytes in memory.

import type { Item } from '../transfer/peer.ts';
import { join } from '../transfer/crypto.ts';
import { outline } from '../transfer/same.ts';
import { type Act, Pen } from './pen.ts';
import { crc32, ZipWriter, zipSize } from './zip.ts';

type Bytes = Uint8Array<ArrayBuffer>;

export interface Sink {
  oncancel: () => void;
  /** `index` is the file's position among the files being saved. */
  open(file: Item, index: number): Promise<void>;
  write(b: Bytes): Promise<void>;
  /** Moves past bytes that are the same in the file that is already there. */
  skip?(size: number): Promise<void>;
  close(): Promise<void>;
  finish(): Promise<void>;
  abort(): Promise<void>;
}
interface Raw {
  oncancel: () => void;
  write(b: Bytes): Promise<void>;
  finish(): Promise<void>;
  abort(): Promise<void>;
}

declare global {
  interface FileSystemHandle {
    requestPermission(o: { mode: 'readwrite' }): Promise<PermissionState>;
  }
  interface FileSystemFileHandle {
    remove?(): Promise<void>; // Chromium only
  }
  interface Window {
    showSaveFilePicker?(o: { suggestedName: string }): Promise<FileSystemFileHandle>;
    showDirectoryPicker?(o: { mode: 'readwrite'; id?: string }): Promise<FileSystemDirectoryHandle>;
  }
}

export const canPick = () => 'showSaveFilePicker' in window;

/** Writes straight to a file the person chose (Chrome, Edge and other Chromium desktops). */
async function pickedFile(name: string): Promise<Raw> {
  const handle = await window.showSaveFilePicker!({ suggestedName: name });
  const out = await handle.createWritable();
  return {
    oncancel: () => {},
    write: (b) => out.write(b),
    finish: () => out.close(),
    abort: () => out.abort().catch(() => {}),
  };
}

/** Feeds an ordinary browser download through a service worker (everywhere else). */
async function browserDownload(name: string, size: number): Promise<Raw> {
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/save/' });
  const sw =
    reg.active ??
    (await new Promise<ServiceWorker>((resolve) => {
      const next = reg.installing ?? reg.waiting!;
      next.addEventListener('statechange', () => {
        if (next.state === 'activated') resolve(next);
      });
    }));
  const id = crypto.randomUUID();
  const { port1: port, port2 } = new MessageChannel();
  let credits = 0;
  let gone = false;
  let wake = () => {};
  const raw: Raw = {
    oncancel: () => {},
    async write(b) {
      while (!credits && !gone) await new Promise<void>((r) => (wake = r));
      if (gone) return;
      credits--;
      port.postMessage(b, [b.buffer]);
    },
    async finish() {
      port.postMessage('end');
      stop();
    },
    async abort() {
      port.postMessage('abort');
      stop();
    },
  };
  port.onmessage = ({ data }) => {
    if (data === 'pull') credits++;
    if (data === 'cancel') {
      gone = true;
      raw.oncancel();
    }
    wake();
  };
  const ping = setInterval(() => sw.postMessage('ping'), 10_000); // keeps the worker from being put to sleep
  const frame = document.createElement('iframe');
  const stop = () => {
    clearInterval(ping);
    setTimeout(() => frame.remove(), 60_000);
  };

  const ready = new Promise<void>((resolve) =>
    port.addEventListener('message', (e) => {
      if (e.data === 'ready') resolve();
    }),
  );
  sw.postMessage({ id, name, size }, [port2]);
  await ready;
  frame.hidden = true;
  frame.src = `/save/${id}`;
  document.body.append(frame);
  return raw;
}

const single = (raw: Raw): Sink => ({
  get oncancel() {
    return raw.oncancel;
  },
  set oncancel(f) {
    raw.oncancel = f;
  },
  open: async () => {},
  close: async () => {},
  write: (b) => raw.write(b),
  finish: () => raw.finish(),
  abort: () => raw.abort(),
});

function zipped(raw: Raw): Sink {
  const zip = new ZipWriter();
  let crc = 0;
  return {
    get oncancel() {
      return raw.oncancel;
    },
    set oncancel(f) {
      raw.oncancel = f;
    },
    async open(f) {
      crc = 0;
      await raw.write(zip.begin(f.name, f.size));
    },
    async write(b) {
      crc = crc32(b, crc);
      await raw.write(b);
    },
    async close() {
      await raw.write(zip.end(crc));
    },
    async finish() {
      await raw.write(zip.finish());
      await raw.finish();
    },
    abort: () => raw.abort(),
  };
}

const zipName = () => `haul-${new Date().toLocaleDateString('sv')}.zip`;

/** Must be called from a click: the browser may show a save dialog. */
export async function saveToFile(files: Item[]): Promise<Sink> {
  const one = files.length === 1;
  const name = one ? files[0].name.split('/').pop()! : zipName();
  if (one && canPick()) return new Disk(await window.showSaveFilePicker!({ suggestedName: name }));
  const raw = canPick() ? await pickedFile(name) : await browserDownload(name, one ? files[0].size : zipSize(files));
  return one ? single(raw) : zipped(raw);
}

async function free(dir: FileSystemDirectoryHandle, name: string) {
  const dot = name.lastIndexOf('.');
  const cut = dot > 0 ? dot : name.length;
  for (let i = 0; ; i++) {
    const candidate = i ? `${name.slice(0, cut)} (${i})${name.slice(cut)}` : name;
    try {
      await dir.getFileHandle(candidate);
    } catch (e) {
      if ((e as DOMException).name === 'NotFoundError') return candidate;
      if ((e as DOMException).name !== 'TypeMismatchError') throw e;
    }
  }
}

export type Place = FileSystemDirectoryHandle | FileSystemFileHandle;
/** The file being written, and the path it was given. Every file before it is complete. */
export interface Progress {
  file: number;
  path: string;
  /** Files that are already there are being updated. */
  update?: boolean;
}

export interface Left {
  at: number;
  when: number;
}

// Chrome keeps what a page writes only once the file is closed, and checks the whole file each time it is. Measured at
// about 5 seconds for every gigabyte so far, so saving along the way is rationed to a tenth of the time spent.
const SHARE = 10;
const CHECK = 5e-9 * 1000; // milliseconds a byte, until measured
const SOONEST = 30_000;
const BLOCK = 4 * 1024 ** 2;

/** Hands the writing to a background worker, or does it here if the worker can't be loaded. */
class BackgroundPen {
  private worker?: Worker;
  private here?: Pen;
  private jobs = new Map<number, { act: Act; args: unknown[]; done: () => void; failed: (e: unknown) => void }>();
  private count = 0;
  private answered = false;

  private start() {
    const w = new Worker(new URL('./pen.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }: MessageEvent<{ id: number; error?: unknown }>) => {
      this.answered = true;
      const job = this.jobs.get(data.id);
      this.jobs.delete(data.id);
      if (data.error) job?.failed(data.error);
      else job?.done();
    };
    w.onerror = () => {
      const jobs = [...this.jobs.values()];
      this.jobs.clear();
      if (this.answered) return jobs.forEach((j) => j.failed(new Error('Saving stopped unexpectedly.')));
      // Its script may be gone if Haul was updated since this page was opened. The first job is always to open a file.
      this.here = new Pen();
      for (const j of jobs) this.now(j.act, j.args).then(j.done, j.failed);
    };
    return w;
  }
  private async now(act: Act, args: unknown[]) {
    await (this.here![act] as (...a: unknown[]) => unknown)(...args);
  }
  private run(act: Act, ...args: unknown[]): Promise<void> {
    if (this.here) return this.now(act, args);
    this.worker ??= this.start();
    const id = this.count++;
    return new Promise((done, failed) => {
      this.jobs.set(id, { act, args, done, failed });
      this.worker!.postMessage({ id, act, with: args });
    });
  }

  open = (file: FileSystemFileHandle, at: number) => this.run('open', file, at);
  write = (b: Bytes) => this.run('write', b);
  seek = (at: number) => this.run('seek', at);
  truncate = (size: number) => this.run('truncate', size);
  close = () => this.run('close');
  abort = () => this.run('abort');
  save() {
    void this.run('save').catch(() => {});
  }
  stop() {
    this.worker?.terminate();
    this.worker = undefined;
    this.answered = false;
    this.jobs.clear();
  }
}

/**
 * Writes to a file or folder the person chose, so that it can be continued after the page closes.
 * Files are written from start to end, so a file's size on the disk is how far it got.
 */
export class Disk implements Sink {
  oncancel = () => {};
  onopen: (p: Progress) => void = () => {};
  private file?: FileSystemFileHandle;
  private pen = new BackgroundPen();
  /** Whether the file is open for writing. */
  private out = false;
  private at = 0;
  private busy = false;
  private waiting: Bytes[] = [];
  private held = 0;
  private pausing?: Promise<void>;
  private cost = CHECK;
  private kept = Date.now();
  private updating = false;
  /** Files that were already there, by position. */
  private old = new Map<number, { size: number; modified: number }>();
  /** The one being updated. It stays as it was until the new version is complete. */
  private was?: { size: number };

  constructor(readonly place: Place) {}

  private async folder(parts: string[], create: boolean) {
    let dir = this.place as FileSystemDirectoryHandle;
    for (const p of parts) dir = await dir.getDirectoryHandle(p, { create });
    return dir;
  }
  private async find(path: string) {
    const parts = path.split('/');
    const base = parts.pop()!;
    return (await this.folder(parts, false)).getFileHandle(base);
  }
  /** Which of these files are already in the folder, by position. */
  async existing(files: Item[]) {
    const found: number[] = [];
    if (this.place.kind === 'directory')
      for (const [i, f] of files.entries())
        await this.find(f.name).then(
          () => found.push(i),
          (e) => {
            if (!['NotFoundError', 'TypeMismatchError'].includes(e.name)) throw e;
          },
        );
    return found;
  }
  /** Prepares to update files that are already there, by describing what is in them. */
  async compare(files: Item[], found: number[], progress: (part: number) => void) {
    this.updating = true;
    const there = await Promise.all(found.map(async (i) => (await this.find(files[i].name)).getFile()));
    const total = there.reduce((n, f) => n + f.size, 0);
    const outlines = new Map<number, Bytes>();
    let read = 0;
    for (const [k, i] of found.entries()) {
      const f = there[k];
      outlines.set(i, await outline(f, (n) => progress((read += n) / total)));
      this.old.set(i, { size: f.size, modified: f.lastModified });
    }
    return outlines;
  }

  private async extend(at: number) {
    await this.pen.open(this.file!, at);
    this.out = true;
    this.at = at;
    this.kept = Date.now();
  }

  async open(f: Item, index: number) {
    let path = f.name;
    const old = this.old.get(index);
    if (old) {
      this.file = await this.find(path);
      const now = await this.file.getFile();
      if (now.size !== old.size || now.lastModified !== old.modified)
        throw new Error(`“${path}” was changed by something else.`);
      this.was = old;
      this.at = 0;
      return this.onopen({ file: index, path, update: true });
    }
    if (this.place.kind === 'file') {
      this.file = this.place;
      await (await this.file.createWritable()).close(); // empties a file that is being replaced
    } else {
      const parts = f.name.split('/');
      const base = parts.pop()!;
      const dir = await this.folder(parts, true);
      const name = await free(dir, base);
      this.file = await dir.getFileHandle(name, { create: true });
      path = [...parts, name].join('/');
    }
    this.onopen({ file: index, path, update: this.updating });
    await this.extend(0);
  }

  /**
   * Goes back to a file from an earlier visit and returns how much of it is there.
   * `left` says how much the browser was still saving when that visit ended.
   */
  async reopen({ path }: Progress, size: number, left?: Left) {
    if (this.place.kind === 'file') this.file = this.place;
    else this.file = await this.find(path);
    const have = await this.arrived(this.file, left);
    if (have > size) throw new Error('The unfinished file has changed.');
    if (have < size) await this.extend(have);
    else this.file = undefined;
    return have;
  }

  private async arrived(file: FileSystemFileHandle, left?: Left) {
    const until = left ? left.when + 5000 + left.at * CHECK * 2 : 0;
    let have = (await file.getFile()).size;
    while (left && have < left.at && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 400));
      have = (await file.getFile()).size;
    }
    return have;
  }
  /** Waits until the browser has finished saving a file from an earlier visit. */
  async rest({ path }: Progress, left?: Left) {
    if (left) await this.arrived(await this.find(path), left).catch(() => {});
  }

  /** Gathers small pieces, because a page that closes in the middle of a write loses more. */
  async write(b: Bytes) {
    this.waiting.push(b);
    this.held += b.length;
    if (this.held >= BLOCK) await this.flush();
  }
  private async flush() {
    if (!this.held) return;
    await this.pausing;
    const b = this.waiting.length === 1 ? this.waiting[0] : join(...this.waiting);
    this.waiting = [];
    this.held = 0;
    this.busy = true;
    if (!this.out) await this.extend(this.at); // an update that found its first difference
    await this.pen.write(b);
    this.busy = false;
    this.at += b.length;
    const now = Date.now();
    if (this.was) return; // saving now would leave a mix of two versions
    if (now - this.kept < Math.max(SOONEST, this.at * this.cost * SHARE)) return;
    await this.settle();
    await this.extend(this.at);
    this.cost = (Date.now() - now) / this.at;
  }
  async skip(size: number) {
    await this.flush();
    if (!this.was || this.at + size > this.was.size) throw new Error('The sender’s files don’t match.');
    this.at += size;
    if (this.out) await this.pen.seek(this.at);
  }
  private async settle() {
    if (this.out) await this.pen.close();
    this.out = false;
  }
  async close() {
    await this.flush();
    if (this.was && this.at < this.was.size) {
      if (!this.out) await this.extend(this.at);
      await this.pen.truncate(this.at);
    }
    await this.settle();
    this.file = this.was = undefined; // complete, so `abort` must not remove it
  }
  async finish() {
    this.pen.stop();
  }

  /** Keeps what has been written. */
  async keep() {
    if (this.was) return this.abort();
    await this.close().catch(() => {});
    this.pen.stop();
  }
  /**
   * For when someone may be leaving. Saves what there is, and starts no new write for a moment. Returns whether a write
   * was still going on: if the page goes before that's over, only what was saved along the way is left.
   */
  pause() {
    this.pausing = new Promise((r) => setTimeout(r, 3000));
    if (this.out && !this.was) this.pen.save();
    return this.busy;
  }
  /** For when the page is closing. The browser finishes saving after the page is gone. */
  leave(): Left | undefined {
    if (!this.out || this.was) return undefined;
    this.pen.save();
    return { at: this.at, when: Date.now() };
  }
  /** Removes the file that was being written, or leaves it as it was if it's an update. */
  async abort() {
    if (this.out) await this.pen.abort().catch(() => {});
    this.pen.stop();
    this.out = false;
    if (!this.was) await this.file?.remove?.().catch(() => {});
  }
}

const allowed = async (place: Place) => {
  // Chrome asks separately before a site may write, and only soon after a click. Waiting for the first file is too late.
  if ((await place.requestPermission({ mode: 'readwrite' })) !== 'granted')
    throw new Error('Try again, and choose Save changes when your browser asks.');
};

/** Saves the files as they are, folders included, never overwriting what is there. */
export async function saveToFolder() {
  const root = await window.showDirectoryPicker!({ mode: 'readwrite', id: 'haul' });
  await allowed(root);
  return new Disk(root);
}

/** Must be called from a click. Carries on in a place chosen on an earlier visit. */
export async function saveAgain(place: Place, progress: Progress, size: number, left?: Left) {
  await allowed(place);
  const sink = new Disk(place);
  if (!progress.update) return { sink, have: await sink.reopen(progress, size, left) };
  await sink.rest(progress, left); // what is there gets compared again
  return { sink };
}
