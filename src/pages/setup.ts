import type { Picked } from '../files/pick.ts';
import { newPassword } from '../transfer/password.ts';
import { fileList } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import { count, size } from '../ui/format.ts';
import type { Choose } from './home.ts';
import { prefs } from './prefs.ts';

export interface Form {
  sender: string;
  note: string;
  password: string;
  approve: boolean;
  once: boolean;
}
interface Actions {
  choose: Choose;
  back: () => void;
  remove: (i: number) => void;
  start: () => Promise<void>;
  /** Who the files are for, when that is already known. */
  to?: string;
  /** They already know who is sending. */
  named?: boolean;
}

export function setup(below: HTMLElement, picked: Picked[], form: Form, actions: Actions) {
  const { choose, back, remove, start, to, named } = actions;
  const total = picked.reduce((n, p) => n + p.file.size, 0);
  const sender = h('input', { id: 'sender', maxLength: 60, value: form.sender, autocomplete: 'name' });
  const note = h('textarea', { id: 'note', maxLength: 500, rows: 2, value: form.note });
  const password = h('input', {
    id: 'password',
    maxLength: 200,
    value: form.password,
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: false,
    class: 'code',
  });
  const approve = h('input', { type: 'checkbox', checked: form.approve });
  const once = h('input', { type: 'checkbox', checked: form.once });
  // Only what was changed, so a tab left open can't bring back an older choice.
  sender.oninput = () => (prefs.name = sender.value);
  approve.oninput = () => (prefs.approve = approve.checked);
  once.oninput = () => (prefs.once = once.checked);
  const keep = () => {
    Object.assign(form, {
      sender: sender.value,
      note: note.value,
      password: password.value,
      approve: approve.checked,
      once: once.checked,
    });
  };
  const label = to ? `Send to ${to}` : 'Create link';
  const go = h('button', { type: 'submit', class: 'primary wide' }, label);
  const submit = async (e: Event) => {
    e.preventDefault();
    keep();
    go.disabled = true;
    go.textContent = to ? 'Sending…' : 'Creating link…';
    try {
      await start();
    } catch {
      go.disabled = false;
      go.textContent = label;
    }
  };
  const check = (input: HTMLInputElement, title: string, text: string) =>
    h('label', { class: 'check' }, input, h('span', {}, h('b', {}, title), h('small', {}, text)));

  below.className = 'below';
  below.replaceChildren(
    h(
      'section',
      { class: 'sheet' },
      h('button', { type: 'button', class: 'back', onclick: back }, '← Back'),
      h(
        'div',
        { class: 'head' },
        h('h1', {}, `${count(picked.length, 'file')}, ${size(total)}`),
        h(
          'div',
          { class: 'row' },
          h('button', { type: 'button', onclick: choose.files }, 'Add files'),
          choose.folder && h('button', { type: 'button', onclick: choose.folder }, 'Add a folder'),
        ),
      ),
      fileList(
        picked.map((p) => ({ name: p.name, size: p.file.size })),
        { remove },
      ),
    ),
    h(
      'form',
      { class: 'sheet', oninput: keep, onsubmit: submit },
      !named && h('div', { class: 'field' }, h('label', { htmlFor: 'sender' }, 'Your name (optional)'), sender),
      h('div', { class: 'field' }, h('label', { htmlFor: 'note' }, 'Message (optional)'), note),
      !to &&
        h(
          'div',
          { class: 'field' },
          h('label', { htmlFor: 'password' }, 'Password'),
          h(
            'div',
            { class: 'join' },
            password,
            h(
              'button',
              {
                type: 'button',
                ariaLabel: 'Make a new password',
                onclick: () => {
                  password.value = newPassword();
                  keep();
                },
              },
              'New',
            ),
          ),
          h('p', { class: 'hint' }, 'Clear this to let anyone with the link download.'),
        ),
      !to && check(approve, 'Ask me before each download', 'You approve every person yourself.'),
      !to && check(once, 'Only one person can download', 'The link stops working for everyone else.'),
      go,
    ),
  );
}
