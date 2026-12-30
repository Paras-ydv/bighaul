import { h } from '../ui/dom.ts';
import { size } from '../ui/format.ts';
import type { Harbour } from '../ui/harbour.ts';
import { color } from '../ui/ship.ts';

export interface Choose {
  files: () => void;
  folder?: () => void;
  text: () => void;
}

const STEPS = [
  ['Choose your files', 'Haul gives you a link and a password. Nothing leaves your device yet.'],
  ['Share the link', 'They open it in any modern browser, type the password and accept.'],
  ['Stay until it lands', 'Files go from your disk to theirs. Keep both pages open until it finishes.'],
];

const QUESTIONS = [
  [
    'Is there a size limit?',
    'No, Haul doesn’t set one. The real limits are the free space on their device, your connection speed and how long you can both keep the page open.',
  ],
  [
    'Who can see my files?',
    'Only someone with both the link and the password. Files and their names are encrypted before they leave your browser, so Haul can’t read them.',
  ],
  [
    'Are my files stored anywhere?',
    'No. They usually travel directly between the two browsers. If a network blocks that, encrypted data passes through a relay, which keeps none of it.',
  ],
  ['What if the connection drops?', 'Haul reconnects and continues from where it stopped.'],
  [
    'What if one of us closes the page?',
    'Open Haul again in the same browser within a week. The sender chooses the same files, and it continues. The recipient can continue if they were saving to a file or folder they chose, which needs Chrome or Edge on a computer. ZIPs and normal downloads start again.',
  ],
  [
    'Who can see me in Nearby devices?',
    'Anyone on the same internet connection who also has that page open. In an office, café or hotel, that can include strangers. Nobody sees you unless you open the page.',
  ],
  [
    'How fast is it?',
    'As fast as your upload or their download, whichever is slower. They start receiving straight away, with no upload to wait for. Text, code and spreadsheets are compressed on the way. If they already have an older version in the folder they choose, only the parts that changed are sent.',
  ],
  [
    'Which browser should I use?',
    'Chrome or Edge on a computer is best for very large files, because they save straight to a folder you choose. Other browsers use their normal downloads.',
  ],
  [
    'What can’t I send?',
    'Malware, anything illegal, or anything you don’t have the right to share. You’re responsible for what you send.',
  ],
];

export function home(harbour: Harbour, below: HTMLElement, choose: Choose) {
  harbour.over.replaceChildren(
    h('h1', {}, 'Send huge files straight to anyone'),
    h('p', {}, 'Files go from your browser to theirs. No account, no waiting for an upload, and nothing stored.'),
    h(
      'div',
      { class: 'row' },
      h('button', { type: 'button', class: 'primary', onclick: choose.files }, 'Choose files'),
      choose.folder && h('button', { type: 'button', onclick: choose.folder }, 'Choose a folder'),
    ),
    choose.folder ? h('p', { class: 'drop-hint' }, 'You can also drop or paste files anywhere on this page.') : '',
    h(
      'p',
      { class: 'also' },
      h('button', { type: 'button', class: 'link', onclick: choose.text }, 'Send text or a link'),
      h('a', { href: '#request' }, 'Ask someone for files'),
      h('a', { href: '#nearby' }, 'Send to a nearby device'),
    ),
  );

  below.className = 'depths';
  below.replaceChildren(
    h('h2', {}, 'How it works'),
    h(
      'ol',
      { class: 'steps' },
      ...STEPS.map(([title, text], i) =>
        h('li', { style: `--c:${color([1, 3, 5][i])}` }, h('h3', {}, title), h('p', {}, text)),
      ),
    ),
    h(
      'section',
      { class: 'questions' },
      h('h2', {}, 'Questions'),
      h('div', {}, ...QUESTIONS.map(([q, a]) => h('details', {}, h('summary', {}, q), h('p', {}, a)))),
    ),
  );
  showTally(harbour.sun);
}

interface Total {
  bytes: number;
  transfers: number;
}
/** The amount was counted first and transfers only later, so it leads until there are enough of them. */
const ENOUGH = 100;
const REFRESH = 60_000;
const REFRESHES = 10; // a tab that is left open shouldn't keep asking, because every request counts
let shown: Total = { bytes: 0, transfers: 0 };
let timer = 0;

/** What everyone has sent so far, written on the sun. It counts up while people watch. */
function showTally(sun: HTMLElement) {
  const big = h('b');
  const small = h('span');
  const write = ({ bytes, transfers }: Total) => {
    const many = transfers >= ENOUGH;
    big.textContent = many ? Math.round(transfers).toLocaleString() : size(bytes);
    small.textContent = many ? `transfers\n${size(bytes)} sent` : 'sent with Haul so far';
  };
  const climb = (to: Total) => {
    const from = shown;
    shown = to;
    if (!to.bytes) return;
    if (!big.isConnected) sun.replaceChildren(big, small);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return write(to);
    const began = performance.now();
    const step = () => {
      if (shown !== to) return;
      const part = Math.min(1, (performance.now() - began) / 1200);
      const eased = 1 - (1 - part) ** 3;
      write({
        bytes: from.bytes + (to.bytes - from.bytes) * eased,
        transfers: to.transfers < ENOUGH ? to.transfers : from.transfers + (to.transfers - from.transfers) * eased,
      });
      if (part < 1) requestAnimationFrame(step);
    };
    step();
  };
  let left = REFRESHES;
  const refresh = async () => {
    if (document.hidden) return;
    if (!sun.isConnected || !sun.closest('.welcome') || left-- <= 0) return clearInterval(timer);
    try {
      const { bytes, transfers } = await (await fetch('/api/hauled')).json();
      if (!sun.closest('.welcome')) return;
      const now = { bytes: Number(bytes) || 0, transfers: Number(transfers) || 0 };
      if (now.bytes !== shown.bytes || now.transfers !== shown.transfers) climb(now);
    } catch {
      /* the sun looks fine without it */
    }
  };
  if (shown.bytes) {
    write(shown);
    sun.replaceChildren(big, small);
  }
  clearInterval(timer);
  timer = window.setInterval(refresh, REFRESH);
  void refresh();
}
