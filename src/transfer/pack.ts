type Bytes = Uint8Array<ArrayBuffer>;

const through = async (b: Bytes, t: CompressionStream | DecompressionStream): Promise<Bytes> =>
  new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(t)).arrayBuffer());

export const canPack = 'CompressionStream' in globalThis;
export const deflate = (b: Bytes) => through(b, new CompressionStream('deflate-raw'));

/** Unpacks to exactly `size` bytes. Stops early if there would be more, so a small message can't fill the memory. */
export async function inflate(b: Bytes, size: number): Promise<Bytes> {
  const out = new Uint8Array(size);
  let at = 0;
  const reader = new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  for (let r; !(r = await reader.read()).done; at += r.value.length) {
    if (at + r.value.length > size) throw new Error('Too much data');
    out.set(r.value, at);
  }
  if (at !== size) throw new Error('Too little data');
  return out;
}

const WORTH = 0.9; // smaller than this share of the original, or it is sent as it is
const SAMPLE = 128 * 1024;

/** Compresses blocks on two background threads. Photos, videos and archives don't shrink, so those are left alone. */
export class Packer {
  private workers: Worker[] = [];
  private jobs = new Map<number, (out?: Bytes) => void>();
  private count = 0;

  private run(b: Bytes) {
    if (!this.workers.length)
      this.workers = [0, 1].map(() => {
        const w = new Worker(new URL('./pack.worker.ts', import.meta.url), { type: 'module' });
        w.onmessage = ({ data }) => {
          this.jobs.get(data.id)?.(data.out);
          this.jobs.delete(data.id);
        };
        w.onerror = () => {
          for (const done of this.jobs.values()) done();
          this.jobs.clear();
        };
        return w;
      });
    const id = this.count++;
    return new Promise<Bytes | undefined>((done) => {
      this.jobs.set(id, done);
      this.workers[id % this.workers.length].postMessage({ id, b });
    });
  }

  /** The packed block, or nothing if it isn't worth it. A small sample decides, so the rest costs nothing. */
  async pack(b: Bytes): Promise<Bytes | undefined> {
    if (b.length < 1024) return undefined;
    if (b.length > SAMPLE * 2) {
      const middle = (b.length - SAMPLE) >> 1;
      const sample = await this.run(b.subarray(middle, middle + SAMPLE).slice());
      if (!sample || sample.length > SAMPLE * WORTH) return undefined;
    }
    const out = await this.run(b);
    return out && out.length < b.length * WORTH ? out : undefined;
  }

  close() {
    for (const w of this.workers) w.terminate();
    for (const done of this.jobs.values()) done();
    this.jobs.clear();
  }
}
