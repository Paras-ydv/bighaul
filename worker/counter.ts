import { DurableObject } from 'cloudflare:workers';

/** Two numbers: how many transfers have finished, and the bytes they moved. They are the only things Haul stores. */
export class Counter extends DurableObject<Env> {
  async add(bytes: number) {
    const now = await this.total();
    await this.ctx.storage.put({ bytes: now.bytes + bytes, transfers: now.transfers + 1 });
  }
  async total() {
    const kept = await this.ctx.storage.get<number>(['bytes', 'transfers']);
    return { bytes: kept.get('bytes') ?? 0, transfers: kept.get('transfers') ?? 0 };
  }
}

export const counter = (env: Env) => env.COUNTER.get(env.COUNTER.idFromName('everyone'));
