import { counter } from './counter.ts';

export { Counter } from './counter.ts';
export { Lobby } from './lobby.ts';
export { Room } from './room.ts';

const hash = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');

// Kept in memory so a busy home page rarely wakes the counter.
let hauled = { bytes: 0, transfers: 0, until: 0 };

/** Devices behind one router share an IPv4 address, or the first half of an IPv6 one. */
function network(ip: string) {
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.split('::');
  const left = head.split(':');
  const right = tail ? tail.split(':') : [];
  const gap = ip.includes('::') ? Array(Math.max(0, 8 - left.length - right.length)).fill('0') : [];
  return [...left, ...gap, ...right]
    .slice(0, 4)
    .map((x) => parseInt(x || '0', 16).toString(16))
    .join(':');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/api/hauled') {
      if (Date.now() > hauled.until) hauled = { ...(await counter(env).total()), until: Date.now() + 10_000 };
      const { bytes, transfers } = hauled;
      return Response.json({ bytes, transfers }, { headers: { 'cache-control': 'public, max-age=10' } });
    }

    const room = url.pathname.match(/^\/ws\/([0-9a-f]{32}|nearby)$/)?.[1];
    if (!room || req.headers.get('upgrade') !== 'websocket') return new Response('Not found', { status: 404 });
    if (req.headers.get('origin') !== url.origin) return new Response('Forbidden', { status: 403 });
    const ip = req.headers.get('cf-connecting-ip') ?? 'local';
    const { success } = await env.LIMITER.limit({ key: ip });
    if (!success) return new Response('Too many connections', { status: 429 });

    if (room === 'nearby') return env.LOBBY.get(env.LOBBY.idFromName(await hash(network(ip)))).fetch(req);

    // The room's name is the hash of the host's token, so the host can be
    // recognised without the server remembering anything.
    const token = url.searchParams.get('token');
    if (token !== null && (await hash(token)).slice(0, 32) !== room) return new Response('Forbidden', { status: 403 });
    return env.ROOM.get(env.ROOM.idFromName(room)).fetch(req);
  },
} satisfies ExportedHandler<Env>;
