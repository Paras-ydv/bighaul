import { DEFAULT_TITLE } from '../config.ts';
import { cleanNames } from '../files/names.ts';
import { fromDrop, fromInput, fromPaste, MAX_FILES, merge, type Picked } from '../files/pick.ts';
import { newPassword } from '../transfer/password.ts';
import { h } from '../ui/dom.ts';
import { Harbour } from '../ui/harbour.ts';
import { home } from './home.ts';
import { sending } from './sending.ts';
import { setup, type Form } from './setup.ts';

/** The sender's side: home, then setting up, then sending. */
export function send(app: HTMLElement) {
  const harbour = new Harbour();
  const below = h('div');
  const notice = h('p', { class: 'notice', role: 'alert', hidden: true });
  const say = (text: string) => {
    notice.textContent = text;
    notice.hidden = !text;
  };

  let picked: Picked[] = [];
  let live = false;
  // The setup step has its own history entry, so the browser's back and forward buttons work.
  const settingUp = () => history.state === 'setup';
  const form: Form = {
    sender: localStorage.getItem('haul.name') ?? '',
    note: '',
    password: newPassword(),
    approve: false,
    once: false,
  };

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
  };
  app.replaceChildren(harbour.el, notice, below, files, folder);

  function add(more: Picked[]) {
    if (live || !more.length) return;
    const next = merge(settingUp() ? picked : [], more);
    if (next.length > MAX_FILES)
      return say(`One transfer can hold ${MAX_FILES.toLocaleString()} files. Zip the folder and send the ZIP instead.`);
    say('');
    picked = cleanNames(next);
    if (!settingUp()) history.pushState('setup', '');
    show();
  }

  function show() {
    if (!picked.length || !settingUp()) {
      harbour.welcome();
      return home(harbour, below, choose);
    }
    harbour.crossing('You', 'Them');
    harbour.load(picked.map((p) => p.file.size));
    setup(below, picked, form, {
      choose,
      back: () => history.back(),
      remove: (i) => {
        picked.splice(i, 1);
        if (!picked.length) history.back();
        else show();
      },
      start: async () => {
        live = true;
        try {
          await sending(harbour, below, picked, form, say, () => {
            live = false;
            picked = [];
            form.password = newPassword();
            document.title = DEFAULT_TITLE;
            say('');
            history.back();
          });
          say('');
        } catch (e) {
          live = false;
          say(`The link could not be created. ${(e as Error).message}`);
          throw e;
        }
      },
    });
  }

  addEventListener('popstate', () => {
    // Going back must never end a transfer by accident.
    if (live) {
      if (!settingUp()) history.pushState('setup', '');
      return;
    }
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

  show();
}
