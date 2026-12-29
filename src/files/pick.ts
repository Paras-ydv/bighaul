// Files on their way in: chosen, dropped or pasted.

export const MAX_FILES = 5000;
export const TOO_MANY = `One transfer can hold ${MAX_FILES.toLocaleString()} files. Zip the folder and send the ZIP instead.`;
export interface Picked {
  name: string;
  file: File;
  /** The name before it was made safe and unique. */
  original?: string;
  /** Set when it was typed or pasted, so the recipient can copy it without saving a file. */
  text?: string;
}
const LONGEST_TEXT = 20_000; // shown on the page; more than this is only a file

const wanted = (file: File) => file.name !== '.DS_Store';

export const fromInput = (input: HTMLInputElement): Picked[] =>
  [...input.files!].filter(wanted).map((file) => ({ name: file.webkitRelativePath || file.name, file }));

/** Walks dropped folders. Must be called before the drop event ends. */
export async function fromDrop(data: DataTransfer): Promise<Picked[]> {
  const out: Picked[] = [];
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (out.length > MAX_FILES) return;
    if (entry.isFile) {
      const file = await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no));
      if (wanted(file)) out.push({ name: path + file.name, file });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
      if (!batch.length) break;
      for (const e of batch) await walk(e, `${path}${entry.name}/`);
    }
  };
  // Entries must be collected before the first await.
  const entries = [...data.items].map((i) => i.webkitGetAsEntry()).filter((e) => !!e);
  for (const e of entries) await walk(e, '');
  return out;
}

export function fromText(text: string): Picked {
  const file = new File([text], 'Text.txt', { type: 'text/plain' });
  return { name: file.name, file, text: text.length <= LONGEST_TEXT ? text : undefined };
}

/** Pasted files, or pasted text as a text file. */
export function fromPaste(data: DataTransfer | null): Picked[] {
  const files = [...(data?.files ?? [])];
  const text = data?.getData('text/plain');
  if (!files.length && text) return [fromText(text)];
  return files.map((file) => ({ name: file.name, file }));
}

/** Adds files that are not already in the list. */
export function merge(have: Picked[], more: Picked[]): Picked[] {
  const key = (p: Picked) => `${p.name}|${p.file.size}|${p.file.lastModified}`;
  const known = new Set(have.map(key));
  return [...have, ...more.filter((p) => !known.has(key(p)))];
}
