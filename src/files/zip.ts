// Writes a stored (uncompressed) ZIP as data arrives. Sizes are known up front,
// so the archive's exact length is too; each CRC follows its file.

const MAX32 = 0xffffffff;
const enc = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

function record(size: number, write: (v: DataView, b: Bytes) => void): Bytes {
  const b = new Uint8Array(size);
  write(new DataView(b.buffer), b);
  return b;
}
const u64 = (v: DataView, at: number, n: number) => v.setBigUint64(at, BigInt(n), true);

const TABLES = Array.from({ length: 8 }, () => new Uint32Array(256));
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  TABLES[0][i] = c;
}
for (let t = 1; t < 8; t++)
  for (let i = 0; i < 256; i++) TABLES[t][i] = (TABLES[t - 1][i] >>> 8) ^ TABLES[0][TABLES[t - 1][i] & 255];

/** CRC-32, eight bytes at a time. */
export function crc32(b: Uint8Array, crc = 0): number {
  const [t0, t1, t2, t3, t4, t5, t6, t7] = TABLES;
  let c = ~crc;
  let i = 0;
  for (const end = b.length - 7; i < end; i += 8) {
    c ^= b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);
    c =
      t7[c & 255] ^
      t6[(c >>> 8) & 255] ^
      t5[(c >>> 16) & 255] ^
      t4[c >>> 24] ^
      t3[b[i + 4]] ^
      t2[b[i + 5]] ^
      t1[b[i + 6]] ^
      t0[b[i + 7]];
  }
  for (; i < b.length; i++) c = (c >>> 8) ^ t0[(c ^ b[i]) & 255];
  return ~c >>> 0;
}

export class ZipWriter {
  offset = 0;
  private central: Bytes[] = [];
  private current?: { name: Bytes; size: number; at: number };
  private time: number;
  private day: number;

  constructor(date = new Date()) {
    this.time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    this.day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  }

  /** Header to write before a file's bytes. */
  begin(path: string, size: number): Bytes {
    const name = enc.encode(path);
    const big = size >= MAX32;
    this.current = { name, size, at: this.offset };
    const head = record(30 + name.length + (big ? 20 : 0), (v, b) => {
      v.setUint32(0, 0x04034b50, true);
      v.setUint16(4, big ? 45 : 20, true);
      v.setUint16(6, 0x0808, true); // UTF-8 name, CRC follows the data
      v.setUint16(10, this.time, true);
      v.setUint16(12, this.day, true);
      v.setUint32(18, big ? MAX32 : size, true);
      v.setUint32(22, big ? MAX32 : size, true);
      v.setUint16(26, name.length, true);
      v.setUint16(28, big ? 20 : 0, true);
      b.set(name, 30);
      if (big) {
        const x = 30 + name.length;
        v.setUint16(x, 1, true);
        v.setUint16(x + 2, 16, true);
        u64(v, x + 4, size);
        u64(v, x + 12, size);
      }
    });
    this.offset += head.length + size;
    return head;
  }

  /** Trailer to write after a file's bytes. */
  end(crc: number): Bytes {
    const { name, size, at } = this.current!;
    const big = size >= MAX32;
    const far = at >= MAX32;
    const fields = [...(big ? [size, size] : []), ...(far ? [at] : [])];
    const extra = fields.length ? 4 + fields.length * 8 : 0;
    this.central.push(
      record(46 + name.length + extra, (v, b) => {
        v.setUint32(0, 0x02014b50, true);
        v.setUint16(4, (3 << 8) | 45, true);
        v.setUint16(6, extra ? 45 : 20, true);
        v.setUint16(8, 0x0808, true);
        v.setUint16(12, this.time, true);
        v.setUint16(14, this.day, true);
        v.setUint32(16, crc, true);
        v.setUint32(20, big ? MAX32 : size, true);
        v.setUint32(24, big ? MAX32 : size, true);
        v.setUint16(28, name.length, true);
        v.setUint16(30, extra, true);
        v.setUint32(38, (0o100644 << 16) >>> 0, true);
        v.setUint32(42, far ? MAX32 : at, true);
        b.set(name, 46);
        if (extra) {
          const x = 46 + name.length;
          v.setUint16(x, 1, true);
          v.setUint16(x + 2, extra - 4, true);
          fields.forEach((n, i) => u64(v, x + 4 + i * 8, n));
        }
      }),
    );
    const tail = record(big ? 24 : 16, (v) => {
      v.setUint32(0, 0x08074b50, true);
      v.setUint32(4, crc, true);
      if (big) {
        u64(v, 8, size);
        u64(v, 16, size);
      } else {
        v.setUint32(8, size, true);
        v.setUint32(12, size, true);
      }
    });
    this.offset += tail.length;
    return tail;
  }

  /** Directory that closes the archive. */
  finish(): Bytes {
    const start = this.offset;
    const count = this.central.length;
    const length = this.central.reduce((n, c) => n + c.length, 0);
    const end = start + length;
    const big = start >= MAX32 || length >= MAX32 || count >= 0xffff;
    const out = record(length + (big ? 76 : 0) + 22, (v, b) => {
      let x = 0;
      for (const c of this.central) {
        b.set(c, x);
        x += c.length;
      }
      if (big) {
        v.setUint32(x, 0x06064b50, true);
        u64(v, x + 4, 44);
        v.setUint16(x + 12, 45, true);
        v.setUint16(x + 14, 45, true);
        u64(v, x + 24, count);
        u64(v, x + 32, count);
        u64(v, x + 40, length);
        u64(v, x + 48, start);
        v.setUint32(x + 56, 0x07064b50, true);
        u64(v, x + 64, end);
        v.setUint32(x + 72, 1, true);
        x += 76;
      }
      v.setUint32(x, 0x06054b50, true);
      v.setUint16(x + 8, Math.min(count, 0xffff), true);
      v.setUint16(x + 10, Math.min(count, 0xffff), true);
      v.setUint32(x + 12, big ? MAX32 : length, true);
      v.setUint32(x + 16, big ? MAX32 : start, true);
    });
    this.offset += out.length;
    return out;
  }
}

export function zipSize(files: { name: string; size: number }[]) {
  const zip = new ZipWriter();
  for (const f of files) {
    zip.begin(f.name, f.size);
    zip.end(0);
  }
  zip.finish();
  return zip.offset;
}
