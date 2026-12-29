// Finds the parts of a file that the other side already has, so they needn't be sent.
// The idea comes from rsync. This is simpler: blocks are compared only at the same place in the file,
// which finds changed and added parts but not ones that have moved.

type Bytes = Uint8Array<ArrayBuffer>;
export const PIECE = 1024 ** 2;
const SHORT = 16; // bytes kept of each hash: a false match is about as likely as guessing a key
const READ = 8 * PIECE;

const hash = async (b: Bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', b)).subarray(0, SHORT);

/** Hashes of every whole or final piece of a block that starts at a multiple of `PIECE`. */
const hashes = (b: Bytes) =>
  Promise.all(
    Array.from({ length: Math.ceil(b.length / PIECE) }, (_, i) => hash(b.subarray(i * PIECE, (i + 1) * PIECE))),
  );

/** One short hash for every megabyte of a file. */
export async function outline(file: Blob, progress: (bytes: number) => void): Promise<Bytes> {
  const out = new Uint8Array(Math.ceil(file.size / PIECE) * SHORT);
  for (let at = 0; at < file.size; at += READ) {
    const b = new Uint8Array(await file.slice(at, at + READ).arrayBuffer());
    (await hashes(b)).forEach((x, i) => out.set(x, (at / PIECE + i) * SHORT));
    progress(b.length);
  }
  return out;
}

/** Splits a block into runs that are the same on the other side and runs that aren't. */
export async function compare(b: Bytes, at: number, theirs: Bytes) {
  const runs: { from: number; to: number; same: boolean }[] = [];
  (await hashes(b)).forEach((x, i) => {
    const k = (at / PIECE + i) * SHORT;
    const same = k + SHORT <= theirs.length && x.every((v, j) => v === theirs[k + j]);
    const from = i * PIECE;
    const to = Math.min(b.length, from + PIECE);
    const last = runs.at(-1);
    if (last?.same === same) last.to = to;
    else runs.push({ from, to, same });
  });
  return runs;
}
