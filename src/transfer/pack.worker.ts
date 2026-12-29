import { deflate } from './pack.ts';

// Compressing takes long enough to make a page stutter, so it happens here.
onmessage = async ({ data }: MessageEvent<{ id: number; b: Uint8Array<ArrayBuffer> }>) => {
  const out = await deflate(data.b);
  postMessage({ id: data.id, out }, { transfer: [out.buffer] });
};
