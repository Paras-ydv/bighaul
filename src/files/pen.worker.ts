import { type Act, Pen } from './pen.ts';

const pen = new Pen();

onmessage = async ({ data }: MessageEvent<{ id: number; act: Act; with: unknown[] }>) => {
  let error: unknown;
  try {
    await (pen[data.act] as (...a: unknown[]) => unknown)(...data.with);
  } catch (e) {
    error = e;
  }
  postMessage({ id: data.id, error });
};
