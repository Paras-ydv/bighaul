// Turns bytes arriving in the page into an ordinary browser download.
// Only answers /save/<id>; it caches and stores nothing.

const downloads = new Map();

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('message', (e) => {
  if (!e.data?.id) return;
  const port = e.ports[0];
  downloads.set(e.data.id, { ...e.data, port });
  port.postMessage('ready');
});

self.addEventListener('fetch', (e) => {
  const id = new URL(e.request.url).pathname.split('/')[2];
  const d = downloads.get(id);
  if (!d) return;
  downloads.delete(id);

  let give;
  const stream = new ReadableStream(
    {
      start(controller) {
        d.port.onmessage = ({ data }) => {
          if (data === 'end') controller.close();
          else if (data === 'abort') controller.error(new Error('Transfer stopped'));
          else controller.enqueue(data);
          give?.();
        };
      },
      pull() {
        d.port.postMessage('pull');
        return new Promise((resolve) => {
          give = resolve;
        });
      },
      cancel() {
        d.port.postMessage('cancel');
      },
    },
    { highWaterMark: 1 },
  );

  const encoded = encodeURIComponent(d.name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  e.respondWith(
    new Response(stream, {
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename*=UTF-8''${encoded}`,
        'content-length': String(d.size),
        'x-content-type-options': 'nosniff',
      },
    }),
  );
});
