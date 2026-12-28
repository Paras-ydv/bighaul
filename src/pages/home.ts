import { h } from '../ui/dom.ts';
import type { Harbour } from '../ui/harbour.ts';
import { color } from '../ui/ship.ts';

export interface Choose {
  files: () => void;
  folder?: () => void;
}

const STEPS = [
  ['Choose your files', 'Haul gives you a link and a password. Nothing leaves your device yet.'],
  ['Share the link', 'They open it in any modern browser, type the password and accept.'],
  ['Stay until it lands', 'Files go from your disk to theirs. Keep both pages open until it finishes.'],
];

const QUESTIONS = [
  [
    'Is there a size limit?',
    'Haul doesn’t set one. The real limits are the free space on their device, your connection speed and how long you can both keep the page open.',
  ],
  [
    'Who can see my files?',
    'Only someone with both the link and the password. Files and their names are encrypted before they leave your browser, so Haul can’t read them.',
  ],
  [
    'Are my files stored anywhere?',
    'No. They usually travel directly between the two browsers. If a network blocks that, encrypted data passes through a relay, which keeps none of it.',
  ],
  [
    'What if the connection drops?',
    'Haul reconnects and continues from where it stopped. If either of you closes or reloads the page, you’ll need to start again.',
  ],
  [
    'How fast is it?',
    'As fast as your upload or their download, whichever is slower. They start receiving straight away, with no upload to wait for.',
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
    h('h1', {}, 'Send 50\u00a0GB straight to anyone'),
    h('p', {}, 'Files go from your browser to theirs. No account, no waiting for an upload, and nothing stored.'),
    h(
      'div',
      { class: 'row' },
      h('button', { type: 'button', class: 'primary', onclick: choose.files }, 'Choose files'),
      choose.folder && h('button', { type: 'button', onclick: choose.folder }, 'Choose a folder'),
    ),
    choose.folder ? h('p', { class: 'drop-hint' }, 'You can also drop or paste files anywhere on this page.') : '',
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
}
