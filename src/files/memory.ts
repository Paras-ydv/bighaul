// Unfinished transfers, kept in this browser's own database so they survive closing the page.
// Nothing here is ever sent anywhere, and file contents are never copied into it.

export type Kind = 'receiving' | 'sending' | 'request';
const DAYS = 7;

const database = () =>
  new Promise<IDBDatabase>((ok, no) => {
    const r = indexedDB.open('haul', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('unfinished');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });

async function run<T>(mode: IDBTransactionMode, ask: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const db = await database();
    try {
      return await new Promise<T>((ok, no) => {
        const t = db.transaction('unfinished', mode);
        const r = ask(t.objectStore('unfinished'));
        t.oncomplete = () => ok(r.result);
        t.onabort = () => no(t.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return undefined; // private windows may refuse; transfers still work, they just can't be continued
  }
}

export const remember = (kind: Kind, id: string, value: object) =>
  run('readwrite', (s) => s.put({ ...value, id, when: Date.now() }, `${kind}:${id}`));
export const forget = (kind: Kind, id: string) => run('readwrite', (s) => s.delete(`${kind}:${id}`));

/** Everything of one kind, newest first. Old entries are removed on the way. */
export async function recallAll<T>(kind: Kind): Promise<(T & { id: string; when: number })[]> {
  const range = IDBKeyRange.bound(`${kind}:`, `${kind};`);
  const all = ((await run('readonly', (s) => s.getAll(range))) ?? []) as (T & { id: string; when: number })[];
  const fresh = all.filter((x) => Date.now() - x.when < DAYS * 864e5);
  for (const x of all) if (!fresh.includes(x)) void forget(kind, x.id);
  return fresh.sort((a, b) => b.when - a.when);
}
export const recall = async <T>(kind: Kind, id: string) => (await recallAll<T>(kind)).find((x) => x.id === id);

/** Marks a transfer as open in this tab. The browser lets go of it when the tab closes. Returns a way to let go sooner. */
export function hold(name: string) {
  let release = () => {};
  void navigator.locks?.request(name, () => new Promise<void>((r) => (release = r)));
  return () => release();
}
export async function heldElsewhere(name: string) {
  const held = async () => !!(await navigator.locks?.query())?.held?.some((l) => l.name === name);
  // A page that is reloading or has crashed takes a moment to let go, longer on a busy computer.
  for (let i = 0; i < 16; i++) {
    if (!(await held())) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
  return true;
}
