/** Makes names safe to save and unique, whoever they came from. */
export function cleanNames<T extends { name: string }>(files: T[]): (T & { original: string })[] {
  const seen = new Set<string>();
  return files.map((f) => {
    const path =
      String(f.name)
        .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/[\\:*?"<>|]/g, '_')
        .split('/')
        .map((p) => p.trim().replace(/\.+$/, ''))
        .filter(Boolean)
        .join('/') || 'untitled';
    const dot = path.lastIndexOf('.');
    const cut = dot > path.lastIndexOf('/') + 1 ? dot : path.length;
    let name = path;
    for (let i = 1; seen.has(name.toLowerCase()); i++) name = `${path.slice(0, cut)} (${i})${path.slice(cut)}`;
    seen.add(name.toLowerCase());
    return { ...f, original: (f as { original?: string }).original ?? f.name, name };
  });
}
