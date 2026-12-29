import { Nearby } from '../transfer/nearby.ts';
import { alerts, incoming } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import { Harbour } from '../ui/harbour.ts';
import { send, type Addressee } from './send.ts';

/** Shows devices on the same connection, sends to them and receives from them. */
export async function nearby(app: HTMLElement) {
  const harbour = new Harbour();
  harbour.crossing('You', 'Nearby');
  harbour.load([1]);
  const status = h('h1', { role: 'status' });
  const devices = h('ul', { class: 'devices' });
  const list = incoming('Files that nearby devices send will show up here.');
  const alert = alerts('Notify me when files arrive');
  const n = new Nearby();
  app.replaceChildren(
    harbour.el,
    h(
      'div',
      { class: 'below' },
      h(
        'section',
        { class: 'sheet' },
        h('a', { href: '/', class: 'button back' }, '← Back'),
        status,
        h(
          'p',
          { class: 'soft' },
          'Open this page on the other device too, on the same Wi-Fi. Then choose who to send to.',
        ),
        devices,
      ),
      h(
        'section',
        { class: 'sheet' },
        h('h2', {}, `You are ${n.name}`),
        h('p', { class: 'hint' }, 'Anyone on this internet connection with this page open can see that name.'),
        list.el,
        alert.button,
      ),
    ),
  );
  document.title = 'Nearby devices · Haul';

  let to: Addressee | undefined;
  n.onchange = () => {
    if (to) return;
    status.textContent = !n.online ? 'Connecting…' : n.devices.length ? 'Nearby devices' : 'Looking for devices…';
    devices.replaceChildren(
      ...n.devices.map((d) =>
        h(
          'li',
          {},
          h('span', {}, h('b', {}, d.name), h('small', {}, d.kind)),
          h(
            'button',
            {
              type: 'button',
              class: 'primary',
              onclick: () => {
                to = { name: d.name, deliver: (gift) => void n.give(d, gift) };
                send(app, to);
              },
            },
            'Send files',
          ),
        ),
      ),
    );
  };
  n.ontook = () => to?.ontook?.();
  n.ongift = (from, gift) => {
    const name = gift.sender ? `${gift.sender} (${from.name})` : from.name;
    if (list.add(gift, name)) alert.tell(`${name} wants to send you files.`);
  };
  n.onchange();
  await n.open();
}
