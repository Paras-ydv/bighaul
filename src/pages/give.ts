import { Receiver } from '../transfer/guest.ts';
import type { Gift } from '../transfer/peer.ts';
import { h } from '../ui/dom.ts';
import { Harbour } from '../ui/harbour.ts';
import { send, type Addressee } from './send.ts';

/** Opened from someone's request link: finds them, then sends as usual. */
export function give(app: HTMLElement, room: string, secret: string) {
  const r = new Receiver(room, secret);
  const harbour = new Harbour();
  harbour.welcome();
  app.replaceChildren(harbour.el);
  document.title = 'Send files · Haul';
  const tell = (title: string, text: string) =>
    harbour.over.replaceChildren(h('h1', {}, title), h('p', { role: 'status' }, text));

  let gift: Gift | undefined;
  let to: Addressee | undefined;
  r.ontook = () => {
    gift = undefined;
    to?.ontook?.();
  };
  const paint = () => {
    if (r.state === 'offered' && r.manifest?.ask) {
      if (!to) {
        to = {
          name: r.manifest.sender || 'them',
          note: r.manifest.note,
          deliver: (g) => {
            gift = g;
            if (r.state === 'offered') r.give(g);
          },
        };
        send(app, to);
      } else if (gift) r.give(gift); // they were away and have come back
      return;
    }
    if (to) return;
    if (r.state === 'connecting') tell('Finding them…', 'This only takes a moment.');
    else if (r.state === 'away')
      tell('They aren’t here yet', 'Their page has to be open. Keep this one open too, and it will connect.');
    else if (r.state === 'failed') tell('This request has ended', 'Ask them for a new link.');
  };
  r.onchange = paint;
  paint();
}
