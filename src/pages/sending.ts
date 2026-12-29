import { renderSVG } from 'uqr';
import { forget, hold, remember } from '../files/memory.ts';
import type { Picked } from '../files/pick.ts';
import { thumbs } from '../files/thumbs.ts';
import { Host, type Guest, type Identity } from '../transfer/host.ts';
import type { Gift } from '../transfer/peer.ts';
import { alerts, copyButton, fileList, stayAwake } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import { count, duration, percent, size, Speed } from '../ui/format.ts';
import type { Harbour } from '../ui/harbour.ts';
import { receipt } from '../ui/receipt.ts';
import type { Addressee } from './send.ts';
import type { Form } from './setup.ts';

/** What is remembered about a transfer, in this browser only, so it can continue after the page closes. */
export interface Unsent extends Identity {
  id: string;
  /** The link this page was opened from, if any. */
  page: string;
  form: Form;
  files: { name: string; original: string; size: number; modified: number }[];
}
interface Options {
  to?: Addressee;
  before?: Unsent;
  onend: () => void;
}

/** Opens the link, then shows who is downloading until the sender ends the transfer. */
export async function sending(
  harbour: Harbour,
  below: HTMLElement,
  picked: Picked[],
  form: Form,
  say: (text: string) => void,
  { to, before, onend }: Options,
) {
  const password = form.password.trim();
  const sender = form.sender.trim();
  const files = picked.map((p) => p.file);
  const previews = await thumbs(files);
  const list = picked.map((p, i) => ({
    name: p.name,
    size: p.file.size,
    type: p.file.type,
    thumb: previews.get(i),
    // The list is visible before accepting, so with these rules text has to wait its turn like any other file.
    text: form.approve || form.once ? undefined : p.text,
  }));
  const host = new Host(files, { sender, note: form.note.trim(), files: list }, password, {
    approve: form.approve,
    once: form.once,
  });
  await host.open(before);

  const free = hold(`haul-send-${host.id}`);
  let kept = false;
  const keep = (on: boolean) => {
    kept = on;
    if (!on) return void forget('sending', host.id);
    void remember('sending', host.id, {
      ...host.identity,
      page: location.hash.startsWith('#ask.') ? location.hash : '',
      form: { ...form },
      files: picked.map((p) => ({
        name: p.name,
        original: p.original ?? p.name,
        size: p.file.size,
        modified: p.file.lastModified,
      })),
    } satisfies Omit<Unsent, 'id'>);
  };
  host.onidentity = () => kept && keep(true);
  keep(true);

  const summary = `${count(list.length, 'file')}, ${size(host.total)}`;
  const status = h('h1', { role: 'status' });
  const people = h('ul', { class: 'people' });
  const proof = h('div', { hidden: true });
  const alert = alerts();
  const awake = stayAwake();
  const warn = (e: BeforeUnloadEvent) => {
    if (host.busy) e.preventDefault();
  };
  addEventListener('beforeunload', warn);
  host.onerror = say;

  const speeds = new Map<number, Speed>();
  const describe = (g: Guest) => {
    let speed = speeds.get(g.id);
    if (!speed) speeds.set(g.id, (speed = new Speed()));
    if (g.state === 'receiving') speed.add(g.at);
    else speed.reset();
    const rate = speed.perSecond;
    switch (g.state) {
      case 'looking':
        return 'Looking at your files';
      case 'asking':
        return `Wants to download ${size(g.total)}`;
      case 'receiving':
        return `${size(g.at)} of ${size(g.total)}${rate ? ` at ${size(rate)}/s, ${duration((g.total - g.at) / rate)} left` : ''}`;
      case 'paused':
        return 'Connection lost. It will continue when they reconnect.';
      case 'done':
        return 'Has all the files';
      case 'stopped':
        return 'Stopped, or left the page';
    }
  };
  const called = (n: number) => to?.name ?? `Person ${n}`;
  const row = (g: Guest, n: number) =>
    h(
      'li',
      { data: { state: g.state } },
      h(
        'div',
        {},
        h('b', {}, called(n)),
        g.state === 'receiving' && h('span', { class: 'tag' }, g.direct ? 'Direct connection' : 'Encrypted relay'),
      ),
      h('span', { class: 'num' }, g.state === 'looking' || g.state === 'asking' ? '' : `${percent(g.at, g.total)}%`),
      h('progress', { max: 1, value: g.total ? g.at / g.total : +(g.state === 'done'), ariaLabel: called(n) }),
      h('p', {}, describe(g)),
      g.state === 'asking' &&
        h(
          'div',
          { class: 'row' },
          h('button', { type: 'button', class: 'primary', onclick: () => host.answer(g.id, true) }, 'Allow'),
          h('button', { type: 'button', onclick: () => host.answer(g.id, false) }, 'Decline'),
        ),
    );

  let drawn = '';
  const paint = () => {
    const guests = [...host.guests.values()];
    const active = guests.find((g) => g.state === 'receiving') ?? guests.find((g) => g.state === 'paused');
    const done = guests.filter((g) => g.state === 'done').length;
    harbour.progress(active ? active.at / (active.total || 1) : +(done > 0 && done === guests.length));
    status.textContent =
      !host.online && !active
        ? 'Connecting…'
        : guests.some((g) => g.state === 'asking')
          ? 'Someone wants to download'
          : active
            ? `Sending, ${percent(active.at, active.total)}%`
            : done
              ? `Delivered to ${to?.name ?? count(done, 'person', 'people')}`
              : guests.some((g) => g.state === 'looking')
                ? `${to?.name ?? 'Someone'} ${to ? 'is looking at your files' : 'has opened your link'}`
                : to
                  ? `Waiting for ${to.name}`
                  : 'Waiting for them to open the link';
    document.title = active ? `${percent(active.at, active.total)}% sent · Haul` : `${status.textContent} · Haul`;
    // Rebuilding rows under the pointer would swallow clicks, so only do it when something changed.
    const rows = guests.map((g, i) => row(g, i + 1));
    const html = rows.map((r) => r.outerHTML).join('');
    if (html !== drawn) {
      drawn = html;
      people.replaceChildren(...rows);
    }
  };

  const delivered = new Set<Guest>();
  const asked = new Set<number>();
  const announce = () => {
    for (const g of host.guests.values()) {
      if (g.state === 'done' && !delivered.has(g)) {
        delivered.add(g);
        harbour.celebrate();
        alert.tell(`Delivered ${size(g.total)}.`);
        // With everyone served there is nothing left to continue.
        if (![...host.guests.values()].some((x) => x.state !== 'done' && x.state !== 'looking')) keep(false);
        proof.hidden = false;
        proof.replaceChildren(receipt(g.total, g.endedAt! - (g.startedAt ?? g.endedAt!), true));
      }
      if (g.state === 'receiving' && !kept) keep(true);
      if (g.state === 'asking' && !asked.has(g.id)) {
        asked.add(g.id);
        alert.tell('Someone wants to download your files.');
      }
    }
  };
  let queued = false;
  host.onchange = () => {
    announce();
    if (!queued) {
      queued = true;
      setTimeout(() => {
        queued = false;
        paint();
      }, 120);
    }
  };
  paint();

  const stop = h('button', { type: 'button' }, 'End transfer');
  stop.onclick = () => {
    if (host.busy && stop.dataset.sure !== '1') {
      stop.dataset.sure = '1';
      stop.textContent = 'Still sending. End anyway?';
      setTimeout(() => {
        stop.dataset.sure = '';
        stop.textContent = 'End transfer';
      }, 4000);
      return;
    }
    removeEventListener('beforeunload', warn);
    awake();
    host.onchange = () => {};
    keep(false);
    free();
    host.close();
    onend();
  };

  below.className = 'below';
  below.replaceChildren(
    h(
      'section',
      { class: 'sheet' },
      h('div', { class: 'head' }, status, stop),
      h(
        'p',
        { class: 'soft' },
        'Keep this page open and your device awake until the files arrive. If it closes, open Haul again in this browser to continue.',
      ),
      people,
      proof,
      h('details', { class: 'contents' }, h('summary', {}, summary), fileList(list)),
    ),
    to
      ? delivering(to, { link: host.link, sender, count: list.length, size: host.total }, alert.button)
      : sharing(host.link, password, `${sender || 'Someone'} is sending you ${summary}.`, alert.button),
  );
  scrollTo({ top: 0 });
}

/** For someone who is already waiting: they get the link by themselves. */
function delivering(to: Addressee, gift: Gift, alertButton: HTMLElement) {
  const title = h('h2', { role: 'status' }, `Telling ${to.name}…`);
  const text = h('p', { class: 'hint' }, `Their page has to be open. If it isn’t, they’ll see this when it is.`);
  to.ontook = () => {
    title.textContent = `${to.name} can see your files`;
    text.textContent = 'The transfer starts when they accept.';
  };
  to.deliver(gift);
  return h('section', { class: 'sheet first' }, title, text, alertButton);
}

function sharing(address: string, password: string, intro: string, alertButton: HTMLElement) {
  const message = () => `${intro}\n${address}${password ? `\nPassword: ${password}` : ''}`;
  const link = h('input', { id: 'link', readOnly: true, value: address, class: 'code', onfocus: () => link.select() });
  const qr = h('div', { role: 'img', ariaLabel: 'QR code for the link' });
  qr.innerHTML = renderSVG(address, { border: 2 });
  return h(
    'section',
    { class: 'sheet first' },
    h('h2', {}, 'Share this link'),
    h(
      'div',
      { class: 'field' },
      h('label', { htmlFor: 'link' }, 'Link'),
      h(
        'div',
        { class: 'join' },
        link,
        copyButton('Copy', () => address),
      ),
    ),
    password &&
      h(
        'div',
        { class: 'field' },
        h('label', { htmlFor: 'shown' }, 'Password'),
        h(
          'div',
          { class: 'join' },
          h('input', { id: 'shown', readOnly: true, value: password, class: 'code' }),
          copyButton('Copy', () => password),
        ),
      ),
    copyButton(password ? 'Copy link and password' : 'Copy message', message, 'primary wide'),
    'share' in navigator &&
      h(
        'button',
        { type: 'button', class: 'wide', onclick: () => void navigator.share({ text: message() }).catch(() => {}) },
        'Share…',
      ),
    password && h('p', { class: 'hint' }, 'For extra safety, send the password separately.'),
    alertButton,
    h(
      'div',
      { class: 'scan' },
      qr,
      h(
        'p',
        { class: 'hint' },
        `Scan to open the link on a phone.${password ? ' The password isn’t in the code.' : ''}`,
      ),
    ),
  );
}
