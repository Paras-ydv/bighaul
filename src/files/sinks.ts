// Where received bytes go. Nothing here holds more than a few megabytes in memory.

import type { Item } from '../transfer/peer.ts';
import { crc32, ZipWriter, zipSize } from './zip.ts';

type Bytes = Uint8Array<ArrayBuffer>;

export interface Sink {
  oncancel: () => void;
  open(file: Item): Promise<void>;
  write(b: Bytes): Promise<void>;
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

/** Saves the files as they are, folders included, never overwriting what is there. */
export async function saveToFolder(): Promise<Sink> {
  const root = await window.showDirectoryPicker!({ mode: 'readwrite', id: 'haul' });
  // Chrome asks separately before a site may write, and only soon after a click. Waiting for the first file is too late.
  if ((await root.requestPermission({ mode: 'readwrite' })) !== 'granted')
    throw new Error('Try again, and choose Save changes when your browser asks.');
  let out: FileSystemWritableFileStream | undefined;
  return {
    oncancel: () => {},
    async open(f) {
      const parts = f.name.split('/');
      const base = parts.pop()!;
      let dir = root;
      for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
      out = await (await dir.getFileHandle(await free(dir, base), { create: true })).createWritable();
    },
    write: (b) => out!.write(b),
    async close() {
      await out!.close();
      out = undefined;
    },
    finish: async () => {},
    abort: async () => {
      await out?.abort().catch(() => {});
    },
  };
}
