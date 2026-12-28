import { cleanNames } from '../files/names.ts';
import { canPick, saveToFile, saveToFolder, type Sink } from '../files/sinks.ts';
import { safeThumb } from '../files/thumbs.ts';
import { Receiver } from '../transfer/guest.ts';
import { alerts, fileList, stayAwake } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import { count, duration, percent, size, Speed } from '../ui/format.ts';
import { Harbour } from '../ui/harbour.ts';
import { receipt } from '../ui/receipt.ts';

const MOVING = ['starting', 'waiting', 'receiving', 'reconnecting', 'saving', 'done', 'failed'];
const LARGE = 4e9;
// Safari asks the first time a site downloads something, and saves nothing until it is allowed.
const ALLOW = 'If your browser asks to allow the download, choose Allow.';

/** The recipient's side: password, then the offer, then receiving. */
export function receive(app: HTMLElement, room: string, secret: string) {
  const harbour = new Harbour();
  const { over } = harbour;
  const r = new Receiver(room, secret);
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
    const pick =
      m.files.length > 1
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
      previews.length ? h('div', { class: 'thumbs' }, ...previews) : '',
      fileList(m.files, { pick }),
    );
    choices();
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
      canPick() ? '' : h('p', { class: 'hint' }, ALLOW),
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
    awake = stayAwake();
    addEventListener('beforeunload', warn);
    harbour.load(picked.map((i) => r.manifest!.files[i].size));
    offered.inert = true;
    await r.accept(sink, picked);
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
        failed: ['Stopped', r.error],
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
    awake();
    alert.button.hidden = true;
    alert.tell(state === 'done' ? 'Your files are here.' : r.error);
    if (state === 'done') {
      harbour.celebrate();
      heading.textContent = `${from()} sent you ${count(r.manifest!.files.length, 'file')}`;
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
