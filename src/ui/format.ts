export function size(n: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 999.5 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${i === 0 || n >= 100 ? Math.round(n) : n.toFixed(n >= 10 ? 1 : 2)} ${units[i]}`;
}

export function duration(s: number) {
  if (!Number.isFinite(s)) return '';
  if (s < 60) return `${Math.max(1, Math.ceil(s))} sec`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} hr ${m % 60} min`;
}

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const percent = (at: number, total: number) => (total ? Math.min(100, Math.floor((at / total) * 100)) : 100);

/** Transfer speed over the last few seconds. */
export class Speed {
  private marks: [number, number][] = [];
  add(at: number) {
    const now = performance.now();
    const last = this.marks.at(-1);
    if (last && now - last[0] < 200) return;
    this.marks.push([now, at]);
    while (this.marks.length > 2 && now - this.marks[0][0] > 6000) this.marks.shift();
  }
  reset() {
    this.marks = [];
  }
  get perSecond() {
    if (this.marks.length < 2) return 0;
    const [t0, a0] = this.marks[0];
    const [t1, a1] = this.marks.at(-1)!;
    return Math.max(0, ((a1 - a0) / (t1 - t0)) * 1000);
  }
}
