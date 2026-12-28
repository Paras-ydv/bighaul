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
export function alerts() {
  const usable =
    'Notification' in window && Notification.permission !== 'denied' && !matchMedia('(pointer: coarse)').matches;
  let on = usable && Notification.permission === 'granted';
  const button = h('button', { type: 'button', class: 'wide', hidden: !usable || on }, 'Notify me when it’s done');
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
