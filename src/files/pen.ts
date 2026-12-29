type Bytes = Uint8Array<ArrayBuffer>;

/**
 * Writes one file at a time. Chrome keeps what was written only once the file is closed, and loses it if the page goes
 * away in the middle of a write. So this runs in the background (`pen.worker.ts`), where it carries on while the browser
 * asks “Leave site?”, and `save` closes the file as soon as the current write is over.
 */
export class Pen {
  private file?: FileSystemFileHandle;
  private out?: FileSystemWritableFileStream;
  private at = 0;
  private busy = false;
  private leaving = false;
  private closing?: Promise<void>;

  async open(file: FileSystemFileHandle, at: number) {
    this.file = file;
    this.at = at;
    this.leaving = false;
    this.closing = undefined;
    await this.use(async () => {});
  }

  private async use(work: (out: FileSystemWritableFileStream) => Promise<void>) {
    this.busy = true;
    try {
      if (!this.out) {
        await this.closing; // if that failed, there is a gap that must not be written past
        this.out = await this.file!.createWritable({ keepExistingData: true });
        if (this.at) await this.out.seek(this.at);
      }
      await work(this.out);
    } finally {
      this.busy = false;
      if (this.leaving) this.save();
    }
  }

  write(b: Bytes) {
    return this.use(async (out) => {
      await out.write(b);
      this.at += b.length;
    });
  }
  seek(at: number) {
    return this.use(async (out) => {
      await out.seek(at);
      this.at = at;
    });
  }
  truncate(size: number) {
    return this.use((out) => out.truncate(size));
  }

  /** Closes the file as soon as possible. Writing more opens it again. */
  save() {
    this.leaving = this.busy;
    if (this.busy || !this.out) return;
    this.closing = this.out.close();
    this.closing.catch(() => {}); // whoever writes or closes next hears about it
    this.out = undefined;
  }
  async close() {
    this.save();
    await this.closing;
  }
  async abort() {
    const { out } = this;
    this.out = undefined;
    await out?.abort();
  }
}

export type Act = 'open' | 'write' | 'seek' | 'truncate' | 'save' | 'close' | 'abort';
