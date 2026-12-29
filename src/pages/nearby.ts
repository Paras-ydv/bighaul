import { fromInput, MAX_FILES, TOO_MANY } from '../files/pick.ts';
import { Nearby } from '../transfer/nearby.ts';
import type { Device } from '../transfer/room.ts';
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
  const name = h('input', { id: 'device', maxLength: 40, autocomplete: 'off', spellcheck: false, value: n.name });
  name.setAttribute('aria-describedby', 'device-hint');
  const saved = h('span', { role: 'status' });
  const rename = () => {
    const now = name.value.trim() || n.name;
    name.value = now;
    if (now === n.name) return;
    n.rename(now);
    saved.textContent = 'Saved. ';
  };
  name.onchange = rename; // also when they tap somewhere else
  name.oninput = () => (saved.textContent = '');
  const notice = h('p', { class: 'notice', role: 'alert', hidden: true });

  let to: Addressee | undefined;
  let target: Device;
  const files = h('input', { type: 'file', multiple: true, hidden: true, id: 'files' });
  const folder = h('input', { type: 'file', hidden: true, id: 'folder' });
  folder.webkitdirectory = true;
  for (const input of [files, folder])
    input.onchange = () => {
      const picked = fromInput(input);
      input.value = '';
      if (!picked.length) return;
      notice.hidden = picked.length <= MAX_FILES;
      notice.textContent = TOO_MANY;
      if (!notice.hidden) return;
      const { name, key } = target;
      to = {
        name,
        sender: n.name,
        deliver: (gift) => n.give(key, gift),
        leave: () => location.reload(),
      };
      send(app, to, picked);
    };
  const choose = (input: HTMLInputElement, d: Device) => () => {
    target = d;
    input.click();
  };
  // Phones have no folder chooser.
  const folders = !matchMedia('(pointer: coarse)').matches;

  app.replaceChildren(
    harbour.el,
    notice,
    files,
    folder,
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
          'Open this page on the other device too, on the same Wi-Fi. Each device shows its own name here.',
        ),
        h(
          'form',
          {
            class: 'field',
            onsubmit: (e: Event) => {
              e.preventDefault();
              rename();
            },
          },
          h('label', { htmlFor: 'device' }, 'This device’s name'),
          h('div', { class: 'join' }, name, h('button', {}, 'Save')),
          h(
            'p',
            { class: 'hint', id: 'device-hint' },
            saved,
            'Use one they’ll recognise, like “Priya’s phone”. Anyone on this internet connection with this page open can see it.',
          ),
        ),
        devices,
      ),
      h('section', { class: 'sheet' }, h('h2', {}, 'Files for you'), list.el, alert.button),
    ),
  );
  document.title = 'Nearby devices · Haul';

  n.onchange = () => {
    if (to) return;
    status.textContent = !n.online
      ? 'Connecting…'
      : n.devices.length
        ? 'Who do you want to send to?'
        : 'Looking for devices…';
    devices.replaceChildren(
      ...n.devices.map((d) =>
        h(
          'li',
          {},
          h('span', {}, h('b', {}, d.name), h('small', {}, d.kind)),
          h(
            'div',
            { class: 'row' },
            h('button', { type: 'button', class: 'primary', onclick: choose(files, d) }, 'Send files'),
            folders && h('button', { type: 'button', onclick: choose(folder, d) }, 'Send a folder'),
          ),
        ),
      ),
    );
  };
  n.ontook = () => to?.ontook?.();
  n.ongift = (from, gift) => {
    const who = gift.sender && gift.sender !== from.name ? `${gift.sender} (${from.name})` : from.name;
    if (list.add(gift, who)) alert.tell(`${who} wants to send you files.`);
  };
  n.onchange();
  await n.open();
}
