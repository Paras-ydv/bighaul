import { DEFAULT_TITLE } from '../config.ts';
import { forget, heldElsewhere, recallAll } from '../files/memory.ts';
import { cleanNames } from '../files/names.ts';
import { fromDrop, fromInput, fromPaste, fromText, MAX_FILES, merge, TOO_MANY, type Picked } from '../files/pick.ts';
import { newPassword } from '../transfer/password.ts';
import type { Gift } from '../transfer/peer.ts';
import { h } from '../ui/dom.ts';
import { count, size } from '../ui/format.ts';
import { Harbour } from '../ui/harbour.ts';
import { home } from './home.ts';
import { prefs } from './prefs.ts';
import { sending, type Unsent } from './sending.ts';
import { setup, type Form } from './setup.ts';

/** Someone who is waiting for files, so there is no need to share a link. */
export interface Addressee {
  name: string;
  note?: string;
  /** Tells them where the files are. Called again if they come back after being away. */
  deliver: (gift: Gift) => void;
  ontook?: () => void;
  /** What they know this device as, so there is no need to ask for a name. */
  sender?: string;
  /** Where to go afterwards, instead of choosing more files here. */
  leave?: () => void;
}

/** The sender's side: home, then setting up, then sending. With files that are already chosen, it sends them at once. */
export function send(app: HTMLElement, to?: Addressee, chosen?: Picked[]) {
  const harbour = new Harbour();
  const below = h('div');
  const notice = h('p', { class: 'notice', role: 'alert', hidden: true });
  const say = (text: string) => {
    notice.textContent = text;
    notice.hidden = !text;
  };

  let picked: Picked[] = [];
  let live = false;
  let unsent: Unsent | undefined;
  let continuing = false;
  // The setup step has its own history entry, so the browser's back and forward buttons work.
  const settingUp = () => history.state === 'setup';
  const remembered = () => ({
    sender: to?.sender ?? prefs.name,
    approve: !to && prefs.approve,
    once: !to && prefs.once,
  });
  const newForm = (): Form => ({ ...remembered(), note: '', password: to ? '' : newPassword() });
  let form = newForm();

  const files = h('input', { type: 'file', multiple: true, hidden: true, id: 'files' });
  const folder = h('input', { type: 'file', hidden: true, id: 'folder' });
  folder.webkitdirectory = true;
  for (const input of [files, folder])
    input.onchange = () => {
      add(fromInput(input));
      input.value = '';
    };
  const choose = {
    files: () => files.click(),
    // Phones have no folder chooser.
    folder: matchMedia('(pointer: coarse)').matches ? undefined : () => folder.click(),
    text: () => write(),
  };
  app.replaceChildren(harbour.el, notice, below, files, folder);

  function add(more: Picked[]) {
    if (live || !more.length) return;
    if (continuing) return again(more);
    const next = merge(settingUp() ? picked : [], more);
    if (next.length > MAX_FILES) return say(TOO_MANY);
    say('');
    picked = cleanNames(next);
    if (!settingUp()) {
      Object.assign(form, remembered()); // may have changed in another tab
      history.pushState('setup', '');
    }
    show();
  }

  async function start(before?: Unsent) {
    live = true;
    try {
      await sending(harbour, below, picked, form, say, {
        to,
        before,
        onend: () => {
          live = false;
          picked = [];
          form = newForm();
          document.title = DEFAULT_TITLE;
          say('');
          if (settingUp()) history.back();
          else show();
        },
      });
      say('');
    } catch (e) {
      live = false;
      say(`The link could not be created. ${(e as Error).message}`);
      throw e;
    }
  }

  function show() {
    if (!picked.length || !settingUp()) {
      harbour.welcome();
      if (to) greet(to);
      else home(harbour, below, choose);
      if (unsent) harbour.over.prepend(reminder(unsent));
      return;
    }
    harbour.crossing('You', to?.name ?? 'Them');
    harbour.load(picked.map((p) => p.file.size));
    setup(below, picked, form, {
      to: to?.name,
      named: !!to?.sender,
      choose,
      back: () => history.back(),
      remove: (i) => {
        picked.splice(i, 1);
        if (!picked.length) history.back();
        else show();
      },
      start: () => start(),
    });
  }

  function greet(who: Addressee) {
    below.replaceChildren();
    harbour.over.replaceChildren(
      h('h1', {}, `Send files to ${who.name}`),
      who.note ? h('blockquote', {}, who.note) : '',
      h('p', {}, 'Files go from your browser to theirs. No account, and nothing stored.'),
      h(
        'div',
        { class: 'row' },
        h('button', { type: 'button', class: 'primary', onclick: choose.files }, 'Choose files'),
        choose.folder && h('button', { type: 'button', onclick: choose.folder }, 'Choose a folder'),
      ),
    );
  }

  function write() {
    const text = h('textarea', { id: 'text', rows: 5, required: true, ariaLabel: 'Text or link' });
    below.replaceChildren();
    harbour.over.replaceChildren(
      h('h1', {}, 'Send text or a link'),
      h('p', {}, 'They can copy it straight from the page. It is encrypted and never stored.'),
      h(
        'form',
        {
          class: 'write',
          onsubmit: (e: Event) => {
            e.preventDefault();
            if (text.value.trim()) add([fromText(text.value)]);
          },
        },
        text,
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'primary' }, 'Next'),
          h('button', { type: 'button', onclick: show }, 'Cancel'),
        ),
      ),
    );
    text.focus();
  }

  const describe = (u: Unsent) => `${count(u.files.length, 'file')}, ${size(u.files.reduce((n, f) => n + f.size, 0))}`;

  function reminder(u: Unsent) {
    return h(
      'section',
      { class: 'reminder' },
      h('p', {}, h('b', {}, 'You have an unfinished transfer. '), describe(u)),
      h(
        'div',
        { class: 'row' },
        h('button', { type: 'button', class: 'primary', onclick: () => askAgain(u) }, 'Continue it'),
        h(
          'button',
          {
            type: 'button',
            onclick: () => {
              void forget('sending', u.id);
              unsent = undefined;
              show();
            },
          },
          'Forget it',
        ),
      ),
    );
  }

  /** Browsers don't let a page reopen files by itself, so they have to be chosen once more. */
  function askAgain(u: Unsent) {
    continuing = true;
    picked = [];
    below.replaceChildren();
    const names = u.files.slice(0, 5).map((f) => f.name);
    if (u.files.length > 5) names.push(`and ${count(u.files.length - 5, 'more file')}`);
    harbour.over.replaceChildren(
      h('h1', {}, 'Choose the same files again'),
      h('p', {}, 'Haul never copies your files, so your browser needs you to pick them again. Then it continues.'),
      h('p', { class: 'names' }, names.join(', ')),
      h(
        'div',
        { class: 'row' },
        h('button', { type: 'button', class: 'primary', onclick: choose.files }, 'Choose files'),
        choose.folder && h('button', { type: 'button', onclick: choose.folder }, 'Choose a folder'),
        h(
          'button',
          {
            type: 'button',
            onclick: () => {
              continuing = false;
              picked = [];
              say('');
              show();
            },
          },
          'Not now',
        ),
      ),
    );
  }

  function again(more: Picked[]) {
    const u = unsent!;
    picked = merge(picked, more);
    const base = (name: string) => name.slice(name.lastIndexOf('/') + 1);
    const unused = new Set(picked);
    const found = u.files.map((f) => {
      const same = [...unused].filter(
        (p) => p.file.size === f.size && p.file.lastModified === f.modified && base(p.name) === base(f.original),
      );
      const best = same.find((p) => p.name === f.original) ?? same[0];
      if (best) unused.delete(best);
      return best;
    });
    const missing = u.files.filter((_, i) => !found[i]);
    if (missing.length)
      return say(
        missing.length === u.files.length
          ? 'Those are different files, or they have changed since. Choose the ones from the unfinished transfer.'
          : `Still missing: ${missing
              .slice(0, 3)
              .map((f) => f.name)
              .join(', ')}${missing.length > 3 ? ` and ${count(missing.length - 3, 'more file')}` : ''}.`,
      );
    say('');
    continuing = false;
    unsent = undefined;
    picked = u.files.map((f, i) => ({ name: f.name, file: found[i]!.file, original: f.original }));
    form = u.form;
    if (!settingUp()) history.pushState('setup', '');
    harbour.crossing('You', to?.name ?? 'Them');
    harbour.load(picked.map((p) => p.file.size));
    below.replaceChildren();
    void start(u).catch(() => {});
  }

  addEventListener('popstate', () => {
    // Going back must never end a transfer by accident.
    if (live) {
      if (!settingUp()) history.pushState('setup', '');
      return;
    }
    if (to?.leave) return to.leave();
    continuing = false;
    say('');
    show();
  });

  let depth = 0;
  const hover = (on: boolean) => {
    if (!on) depth = 0;
    harbour.el.classList.toggle('drop', on);
  };
  addEventListener('dragenter', (e) => {
    if (!live && e.dataTransfer?.types.includes('Files')) {
      depth++;
      hover(true);
    }
  });
  addEventListener('dragleave', () => {
    if (--depth <= 0) hover(false);
  });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', async (e) => {
    e.preventDefault();
    hover(false);
    if (live || !e.dataTransfer) return;
    try {
      add(await fromDrop(e.dataTransfer));
    } catch {
      say('Some of those files could not be read. Try the Choose files button instead.');
    }
  });
  addEventListener('paste', (e) => {
    if (!(e.target as Element).closest?.('input, textarea')) add(fromPaste(e.clipboardData));
  });

  if (chosen) {
    picked = cleanNames(chosen);
    history.pushState('setup', '');
    harbour.crossing('You', to?.name ?? 'Them');
    harbour.load(picked.map((p) => p.file.size));
    // If that fails, the setup step has a button to try again.
    void start().catch(show);
    return;
  }
  show();
  void (async () => {
    // A transfer for one addressee can only be continued from their link.
    const here = location.hash.startsWith('#ask.') ? location.hash : '';
    for (const u of await recallAll<Unsent>('sending')) {
      if (u.page !== here || (await heldElsewhere(`haul-send-${u.id}`))) continue;
      if (live || picked.length || continuing) return;
      unsent = u;
      return show();
    }
  })();
}
