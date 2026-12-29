import { forget, heldElsewhere, hold, recall, remember } from '../files/memory.ts';
import { cleanNames } from '../files/names.ts';
import {
  canPick,
  Disk,
  saveAgain,
  saveToFile,
  saveToFolder,
  type Place,
  type Progress,
  type Sink,
} from '../files/sinks.ts';
import { safeThumb } from '../files/thumbs.ts';
import { Receiver, type From } from '../transfer/guest.ts';
import { alerts, copyButton, fileList, stayAwake } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import { count, duration, percent, size, Speed } from '../ui/format.ts';
import { Harbour } from '../ui/harbour.ts';
import { receipt } from '../ui/receipt.ts';

const MOVING = ['starting', 'waiting', 'receiving', 'reconnecting', 'saving', 'done', 'failed'];
const LARGE = 4e9;
// Safari asks the first time a site downloads something, and saves nothing until it is allowed.
const ALLOW = 'If your browser asks to allow the download, choose Allow.';

/** What is remembered about a transfer, in this browser only, so it can continue after the page closes. */
interface Unfinished {
  who: string;
  key: Uint8Array<ArrayBuffer>;
  chosen: number[];
  files: { name: string; size: number }[];
  place: Place;
  progress: Progress;
}

/** The recipient's side: password, then the offer, then receiving. */
export async function receive(app: HTMLElement, room: string, secret: string) {
  const harbour = new Harbour();
  const { over } = harbour;
  const lock = `haul-${room}`;
  let before = (await heldElsewhere(lock)) ? undefined : await recall<Unfinished>('receiving', room);
  const r = new Receiver(room, secret, before);
  const speed = new Speed();
  const notice = h('p', { class: 'notice', role: 'alert', hidden: true });
  const say = (text: string) => {
    notice.textContent = text;
    notice.hidden = !text;
  };
  const heading = h('h1');
  const offered = h('section', { class: 'sheet' });
  const panel = h('section', { class: 'sheet first' });
  const below = h('div', { class: 'below', hidden: true }, offered, panel);
  app.replaceChildren(harbour.el, notice, below);
  document.title = 'Files for you · Haul';

  const warn = (e: BeforeUnloadEvent) => e.preventDefault();
  const alert = alerts();
  let awake = () => {};
  let chosen: number[] = [];
  const from = () => r.manifest?.sender || 'Someone';

  const welcome = () => {
    harbour.welcome();
    below.hidden = true;
  };
  const tell = (title: string, text: string) =>
    over.replaceChildren(h('h1', {}, title), h('p', { role: 'status' }, text));

  function askPassword(error?: string) {
    const input = h('input', {
      id: 'password',
      autocomplete: 'off',
      autocapitalize: 'off',
      required: true,
      class: 'code',
      placeholder: 'Password',
      ariaLabel: 'Password',
      spellcheck: false,
    });
    if (error) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', 'wrong');
    }
    over.replaceChildren(
      h('h1', {}, 'Files are waiting for you'),
      h('p', {}, 'Type the password the sender gave you.'),
      h(
        'form',
        {
          class: 'join',
          onsubmit: (e: Event) => {
            e.preventDefault();
            if (input.value.trim()) void r.unlock(input.value.trim());
          },
        },
        input,
        h('button', { class: 'primary' }, 'Open'),
      ),
      error ? h('p', { class: 'wrong', id: 'wrong', role: 'alert' }, error) : '',
    );
    input.focus();
  }

  function offer() {
    const m = r.manifest!;
    m.files = cleanNames(m.files);
    harbour.crossing(from() === 'Someone' ? 'Sender' : from(), 'You');
    harbour.load(m.files.map((f) => f.size));
    below.hidden = false;
    chosen = m.files.map((_, i) => i);
    const continues = before && matches(before);
    if (continues) chosen = before!.chosen;
    const pick =
      m.files.length > 1 && !continues
        ? (i: number, on: boolean) => {
            chosen = on ? [...chosen, i].sort((a, b) => a - b) : chosen.filter((x) => x !== i);
            choices();
          }
        : undefined;
    const previews = m.files
      .filter((f) => safeThumb(f.thumb))
      .slice(0, 24)
      .map((f) => h('img', { src: f.thumb!, alt: f.name, title: f.name }));
    heading.textContent = `${from()} is sending you ${count(m.files.length, 'file')}`;
    offered.replaceChildren(
      heading,
      m.note ? h('blockquote', {}, m.note) : '',
      ...m.files
        .filter((f) => typeof f.text === 'string' && f.text)
        .slice(0, 5)
        .map((f) =>
          h(
            'div',
            { class: 'text' },
            h('pre', {}, f.text!.slice(0, 20_000)),
            copyButton('Copy text', () => f.text!),
          ),
        ),
      previews.length ? h('div', { class: 'thumbs' }, ...previews) : '',
      fileList(m.files, { pick }),
    );
    if (continues) unfinished(before!);
    else choices();
  }

  const matches = (u: Unfinished) =>
    u.chosen.length > 0 &&
    u.chosen.every((n, i) => {
      const f = r.manifest!.files[n];
      return f?.name === u.files[i].name && f.size === u.files[i].size;
    });

  // Written while the page closes, when only this kind of storage is quick enough.
  const leftKey = `haul.left.${room}`;
  const left = () => JSON.parse(localStorage.getItem(leftKey) ?? 'null') ?? undefined;

  function unfinished(u: Unfinished) {
    const again = h('button', { class: 'primary wide' }, 'Continue');
    again.onclick = async () => {
      say('');
      again.disabled = true;
      again.textContent = 'Getting ready…';
      try {
        const { file } = u.progress;
        const { sink, have } = await saveAgain(u.place, u.progress, u.files[file].size, left());
        const files = r.manifest!.files;
        const wanted = u.chosen.map((i) => files[i]);
        const outlines = u.progress.update
          ? await sink.compare(
              wanted,
              (await sink.existing(wanted)).filter((i) => i >= file),
              (part) => (again.textContent = `Comparing… ${Math.floor(part * 100)}%`),
            )
          : undefined;
        await begin(sink, u.chosen, { file, have }, u.progress, outlines);
      } catch (e) {
        again.disabled = false;
        again.textContent = 'Continue';
        const moved = (e as DOMException).name === 'NotFoundError';
        say(
          moved
            ? 'The unfinished file has been moved or deleted, so this has to start again.'
            : `Couldn’t continue. ${(e as Error).message}`,
        );
      }
    };
    panel.replaceChildren(
      h('h2', {}, 'Continue where you stopped'),
      h(
        'p',
        {},
        `Part of this is already in “${u.place.name}”. Don’t change the ${u.progress.update ? 'files there' : 'unfinished file'}.`,
      ),
      again,
      h(
        'button',
        {
          class: 'wide',
          onclick: () => {
            before = undefined;
            void forget('receiving', room);
            localStorage.removeItem(leftKey);
            say('');
            offer();
          },
        },
        'Start again',
      ),
      h('p', { class: 'hint' }, 'Starting again leaves the unfinished file where it is. You can delete it.'),
    );
  }

  function choices() {
    const all = r.manifest!.files;
    const files = chosen.map((i) => all[i]);
    const total = files.reduce((n, f) => n + f.size, 0);
    const many = files.length > 1;
    const folder = many && 'showDirectoryPicker' in window;
    panel.replaceChildren(
      h('p', { class: 'big' }, size(total)),
      files.length < all.length ? h('p', {}, `${files.length} of ${count(all.length, 'file')} chosen`) : '',
      folder
        ? h('button', { class: 'primary wide', onclick: () => accept(saveToFolder) }, 'Accept and choose a folder')
        : '',
      h(
        'button',
        {
          class: folder ? 'wide' : 'primary wide',
          disabled: !files.length,
          onclick: () => accept(() => saveToFile(files)),
        },
        many ? 'Accept as one ZIP' : 'Accept and save',
      ),
      folder
        ? h(
            'p',
            { class: 'hint' },
            'Your browser won’t save straight into Downloads or Desktop. Choose or make a folder inside them, then choose Save changes.',
          )
        : '',
      !canPick() && total > LARGE
        ? h(
            'p',
            { class: 'hint' },
            'This is a large transfer. Chrome or Edge on a computer is the most reliable choice.',
          )
        : '',
      canPick()
        ? ''
        : h('p', { class: 'hint' }, `${ALLOW} This browser can’t continue a transfer after the page is closed.`),
      h('p', { class: 'hint' }, 'Only accept files from someone you know.'),
    );
  }

  async function accept(open: () => Promise<Sink>) {
    const picked = chosen;
    say('');
    let sink: Sink;
    try {
      sink = await open();
    } catch (e) {
      if ((e as DOMException).name !== 'AbortError') say(`Your browser couldn’t save there. ${(e as Error).message}`);
      return;
    }
    if (sink instanceof Disk) {
      try {
        const files = picked.map((i) => r.manifest!.files[i]);
        const found = await sink.existing(files);
        if (found.length) return already(sink, picked, found);
      } catch (e) {
        return say(`Your browser couldn’t look in that folder. ${(e as Error).message}`);
      }
    }
    await begin(sink, picked);
  }

  /** Some of the files are in the chosen folder already, perhaps from an earlier transfer. */
  function already(sink: Disk, picked: number[], found: number[]) {
    offered.inert = true;
    const files = picked.map((i) => r.manifest!.files[i]);
    const update = h('button', { class: 'primary wide' }, found.length === 1 ? 'Update it' : 'Update them');
    const both = h('button', { class: 'wide', onclick: () => begin(sink, picked) }, 'Keep both');
    const back = h('button', { class: 'wide', onclick: () => ((offered.inert = false), choices()) }, '← Back');
    update.onclick = async () => {
      for (const b of [update, both, back]) b.disabled = true;
      update.textContent = 'Comparing…';
      try {
        const outlines = await sink.compare(files, found, (part) => {
          update.textContent = `Comparing… ${Math.floor(part * 100)}%`;
        });
        await begin(sink, picked, undefined, undefined, outlines);
      } catch (e) {
        say(`Couldn’t compare the files. ${(e as Error).message}`);
        offered.inert = false;
        choices();
      }
    };
    const some = found.length === 1 ? `“${files[found[0]].name}” is` : `${found.length} of these files are`;
    panel.replaceChildren(
      h('h2', {}, found.length === 1 ? 'You already have this file' : 'You already have some of these'),
      h('p', {}, `${some} in “${sink.place.name}”.`),
      update,
      h('p', { class: 'hint' }, 'Replaces your version with the sender’s. Only the parts that changed are sent.'),
      both,
      h('p', { class: 'hint' }, 'Saves the new ones next to yours, with a number in the name.'),
      back,
    );
    update.focus();
  }

  async function begin(
    sink: Sink,
    picked: number[],
    from?: From,
    progress?: Progress,
    outlines?: Map<number, Uint8Array<ArrayBuffer>>,
  ) {
    awake = stayAwake();
    // Progress is kept when saving to a chosen file or folder, so then there is usually nothing to warn about.
    if (!(sink instanceof Disk)) addEventListener('beforeunload', warn);
    harbour.load(picked.map((i) => r.manifest!.files[i].size));
    offered.inert = true;
    if (sink instanceof Disk) {
      hold(lock);
      const { files } = r.manifest!;
      const note = (progress: Progress) =>
        void remember('receiving', room, {
          who: r.who,
          key: r.key!,
          chosen: picked,
          files: picked.map((i) => ({ name: files[i].name, size: files[i].size })),
          place: sink.place,
          progress,
        } satisfies Unfinished);
      sink.onopen = note;
      if (progress) note(progress);
      localStorage.removeItem(leftKey);
      // Leaving in the middle of a write would lose what isn't saved yet. Asking gives it time to finish.
      addEventListener('beforeunload', (e) => {
        if (sink.pause()) e.preventDefault();
      });
      addEventListener('pagehide', () => {
        const now = sink.leave();
        if (now) localStorage.setItem(leftKey, JSON.stringify(now));
      });
    }
    await r.accept(sink, picked, from, outlines);
  }

  const status = h('h2', { class: 'big', role: 'status' });
  const detail = h('p');
  const bar = h('progress', { max: 1, ariaLabel: 'Received' });
  const route = h('p', { class: 'hint' });
  const stop = h('button', { onclick: () => r.cancel() }, 'Stop');

  function moving(changed: boolean) {
    if (status.parentNode !== panel) panel.replaceChildren(status, bar, detail, route, alert.button, stop);
    const { state } = r;
    const part = r.total ? r.saved / r.total : +(state === 'done');
    const at = `${percent(r.saved, r.total)}%`;
    harbour.progress(part);
    bar.value = part;
    if (state === 'receiving') speed.add(r.saved);
    else speed.reset();
    const rate = speed.perSecond;
    const [title, text] = (
      {
        starting: [at, 'Connecting to the sender…'],
        waiting: ['Asking…', `${from()} needs to approve this download. Keep this page open.`],
        reconnecting: [at, 'Connection lost. It will continue when the sender reconnects.'],
        saving: ['Finishing…', 'Your browser is saving the last of the files.'],
        done: [
          'All here',
          `${count(chosen.length, 'file')}, ${size(r.total)} ${canPick() ? 'saved.' : `received. ${ALLOW} Then look in your downloads.`}`,
        ],
        failed: ['Stopped', r.kept ? `${r.error} Reload this page to continue from here.` : r.error],
      } as Record<string, [string, string]>
    )[state] ?? [
      at,
      `${size(r.saved)} of ${size(r.total)}${rate ? ` at ${size(rate)}/s, ${duration((r.total - r.saved) / rate)} left` : ''}`,
    ];
    status.textContent = title;
    detail.textContent = text;
    route.textContent =
      state !== 'receiving'
        ? ''
        : `${r.direct ? 'Direct connection.' : 'Using the encrypted relay, because a direct connection wasn’t possible.'} Keep this page open.`;
    const over = state === 'done' || state === 'failed';
    stop.hidden = over || state === 'saving';
    document.title = `${over ? title : at} · Haul`;
    if (!over || !changed) return;

    removeEventListener('beforeunload', warn);
    if (!r.kept) void forget('receiving', room);
    awake();
    alert.button.hidden = true;
    alert.tell(state === 'done' ? 'Your files are here.' : r.error);
    if (state === 'done') {
      harbour.celebrate();
      heading.textContent = `${from()} sent you ${count(r.manifest!.files.length, 'file')}`;
      if (r.skipped)
        panel.append(h('p', {}, `${size(r.skipped)} of that was already here, so it didn’t have to be sent.`));
      panel.append(receipt(r.total, r.endedAt - (r.startedAt || r.endedAt), false));
    }
    panel.append(h('a', { href: '/', class: 'button wide' }, 'Send your own files'));
  }

  let was = '';
  const paint = () => {
    const { state } = r;
    const changed = state !== was;
    was = state;
    if (state === 'failed' && !r.manifest) {
      welcome();
      return tell('This transfer has ended', r.error);
    }
    if (MOVING.includes(state)) return moving(changed);
    if (!changed) return;
    switch (state) {
      case 'connecting':
        welcome();
        return tell('Finding the sender…', 'This only takes a moment.');
      case 'away':
        welcome();
        return tell(
          'The sender isn’t here yet',
          'Their page has to be open. Keep this one open too, and it will connect when they’re back.',
        );
      case 'locked':
        return askPassword();
      case 'wrong':
        return askPassword('That password is not right. Check it and try again.');
      case 'checking':
        for (const b of over.querySelectorAll('button')) {
          b.disabled = true;
          b.textContent = 'Checking…';
        }
        return;
      case 'blocked':
        return tell('This link is blocked', 'There were too many wrong passwords. Ask the sender for a new link.');
      case 'offered':
        return offer();
    }
  };
  let queued = false;
  r.onchange = () => {
    // State changes show at once; progress is batched.
    if (r.state !== was) return paint();
    if (!queued) {
      queued = true;
      setTimeout(() => {
        queued = false;
        paint();
      }, 120);
    }
  };
  paint();
}
