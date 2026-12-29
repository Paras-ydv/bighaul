import '@fontsource-variable/archivo/wdth.css';
import './style.css';

const app = document.getElementById('app')!;
const link = location.hash.match(/^#([0-9a-f]{32})\.([\w-]{22})$/);

const ask = location.hash.match(/^#ask\.([0-9a-f]{32})\.([\w-]{22})$/);

if (link) void import('./pages/receive.ts').then((m) => m.receive(app, link[1], link[2]));
else if (ask) void import('./pages/give.ts').then((m) => m.give(app, ask[1], ask[2]));
else if (location.hash === '#request') void import('./pages/request.ts').then((m) => m.request(app));
else if (location.hash === '#nearby') void import('./pages/nearby.ts').then((m) => m.nearby(app));
else void import('./pages/send.ts').then((m) => m.send(app));

// Opening another link in the same tab should start over.
addEventListener('hashchange', () => location.reload());
