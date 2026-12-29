import { h } from './dom.ts';
import { count, size } from './format.ts';
import { color } from './ship.ts';

export function copyButton(label: string, text: () => string, cls = '') {
  const b = h('button', { type: 'button', class: cls }, label);
  b.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text());
      b.textContent = 'Copied';
    } catch {
      b.textContent = 'Couldn’t copy';
    }
    setTimeout(() => (b.textContent = label), 1600);
  };
  return b;
}

/** Keeps the screen, and so the computer, awake during a transfer. */
export function stayAwake() {
  let lock: WakeLockSentinel | undefined;
  let on = true;
  const ask = async () => {
    if (!on || document.visibilityState !== 'visible') return;
    try {
      lock = await navigator.wakeLock?.request('screen');
      if (!on) void lock?.release();
    } catch {
      /* not allowed right now */
    }
  };
  document.addEventListener('visibilitychange', ask);
  void ask();
  return () => {
    on = false;
    document.removeEventListener('visibilitychange', ask);
    void lock?.release();
  };
}

interface ListOptions {
  remove?: (i: number) => void;
  pick?: (i: number, on: boolean) => void;
}

/** Files with their container colours. `pick` adds a checkbox to each, `remove` a button. */
export function fileList(files: { name: string; size: number }[], { remove, pick }: ListOptions = {}) {
  const shown = files.slice(0, 200);
  return h(
    pick ? 'div' : 'ul',
    { class: 'files' },
    ...shown.map((f, i) => {
      const slash = f.name.lastIndexOf('/') + 1;
      const x =
        remove &&
        h('button', { type: 'button', class: 'x', ariaLabel: `Remove ${f.name}`, onclick: () => remove(i) }, '×');
      const tick =
        pick &&
        h('input', {
          type: 'checkbox',
          checked: true,
          ariaLabel: `Download ${f.name}`,
          onchange: () => pick(i, tick!.checked),
        });
      return h(
        pick ? 'label' : 'li',
        {},
        tick,
        h('i', { style: `background:${color(i)}` }),
        h(
          'span',
          { class: 'name', title: f.name },
          slash > 0 && h('small', {}, f.name.slice(0, slash)),
          f.name.slice(slash),
        ),
        h('span', { class: 'num' }, size(f.size)),
        x,
      );
    }),
    files.length > shown.length &&
      h(pick ? 'p' : 'li', { class: 'more' }, `and ${count(files.length - shown.length, 'more file')}`),
  );
}

/** Offers a desktop alert for when the transfer ends and this page is in the background. */
export function alerts(label = 'Notify me when it’s done') {
  const usable =
    'Notification' in window && Notification.permission !== 'denied' && !matchMedia('(pointer: coarse)').matches;
  let on = usable && Notification.permission === 'granted';
  const button = h('button', { type: 'button', class: 'wide', hidden: !usable || on }, label);
  button.onclick = async () => {
    on = (await Notification.requestPermission()) === 'granted';
    button.hidden = true;
  };
  return {
    button,
    tell(text: string) {
      if (on && document.hidden)
        try {
          new Notification('Haul', { body: text, icon: '/icon-512.png' });
        } catch {
          /* not supported here */
        }
    },
  };
}

const LINK = /^https?:\/\/[^/]+\/#([0-9a-f]{32})\.([\w-]{22})$/;
const MOST = 50;

/** Transfers that other people have offered. Each opens in its own tab, so this page can keep listening. */
export function incoming(empty: string) {
  const seen = new Set<string>();
  const nothing = h('p', { class: 'hint' }, empty);
  const list = h('ul', { class: 'devices' });
  return {
    el: h('div', {}, nothing, list),
    /** False if it was already there or isn't a transfer. */
    add(gift: { link: string; count: number; size: number }, name: string) {
      const parts = String(gift.link).match(LINK);
      if (!parts || seen.has(parts[1]) || seen.size >= MOST) return false;
      seen.add(parts[1]);
      nothing.hidden = true;
      const row = h(
        'li',
        {},
        h(
          'span',
          {},
          h('b', {}, name.slice(0, 110)),
          h('small', {}, `${count(Number(gift.count) || 0, 'file')}, ${size(Number(gift.size) || 0)}`),
        ),
        h(
          'a',
          {
            // Always this site, whatever the message said.
            href: `/#${parts[1]}.${parts[2]}`,
            target: '_blank',
            class: 'button primary',
            onclick: (e: MouseEvent) => (e.currentTarget as HTMLElement).classList.remove('primary'),
          },
          'See files',
        ),
      );
      list.prepend(row);
      return true;
    },
  };
}
