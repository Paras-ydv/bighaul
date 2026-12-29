import { DurableObject } from 'cloudflare:workers';

/** One number: the bytes everyone has received. It is the only thing Haul stores. */
export class Counter extends DurableObject<Env> {
  async add(bytes: number) {
    await this.ctx.storage.put('bytes', (await this.total()) + bytes);
  }
  async total() {
    return (await this.ctx.storage.get<number>('bytes')) ?? 0;
  }
}

export const counter = (env: Env) => env.COUNTER.get(env.COUNTER.idFromName('everyone'));
