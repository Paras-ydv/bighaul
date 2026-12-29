import { renderSVG } from 'uqr';
import { forget, recallAll, remember } from '../files/memory.ts';
import { Host, type Identity } from '../transfer/host.ts';
import type { Gift } from '../transfer/peer.ts';
import { alerts, copyButton, incoming } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import { Harbour } from '../ui/harbour.ts';

interface Request extends Identity {
  sender: string;
  note: string;
}

/** Makes a link that lets other people send files here. */
export async function request(app: HTMLElement) {
  const harbour = new Harbour();
  harbour.crossing('Them', 'You');
  harbour.load([1]);
  const below = h('div', { class: 'below' });
  app.replaceChildren(harbour.el, below);
  document.title = 'Ask for files · Haul';

  const [open] = await recallAll<Request>('request');
  if (open) await wait(open);
  else ask();

  function ask() {
    const sender = h('input', { id: 'sender', maxLength: 60, autocomplete: 'name', required: true });
    sender.value = localStorage.getItem('haul.name') ?? '';
    const note = h('textarea', {
      id: 'note',
      maxLength: 500,
      rows: 2,
      placeholder: 'The photos from Saturday, please',
    });
    below.replaceChildren(
      h(
        'form',
        {
          class: 'sheet',
          onsubmit: (e: Event) => {
            e.preventDefault();
            localStorage.setItem('haul.name', sender.value.trim());
            void wait({ sender: sender.value.trim(), note: note.value.trim() });
          },
        },
        h('a', { href: '/', class: 'button back' }, '← Back'),
        h('h1', {}, 'Ask someone for files'),
        h(
          'p',
          { class: 'soft' },
          'Share one link. Anyone who opens it can send files to you, straight from their browser.',
        ),
        h('div', { class: 'field' }, h('label', { htmlFor: 'sender' }, 'Your name'), sender),
        h('div', { class: 'field' }, h('label', { htmlFor: 'note' }, 'What do you need? (optional)'), note),
        h('button', { type: 'submit', class: 'primary wide' }, 'Create request link'),
      ),
    );
    sender.focus();
  }

  async function wait(r: { sender: string; note: string } & Partial<Identity>) {
    const host = new Host([], { sender: r.sender, note: r.note, files: [], ask: true }, '');
    await host.open(r.token ? (r as Request) : undefined);
    void remember('request', host.id, { ...host.identity, sender: r.sender, note: r.note } satisfies Request);
    const alert = alerts('Notify me when files arrive');
    const list = incoming('Files that people send will show up here.');
    host.ongive = (_, gift: Gift) => {
      if (list.add(gift, gift.sender || 'Someone')) alert.tell(`${gift.sender || 'Someone'} wants to send you files.`);
    };
    const status = h('h1', { role: 'status' });
    host.onchange = () => {
      status.textContent = host.online ? 'Waiting for files' : 'Connecting…';
    };
    host.onchange();
    const qr = h('div', { role: 'img', ariaLabel: 'QR code for the link' });
    qr.innerHTML = renderSVG(host.link, { border: 2 });
    const link = h('input', {
      id: 'link',
      readOnly: true,
      value: host.link,
      class: 'code',
      onfocus: () => link.select(),
    });
    const message = `${r.sender} is asking you for files.${r.note ? ` ${r.note}` : ''}\n${host.link}`;
    below.replaceChildren(
      h(
        'section',
        { class: 'sheet' },
        h('a', { href: '/', class: 'button back' }, '← Back'),
        h(
          'div',
          { class: 'head' },
          status,
          h(
            'button',
            {
              type: 'button',
              onclick: () => {
                void forget('request', host.id);
                host.close();
                ask();
              },
            },
            'Close this link',
          ),
        ),
        h(
          'p',
          { class: 'soft' },
          'Keep this page open while people send. The same link keeps working when you come back.',
        ),
        list.el,
      ),
      h(
        'section',
        { class: 'sheet first' },
        h('h2', {}, 'Share this link'),
        h(
          'div',
          { class: 'join' },
          link,
          copyButton('Copy', () => host.link),
        ),
        copyButton('Copy message', () => message, 'primary wide'),
        'share' in navigator &&
          h(
            'button',
            { type: 'button', class: 'wide', onclick: () => void navigator.share({ text: message }).catch(() => {}) },
            'Share…',
          ),
        alert.button,
        h('div', { class: 'scan' }, qr, h('p', { class: 'hint' }, 'Scan to open the link on a phone.')),
      ),
    );
  }
}
