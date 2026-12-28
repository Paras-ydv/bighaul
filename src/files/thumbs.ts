// Small previews made on the sender's device. They travel inside the encrypted file list.

const MAX = 24;
const WIDTH = 240;
export const safeThumb = (t: unknown): t is string =>
  typeof t === 'string' && t.length < 60_000 && /^data:image\/jpeg;base64,[\w+/=]+$/.test(t);

const within = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('slow')), ms))]);

function shrink(source: CanvasImageSource, w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.min(WIDTH, w);
  c.height = Math.max(1, Math.min(WIDTH * 2, Math.round((h / w) * c.width)));
  c.getContext('2d')!.drawImage(source, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.7);
}

async function image(file: File) {
  const b = await createImageBitmap(file);
  try {
    return shrink(b, b.width, b.height);
  } finally {
    b.close();
  }
}

async function video(file: File) {
  const v = document.createElement('video');
  const url = URL.createObjectURL(file);
  try {
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    const event = (name: string) =>
      new Promise<void>((ok, no) => {
        v.addEventListener(name, () => ok(), { once: true });
        v.addEventListener('error', no, { once: true });
      });
    const loaded = event('loadeddata');
    v.src = url;
    await loaded;
    const seeked = event('seeked');
    v.currentTime = Math.min(1, (v.duration || 0) / 4);
    await seeked;
    return shrink(v, v.videoWidth, v.videoHeight);
  } finally {
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(url);
  }
}

/** Previews for the first few pictures and videos, by file index. Files that can't be read are skipped. */
export async function thumbs(files: File[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const queue = files
    .map((f, i) => ({ f, i }))
    .filter(({ f }) => (/^image\/(?!svg)/.test(f.type) && f.size < 60e6) || f.type.startsWith('video/'))
    .slice(0, MAX);
  const all = Promise.all(
    Array.from({ length: 3 }, async () => {
      for (let job; (job = queue.shift());) {
        const { f, i } = job;
        try {
          const t = await within(f.type.startsWith('video/') ? video(f) : image(f), 2500);
          if (safeThumb(t)) out.set(i, t);
        } catch {
          /* no preview for this one */
        }
      }
    }),
  );
  await within(all, 5000).catch(() => {});
  return new Map(out);
}
