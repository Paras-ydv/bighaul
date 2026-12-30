// Drives real Chrome through whole transfers against a running server.
//   node test/e2e.mjs [http://localhost:8799] [scenario]
// Set ROUTER=1 to send direct transfers out through the router instead of staying on this machine.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { chrome } from './chrome.mjs';

const BASE = process.argv[2] ?? 'http://localhost:8799';
const MB = 1024 ** 2;
const sha = (b) => createHash('sha256').update(b).digest('hex');
const dir = mkdtempSync(join(tmpdir(), 'haul-e2e-'));
const make = (name, size) => {
  const p = join(dir, name);
  writeFileSync(p, randomBytes(size));
  return p;
};
const big = make('big.bin', 200 * MB + 12345);
const small = [make('a.txt', 11), make('b.jpg', 3 * MB + 1), make('empty.txt', 0), make('ünï “q”.dat', 700_001)];

const browser = await puppeteer.launch({
  executablePath: chrome(),
  headless: true,
  args: [
    ...(process.env.ROUTER ? [] : ['--disable-features=WebRtcHideLocalIpsWithMdns']),
    ...(process.env.CI ? ['--no-sandbox'] : []),
  ],
});

/** Runs in the page before its scripts: records connections and replaces the native save dialogs. */
function instrument({ relay, save, breakAt, slow, jumpAt, human, crawl }) {
  if (human) Object.defineProperty(navigator, 'webdriver', { get: () => false });
  globalThis.__sockets = [];
  globalThis.__rtc = [];
  globalThis.__writes = 0;
  globalThis.__bytes = 0;
  globalThis.__sent = 0;
  const WS = WebSocket;
  globalThis.WebSocket = class extends WS {
    constructor(...a) {
      super(...a);
      __sockets.push(this);
    }
    send(m) {
      __sent += m.byteLength ?? 0;
      super.send(m);
    }
  };
  if (relay) delete globalThis.RTCPeerConnection;
  else {
    const R = RTCPeerConnection;
    globalThis.RTCPeerConnection = class extends R {
      constructor(...a) {
        super(...a);
        __rtc.push(this);
      }
    };
  }
  if (crawl) {
    // A while into the transfer, this many connections still take in data but never let it out.
    globalThis.__held = 0;
    const { send } = RTCDataChannel.prototype;
    const buffered = Object.getOwnPropertyDescriptor(RTCDataChannel.prototype, 'bufferedAmount').get;
    const stuck = new Map();
    let sent = 0;
    RTCDataChannel.prototype.send = function (m) {
      if (typeof m === 'string') return send.call(this, m);
      sent += m.byteLength;
      if (sent > 30e6 && stuck.size < crawl && !stuck.has(this)) stuck.set(this, 0);
      if (stuck.has(this)) {
        stuck.set(this, stuck.get(this) + m.byteLength);
        __held += m.byteLength;
      } else send.call(this, m);
    };
    Object.defineProperty(RTCDataChannel.prototype, 'bufferedAmount', {
      get() {
        return buffered.call(this) + (stuck.get(this) ?? 0);
      },
    });
  }
  if (slow) {
    // Reading each 4 MB block takes this long, like a slower connection.
    const { arrayBuffer } = Blob.prototype;
    Blob.prototype.arrayBuffer = async function () {
      await new Promise((r) => setTimeout(r, slow));
      return arrayBuffer.call(this);
    };
  }
  if (save === 'browser') {
    delete window.showSaveFilePicker;
    delete window.showDirectoryPicker;
    return;
  }
  // Files are written by a background worker, which says when each piece is on the disk.
  const W = Worker;
  globalThis.Worker = class extends W {
    constructor(...a) {
      super(...a);
      this.sizes = new Map();
      this.addEventListener('message', ({ data }) => {
        const size = this.sizes.get(data.id);
        if (!size || data.error) return;
        this.sizes.delete(data.id);
        __bytes += size;
        if (++__writes === breakAt) globalThis.__break();
        if (jumpAt && __bytes >= jumpAt) {
          jumpAt = 0;
          const { now } = Date;
          Date.now = () => now() + 600_000; // long enough ago to save progress
        }
      });
    }
    postMessage(m, ...rest) {
      super.postMessage(m, ...rest);
      if (m.act !== 'write') return;
      this.sizes.set(m.id, m.with[0].length);
      globalThis.__onwrite?.();
    }
  };
  if (save === 'folder') {
    // Like Chrome, refuse to touch the folder until the page has asked for permission.
    window.showDirectoryPicker = async () => {
      const root = await navigator.storage.getDirectory();
      let asked = false;
      const { getFileHandle } = root;
      root.requestPermission = async () => ((asked = true), 'granted');
      root.getFileHandle = async (...a) => {
        if (!asked) throw new DOMException('Permission was never requested', 'NotAllowedError');
        return getFileHandle.apply(root, a);
      };
      return root;
    };
    return;
  }
  window.showSaveFilePicker = async () =>
    (await navigator.storage.getDirectory()).getFileHandle('out', { create: true });
  globalThis.__break = () => {
    for (const s of __sockets) s.close();
    for (const r of __rtc) r.close();
    if (__rtc.length) __rtc[0].onconnectionstatechange = null;
  };
}

const click = (page, text) =>
  page.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent === t && !x.disabled);
    if (!b) throw new Error(`No button "${t}" in: ${document.body.innerText}`);
    b.click();
  }, text);
const sees = async (page, text, timeout = 90_000) => {
  try {
    await page.waitForFunction((t) => document.body.innerText.includes(t), { timeout, polling: 100 }, text);
  } catch {
    throw new Error(`Never saw "${text}". Page says:\n${await page.evaluate(() => document.body.innerText)}`);
  }
};

async function transfer({
  files,
  relay = false,
  save = 'file',
  breakAt = 0,
  password = true,
  accept,
  rules = [],
  before,
  slow,
  crawl,
  ...how
}) {
  const [a, b] = await Promise.all([browser.createBrowserContext(), browser.createBrowserContext()]);
  const [host, guest] = await Promise.all([a.newPage(), b.newPage()]);
  const errors = [];
  for (const p of [host, guest]) {
    p.on('dialog', (d) => d.accept()); // “Leave site?”
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  }
  await Promise.all([
    host.evaluateOnNewDocument(instrument, { relay, slow, crawl }),
    guest.evaluateOnNewDocument(instrument, { relay, save, breakAt, ...how }),
  ]);
  await host.goto(BASE);
  await (await host.waitForSelector('#files')).uploadFile(...files);
  await host.waitForSelector('#password');
  if (!password)
    await host.$eval('#password', (i) => {
      i.value = '';
    });
  const secret = await host.$eval('#password', (i) => i.value);
  for (const rule of rules)
    await host.evaluate(
      (t) => [...document.querySelectorAll('label')].find((l) => l.textContent.startsWith(t)).click(),
      rule,
    );
  await click(host, 'Create link');
  await sees(host, 'Waiting for them');
  await guest.goto(await host.$eval('#link', (i) => i.value));
  if (password) {
    await sees(guest, 'Type the password');
    for (const word of ['wrong-one', secret]) {
      await guest.$eval(
        '#password',
        (i, w) => {
          i.value = w;
        },
        word,
      );
      await click(guest, 'Open');
      if (word !== secret) await sees(guest, 'That password is not right');
    }
  }
  await sees(guest, 'is sending you');
  await before?.(guest);
  const t = Date.now();
  await click(guest, accept);
  return { host, guest, errors, t, close: () => Promise.all([a.close(), b.close()]) };
}
const written = (page, n) => page.waitForFunction((x) => __bytes >= x, { timeout: 60_000, polling: 20 }, n);
const sizeOf = (page, name) =>
  page.evaluate(
    async (n) => (await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile()).size,
    name,
  );
const savedHash = (page, name = 'out') =>
  page.evaluate(async (n) => {
    const f = await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile();
    const d = await crypto.subtle.digest('SHA-256', await f.arrayBuffer());
    return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }, name);

/** Puts files in the recipient's folder, as if they were there before. */
const already = (files) => async (page) => {
  await page.evaluate(() => {
    const i = Object.assign(document.createElement('input'), { type: 'file', id: 'put', multiple: true });
    document.body.append(i);
  });
  await (await page.$('#put')).uploadFile(...files);
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    for (const f of document.querySelector('#put').files) {
      const out = await (await root.getFileHandle(f.name, { create: true })).createWritable();
      await f.stream().pipeTo(out);
    }
    document.querySelector('#put').remove();
    __bytes = 0;
  });
};
const names = (page) =>
  page.evaluate(async () => {
    const n = [];
    for await (const k of (await navigator.storage.getDirectory()).keys()) n.push(k);
    return n.sort();
  });
/** Two versions of some files, in folders of their own. */
function versions() {
  const at = mkdtempSync(join(dir, 'versions-'));
  const put = (v, name, b) => {
    mkdirSync(join(at, v), { recursive: true });
    writeFileSync(join(at, v, name), b);
    return join(at, v, name);
  };
  const a = readFileSync(big).subarray(0, 60 * MB + 12345);
  const edited = Buffer.from(a);
  randomBytes(5000).copy(edited, 30 * MB - 2000); // across the edge of a block
  const list = {
    'edited.bin': [a, edited],
    'grown.bin': [a.subarray(0, 9 * MB + 5), a.subarray(0, 12 * MB + 7)],
    'shrunk.bin': [a.subarray(0, 9 * MB + 5), a.subarray(0, 5 * MB + 3)],
    'same.bin': [a.subarray(0, 9 * MB), a.subarray(0, 9 * MB)],
    'emptied.txt': [a.subarray(0, 99), a.subarray(0, 0)],
  };
  const old = Object.entries(list).map(([n, [b]]) => put('old', n, b));
  const now = Object.entries(list).map(([n, [, b]]) => put('new', n, b));
  now.push(put('new', 'added.bin', a.subarray(0, 2 * MB)));
  return { old, now };
}
const matches = async (page, files) => {
  for (const p of files) assert.equal(await savedHash(page, p.split('/').pop()), sha(readFileSync(p)), p);
};

const single = (opts) => async () => {
  const x = await transfer({ files: [big], accept: 'Accept and save', ...opts });
  await sees(x.guest, 'All here');
  await x.guest.waitForSelector('.receipt img[src^=blob]');
  const seconds = (Date.now() - x.t) / 1000;
  assert.equal(await savedHash(x.guest), sha(readFileSync(big)));
  await sees(x.host, 'Delivered to 1 person');
  if (!opts.breakAt) assert.deepEqual(x.errors, []);
  await x.close();
  return `${Math.round((200 * 1.048) / seconds)} MB/s`;
};

const crawling = (crawl) => async () => {
  const x = await transfer({ files: [big], accept: 'Accept and save', password: false, crawl });
  await x.guest.evaluate(() => {
    globalThis.__lost = false;
    new MutationObserver(() => {
      if (document.body.innerText.includes('Connection lost')) __lost = true;
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await sees(x.guest, 'All here');
  assert.ok(!(await x.guest.evaluate(() => __lost)), 'it had to start a new session');
  assert.equal(await savedHash(x.guest), sha(readFileSync(big)));
  assert.ok(await x.host.evaluate(() => __held > 0), 'nothing was held back');
  await x.close();
};

const scenarios = {
  'direct, one large file': single({}),
  'relayed, one large file': single({ relay: true, password: false }),
  'direct, connection cut part-way': single({ breakAt: 15 }),
  'relayed, connection cut part-way': single({ relay: true, breakAt: 15 }),
  'going back from the setup page': async () => {
    const page = await (await browser.createBrowserContext()).newPage();
    const choose = async (...files) => (await page.waitForSelector('#files')).uploadFile(...files);
    const home = 'Send huge files';
    await page.goto(BASE);
    await choose(small[0], small[1]);
    await sees(page, '2 files');
    await click(page, '← Back');
    await sees(page, home);
    await page.evaluate(() => history.forward());
    await sees(page, '2 files');
    await page.evaluate(() => history.back());
    await sees(page, home);
    await choose(small[1]);
    await sees(page, '1 file,');
    await page.click('.files button');
    await sees(page, home);
    await choose(small[0]);
    await click(page, 'Create link');
    await sees(page, 'Waiting for them');
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => history.back());
      await new Promise((r) => setTimeout(r, 200));
    }
    await sees(page, 'Waiting for them');
    await click(page, 'End transfer');
    await sees(page, home);
    await page.browserContext().close();
  },
  'recipient reloads and continues': async () => {
    const files = [small[1], big, small[3]];
    const x = await transfer({ files, save: 'folder', accept: 'Accept and choose a folder', slow: 120 });
    // The browser only asks before leaving after a real click, and nobody answers at once.
    await x.guest.mouse.click(5, 300);
    x.guest.removeAllListeners('dialog');
    x.guest.on('dialog', (d) => setTimeout(() => d.accept(), 500));
    await written(x.guest, 50 * MB);
    await x.guest.reload();
    await sees(x.guest, 'Continue where you stopped'); // without asking for the password again
    await click(x.guest, 'Continue');
    await sees(x.guest, 'All here');
    const wrote = await x.guest.evaluate(() => __bytes);
    const had = 200 * MB + 12345 + 700_001 - wrote;
    assert.ok(had > 40 * MB, `wrote ${wrote} again`);
    for (const p of files) assert.equal(await savedHash(x.guest, p.split('/').pop()), sha(readFileSync(p)));
    await sees(x.host, 'Delivered to 1 person');
    await x.guest.reload();
    await sees(x.guest, 'Type the password'); // finished, so nothing about it is remembered
    assert.deepEqual(x.errors, []);
    await x.close();
    return `kept ${Math.round(had / 1e6)} MB`;
  },
  'leaving in the middle of a write keeps all of it': async () => {
    const kept = [];
    for (const how of ['reload', 'close']) {
      const x = await transfer({ files: [big], accept: 'Accept and save', slow: 60 });
      let asked = 0;
      x.guest.removeAllListeners('dialog');
      x.guest.on('dialog', async (d) => {
        asked++;
        await new Promise((r) => setTimeout(r, 500)); // about as quick as a person can answer
        await d.accept();
      });
      await x.guest.bringToFront();
      await x.guest.mouse.click(5, 300); // the browser only asks after a real click
      await written(x.guest, 60 * MB);
      const back = await x.guest.browserContext().newPage();
      const link = x.guest.url();
      await x.guest.bringToFront();
      const before = await x.guest.evaluate((how) => {
        const { promise, resolve } = Promise.withResolvers();
        globalThis.__onwrite = () => {
          globalThis.__onwrite = undefined;
          resolve(__bytes);
          setTimeout(() => (how === 'reload' ? location.reload() : close()));
        };
        return promise;
      }, how);
      if (how === 'close') await x.guest.close({ runBeforeUnload: true });
      await new Promise((r) => setTimeout(r, 1500));
      await back.goto(link);
      await sees(back, 'Continue where you stopped');
      const had = await sizeOf(back, 'out');
      assert.ok(had >= before, `kept ${had} of ${before}, asked ${asked} times`);
      kept.push(`${how} ${Math.round(had / 1e6)} MB`);
      if (how === 'close') {
        await click(back, 'Continue');
        await sees(back, 'All here');
        assert.equal(await savedHash(back), sha(readFileSync(big)));
      }
      await x.close();
    }
    return `kept ${kept.join(', ')}`;
  },
  'saving still works if the background worker is gone after an update': async () => {
    const files = [small[1], small[2], small[3]];
    let blocked = 0;
    const x = await transfer({
      files,
      save: 'folder',
      accept: 'Accept and choose a folder',
      before: async (page) => {
        await page.setRequestInterception(true);
        page.on('request', (q) => (q.url().includes('pen.worker') ? (blocked++, q.abort()) : q.continue()));
      },
    });
    await sees(x.guest, 'All here');
    assert.ok(blocked, 'the worker was never asked for');
    for (const p of files) assert.equal(await savedHash(x.guest, p.split('/').pop()), sha(readFileSync(p)));
    await x.close();
  },
  'stopping removes only the unfinished file': async () => {
    const x = await transfer({
      files: [small[1], big],
      save: 'folder',
      accept: 'Accept and choose a folder',
      slow: 120,
    });
    await written(x.guest, 20 * MB);
    await click(x.guest, 'Stop');
    await sees(x.guest, 'You stopped this transfer');
    await new Promise((r) => setTimeout(r, 500));
    const names = await x.guest.evaluate(async () => {
      const n = [];
      for await (const k of (await navigator.storage.getDirectory()).keys()) n.push(k);
      return n;
    });
    assert.deepEqual(names, ['b.jpg']);
    assert.equal(await savedHash(x.guest, 'b.jpg'), sha(readFileSync(small[1])));
    await x.close();
  },
  'recipient’s tab crashes and continues': async () => {
    const x = await transfer({ files: [big], accept: 'Accept and save', slow: 120, jumpAt: 40 * MB });
    await written(x.guest, 60 * MB);
    void (await x.guest.createCDPSession()).send('Page.crash').catch(() => {});
    await new Promise((r) => setTimeout(r, 500));
    const back = await x.guest.browserContext().newPage();
    await back.evaluateOnNewDocument(instrument, {});
    await back.goto(await x.host.$eval('#link', (i) => i.value));
    await sees(back, 'Continue where you stopped');
    const had = await sizeOf(back, 'out');
    assert.ok(had >= 40 * MB && had < 150 * MB, `kept ${had}`);
    await click(back, 'Continue');
    await sees(back, 'All here');
    assert.equal(await savedHash(back), sha(readFileSync(big)));
    await x.close();
    return `kept ${Math.round(had / 1e6)} MB`;
  },
  'sender reloads, chooses the files again and continues': async () => {
    const x = await transfer({
      files: [small[1], big],
      save: 'folder',
      accept: 'Accept and choose a folder',
      slow: 120,
    });
    const link = await x.host.$eval('#link', (i) => i.value);
    await written(x.guest, 50 * MB);
    await x.host.reload();
    await sees(x.guest, 'It will continue when the sender reconnects');
    await sees(x.host, 'You have an unfinished transfer');
    await click(x.host, 'Continue it');
    const choose = async (...f) => (await x.host.waitForSelector('#files')).uploadFile(...f);
    await choose(small[0]);
    await sees(x.host, 'Those are different files');
    await choose(big);
    await sees(x.host, 'Still missing: b.jpg');
    await choose(small[1]);
    await x.host.waitForSelector('#link');
    assert.equal(await x.host.$eval('#link', (i) => i.value), link);
    await sees(x.guest, 'All here');
    const wrote = await x.guest.evaluate(() => __bytes);
    assert.ok(wrote < 204 * MB, `wrote ${wrote}, so it started again`);
    for (const p of [small[1], big]) assert.equal(await savedHash(x.guest, p.split('/').pop()), sha(readFileSync(p)));
    await sees(x.host, 'Delivered to 1 person');
    await x.host.reload();
    await sees(x.host, 'Send huge files');
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(!(await x.host.evaluate(() => document.body.innerText.includes('unfinished'))));
    assert.deepEqual(x.errors, []);
    await x.close();
  },
  'asking for files, and coming back to the same link': async () => {
    const [a, b] = await Promise.all([browser.createBrowserContext(), browser.createBrowserContext()]);
    const [asker, giver] = await Promise.all([a.newPage(), b.newPage()]);
    const errors = [];
    for (const p of [asker, giver]) {
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('dialog', (d) => d.accept());
    }
    await asker.goto(`${BASE}/#request`);
    await (await asker.waitForSelector('#sender')).type('Asha');
    await asker.type('#note', 'The wedding film');
    await click(asker, 'Create request link');
    await asker.waitForSelector('#link');
    const link = await asker.$eval('#link', (i) => i.value);
    await asker.goto('about:blank'); // away
    await giver.goto(link);
    await sees(giver, 'They aren’t here yet');
    await asker.goto(`${BASE}/#request`);
    await asker.waitForSelector('#link');
    assert.equal(await asker.$eval('#link', (i) => i.value), link);
    await sees(giver, 'Send files to Asha');
    await sees(giver, 'The wedding film');
    await (await giver.waitForSelector('#files')).uploadFile(small[1]);
    await click(giver, 'Send to Asha');
    await sees(giver, 'Asha can see your files');
    await sees(asker, '1 file, 3.15 MB');
    const taker = await a.newPage();
    await taker.evaluateOnNewDocument(instrument, {});
    await taker.goto(await asker.$eval('.devices a', (x) => x.href));
    await sees(taker, 'is sending you 1 file');
    await click(taker, 'Accept and save');
    await sees(taker, 'All here');
    assert.equal(await savedHash(taker), sha(readFileSync(small[1])));
    await sees(giver, 'Delivered to Asha');
    await click(asker, 'Close this link');
    await sees(asker, 'What do you need?');
    assert.deepEqual(errors, []);
    await Promise.all([a.close(), b.close()]);
  },
  'text that can be copied, and waits for approval': async () => {
    const words = 'https://example.com/a?b=1&c=2\n<b>not bold</b> ünï';
    const [a, b] = await Promise.all([browser.createBrowserContext(), browser.createBrowserContext()]);
    const links = [];
    for (const approve of [false, true]) {
      const page = await a.newPage();
      await page.goto(BASE);
      await page.bringToFront();
      await page.waitForSelector('.also .link');
      await click(page, 'Send text or a link');
      await page.waitForSelector('#text');
      await page.$eval('#text', (t, w) => (t.value = w), words);
      await click(page, 'Next');
      await page.waitForSelector('#password');
      await page.$eval('#password', (i) => (i.value = ''));
      if (approve)
        await page.evaluate(() =>
          [...document.querySelectorAll('label')].find((l) => l.textContent.startsWith('Ask me')).click(),
        );
      await click(page, 'Create link');
      await page.waitForSelector('#link');
      links.push(await page.$eval('#link', (i) => i.value));
    }
    const open = async (link) => {
      const page = await b.newPage();
      await page.goto(link);
      await sees(page, 'is sending you 1 file');
      return page.$$eval('.text pre', (p) => p.map((x) => x.textContent));
    };
    assert.deepEqual(await open(links[0]), [words]);
    assert.deepEqual(await open(links[1]), []);
    await Promise.all([a.close(), b.close()]);
  },
  'a sender the room wrongly thinks is there': async () => {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.evaluateOnNewDocument(() => {
      globalThis.WebSocket = class extends EventTarget {
        static OPEN = 1;
        readyState = 1;
        constructor() {
          super();
          setTimeout(() => {
            this.onopen?.();
            this.onmessage?.({ data: JSON.stringify({ t: 'host', on: true }) });
          }, 50);
        }
        send() {}
        close() {}
      };
    });
    await page.goto(`${BASE}/#${'0'.repeat(32)}.${'A'.repeat(22)}`);
    await sees(page, 'The sender isn’t here yet', 15_000);
    await page.browserContext().close();
  },
  'one connection crawls while the others race ahead': crawling(1),
  'every connection crawls': crawling(4),
  'remembers a name and choices without creating a link': async () => {
    const context = await browser.createBrowserContext();
    const open = async () => {
      const page = await context.newPage();
      await page.goto(BASE);
      return page;
    };
    const choose = async (page) => {
      await (await page.waitForSelector('#files')).uploadFile(small[0]);
      await sees(page, '1 file,');
    };
    const shown = (page) =>
      page.evaluate(() => [
        document.querySelector('#sender').value,
        ...[...document.querySelectorAll('.check input')].map((i) => i.checked),
        document.querySelector('#password').value,
      ]);
    const older = await open(); // left open the whole time
    const page = await open();
    await choose(page);
    await page.type('#sender', 'Asha');
    await page.click('.check input');
    const [, , , password] = await shown(page);
    await page.reload();
    await choose(page);
    const again = await shown(page);
    assert.deepEqual(again.slice(0, 3), ['Asha', true, false]);
    assert.notEqual(again[3], password); // a password is never kept
    await older.bringToFront();
    await choose(older);
    assert.deepEqual((await shown(older)).slice(0, 3), ['Asha', true, false]);
    // Typing elsewhere in a tab with older values must not bring them back.
    await page.bringToFront();
    await page.type('#sender', ' K');
    await older.bringToFront();
    await older.type('#note', 'Hello');
    await page.reload();
    await page.bringToFront();
    await choose(page);
    assert.equal((await shown(page))[0], 'Asha K');
    await page.goto(`${BASE}/#request`);
    await page.reload();
    assert.equal(await (await page.waitForSelector('#sender')).evaluate((i) => i.value), 'Asha K');
    await context.close();
  },
  'nearby devices': async () => {
    const [a, b] = await Promise.all([browser.createBrowserContext(), browser.createBrowserContext()]);
    const [one, two] = await Promise.all([a.newPage(), b.newPage()]);
    for (const [p, name] of [
      [one, 'Coral Otter'],
      [two, 'Quick Gull'],
    ]) {
      p.on('dialog', (d) => d.accept());
      await p.evaluateOnNewDocument((n) => localStorage.setItem('haul.device', n), name);
      // What the server gets to see.
      await p.evaluateOnNewDocument(() => {
        globalThis.__said = [];
        const { send } = WebSocket.prototype;
        WebSocket.prototype.send = function (m) {
          if (typeof m === 'string') __said.push(m);
          return send.call(this, m);
        };
      });
      await p.goto(`${BASE}/#nearby`);
    }
    await sees(one, 'Quick Gull');
    await sees(two, 'Coral Otter');
    assert.equal(await two.$eval('#device', (i) => i.value), 'Quick Gull'); // so its owner knows who they are
    await two.$eval('#device', (i) => (i.value = ''));
    await two.type('#device', '  Asha’s phone ');
    await two.keyboard.press('Enter');
    await sees(two, 'Saved.');
    await sees(one, 'Asha’s phone');
    assert.equal(await one.$$eval('.devices li', (l) => l.length), 1);
    assert.equal(await two.evaluate(() => localStorage.getItem('haul.device')), 'Asha’s phone');
    const [chooser] = await Promise.all([one.waitForFileChooser(), click(one, 'Send files')]);
    await chooser.accept([small[3]]); // that is all it takes
    await sees(one, 'Asha’s phone can see your files');
    await sees(two, '1 file, 700 KB');
    const href = await two.$eval('.devices a', (x) => x.href);
    const said = await one.evaluate(() => __said.join());
    assert.ok(
      said.includes('"box"') && !said.includes(href.split('#')[1].split('.')[0]),
      'the server could read the link',
    );
    const taker = await b.newPage();
    await taker.evaluateOnNewDocument(instrument, {});
    await taker.goto(href);
    await sees(taker, 'is sending you');
    await click(taker, 'Accept and save');
    await sees(taker, 'All here');
    assert.equal(await savedHash(taker), sha(readFileSync(small[3])));
    await sees(one, 'Delivered to Asha’s phone');
    await click(one, 'End transfer');
    await sees(one, 'Who do you want to send to?'); // ready for the next one
    await two.close();
    await sees(one, 'Looking for devices');
    await Promise.all([a.close(), b.close()]);
  },
  'the total counts real transfers and ignores silly numbers': async () => {
    const total = async () => {
      const page = await (await browser.createBrowserContext()).newPage();
      await page.goto(BASE);
      const n = await page.evaluate(async () => (await fetch('/api/hauled', { cache: 'no-store' })).json());
      await page.browserContext().close();
      return n;
    };
    const settled = async (from) => {
      for (let i = 0; i < 45; i++) {
        const n = await total();
        if (n.bytes !== from.bytes) return n;
        await new Promise((r) => setTimeout(r, 1000)); // the server remembers the numbers for 10 seconds
      }
      return from;
    };
    const start = await total();
    const x = await transfer({ files: [small[1]], accept: 'Accept and save', human: true });
    await sees(x.guest, 'All here');
    const next = await settled(start);
    assert.equal(next.bytes - start.bytes, 3 * MB + 1);
    assert.equal(next.transfers - start.transfers, 1);
    const home = await (await browser.createBrowserContext()).newPage();
    await home.goto(BASE);
    await sees(home, 'sent'); // on the first screen, without scrolling
    await home.browserContext().close();
    const link = await x.host.$eval('#link', (i) => i.value);
    await x.host.evaluate(
      (room) =>
        new Promise((done) => {
          const ws = new WebSocket(`${location.origin.replace('http', 'ws')}/ws/${room}`);
          ws.onopen = () => {
            for (const bytes of [9e15, 9e15, -5, 'x', 1.5]) ws.send(JSON.stringify({ t: 'hauled', bytes }));
            setTimeout(done, 500);
          };
        }),
      link.split('#')[1].split('.')[0],
    );
    const last = await settled(next);
    assert.ok(last.bytes - next.bytes < 1e9, `a made-up number added ${last.bytes - next.bytes}`);
    assert.equal(last.transfers - next.transfers, 1); // once for each connection
    await x.close();
  },
  'what shrinks is compressed on the way': async () => {
    const words = readFileSync(new URL('../package-lock.json', import.meta.url));
    const mixed = join(dir, 'mixed.txt');
    writeFileSync(mixed, Buffer.concat([...Array.from({ length: 300 }, () => words), readFileSync(small[1]), words]));
    const total = readFileSync(mixed).length;
    const notes = [];
    for (const relay of [true, false]) {
      const x = await transfer({ files: [mixed], relay, accept: 'Accept and save', breakAt: relay ? 0 : 3 });
      await sees(x.guest, 'All here');
      assert.equal(await savedHash(x.guest), sha(readFileSync(mixed)));
      if (relay) {
        const sent = await x.host.evaluate(() => __sent);
        assert.ok(sent < total * 0.6, `sent ${sent} of ${total}`);
        notes.push(`${Math.round((100 * sent) / total)}% sent`);
        assert.deepEqual(x.errors, []);
      }
      await x.close();
    }
    return notes.join();
  },
  'updating files that are already there': async () => {
    const { old, now } = versions();
    const how = { files: now, save: 'folder', accept: 'Accept and choose a folder', before: already(old) };
    const [x, y] = await Promise.all([transfer({ ...how, relay: true }), transfer(how)]);
    await sees(x.guest, '5 of these files are');
    await click(x.guest, 'Update them');
    await sees(x.guest, 'All here');
    await sees(x.guest, 'was already here');
    await matches(x.guest, now);
    assert.equal((await names(x.guest)).length, 6);
    const sent = await x.host.evaluate(() => __sent);
    assert.ok(sent < 10 * MB, `sent ${sent}`);
    await sees(x.host, 'Delivered to 1 person');
    await sees(y.guest, '5 of these files are');
    await click(y.guest, 'Keep both');
    await sees(y.guest, 'All here');
    await matches(y.guest, old);
    assert.equal(await savedHash(y.guest, 'edited (1).bin'), sha(readFileSync(now[0])));
    assert.deepEqual([...x.errors, ...y.errors], []);
    await Promise.all([x.close(), y.close()]);
    return `sent ${(sent / 1e6).toFixed(1)} of 91 MB`;
  },
  'an update that is stopped or reloaded leaves the old files whole': async () => {
    const { old, now } = versions();
    const other = join(dir, 'versions-other');
    mkdirSync(other);
    now[0] = join(other, 'edited.bin'); // nothing in common, so that it takes a while
    writeFileSync(now[0], randomBytes(80 * MB));
    const begin = async (then) => {
      const x = await transfer({
        files: [now[1], now[0]],
        save: 'folder',
        accept: 'Accept and choose a folder',
        before: already(old),
        slow: 400,
        jumpAt: 10 * MB,
      });
      await sees(x.guest, 'You already have');
      await click(x.guest, 'Update them');
      await written(x.guest, 25 * MB);
      assert.ok(!(await x.guest.evaluate(() => document.body.innerText.includes('All here'))), 'finished too soon');
      await then(x.guest); // at once, before it can finish
      return x;
    };
    const [x, y] = await Promise.all([begin((p) => click(p, 'Stop')), begin((p) => p.reload())]);
    await sees(x.guest, 'You stopped this transfer');
    await new Promise((r) => setTimeout(r, 500));
    await matches(x.guest, [old[0], now[1]]);
    await x.close();
    await sees(y.guest, 'Continue where you stopped');
    await matches(y.guest, [old[0], now[1]]);
    await click(y.guest, 'Continue');
    await sees(y.guest, 'All here');
    await matches(y.guest, [now[0], now[1], old[3]]);
    assert.equal((await names(y.guest)).length, 5);
    assert.deepEqual([...x.errors, ...y.errors], []);
    await y.close();
  },
  'folder keeps every file': async () => {
    const x = await transfer({ files: small, save: 'folder', accept: 'Accept and choose a folder' });
    await sees(x.guest, 'All here');
    for (const p of small) assert.equal(await savedHash(x.guest, p.split('/').pop()), sha(readFileSync(p)));
    assert.deepEqual(x.errors, []);
    await x.close();
  },
  'previews, picking files, approval and one person only': async () => {
    const png = join(dir, 'pic.png');
    writeFileSync(png, readFileSync(new URL('../public/icon-512.png', import.meta.url)));
    const files = [...small, png];
    const x = await transfer({
      files,
      save: 'folder',
      accept: 'Accept and choose a folder',
      password: false,
      rules: ['Ask me before each download', 'Only one person can download'],
      before: async (guest) => {
        assert.equal(await guest.$$eval('.thumbs img', (i) => i.filter((x) => x.naturalWidth).length), 1);
        await guest.click('.files label:nth-child(1)');
        await guest.click('.files label:nth-child(3)');
        await sees(guest, '3 of 5 files chosen');
      },
    });
    await sees(x.guest, 'needs to approve');
    await sees(x.host, 'Someone wants to download');
    await click(x.host, 'Allow');
    await sees(x.guest, 'All here');
    const names = await x.guest.evaluate(async () => {
      const n = [];
      for await (const k of (await navigator.storage.getDirectory()).keys()) n.push(k);
      return n;
    });
    assert.deepEqual(names.sort(), [files[1], files[3], files[4]].map((p) => p.split('/').pop()).sort());
    for (const n of names) assert.equal(await savedHash(x.guest, n), sha(readFileSync(join(dir, n))));
    const late = await (await browser.createBrowserContext()).newPage();
    await late.evaluateOnNewDocument(instrument, { save: 'folder' });
    await late.goto(await x.host.$eval('#link', (i) => i.value));
    await sees(late, 'is sending you');
    await click(late, 'Accept and choose a folder');
    await sees(late, 'Someone else has already accepted');
    // Declining, on a fresh transfer.
    const y = await transfer({
      files: [small[0]],
      accept: 'Accept and save',
      password: false,
      rules: ['Ask me before each download'],
    });
    await sees(y.host, 'Someone wants to download');
    await click(y.host, 'Decline');
    await sees(y.guest, 'The sender declined');
    assert.deepEqual([...x.errors, ...y.errors], []);
    await Promise.all([x.close(), y.close()]);
  },
  'no save dialog: ZIP through the browser download': async () => {
    const out = join(dir, 'dl');
    mkdirSync(out);
    const cdp = await browser.target().createCDPSession();
    const files = [...small, big];
    const x = await transfer({ files, save: 'browser', accept: 'Accept as one ZIP', password: false }).catch((e) => {
      throw e;
    });
    await cdp.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: out,
      browserContextId: x.guest.browserContext().id,
    });
    await sees(x.guest, 'All here');
    let zip;
    for (let i = 0; i < 100 && !(zip = readdirSync(out).find((f) => f.endsWith('.zip'))); i++)
      await new Promise((r) => setTimeout(r, 100));
    assert.ok(zip, `no download in ${readdirSync(out)}`);
    execFileSync('unzip', ['-tq', join(out, zip)]);
    // The Finder's own unarchiver is pickier than unzip.
    if (existsSync('/usr/bin/ditto')) {
      execFileSync('ditto', ['-xk', join(out, zip), join(dir, 'open')]);
      for (const p of files) {
        const name = readdirSync(join(dir, 'open')).find(
          (n) => n.normalize('NFC') === p.split('/').pop().normalize('NFC'),
        );
        assert.equal(sha(readFileSync(join(dir, 'open', name))), sha(readFileSync(p)));
      }
    }
    assert.deepEqual(x.errors, []);
    await x.close();
  },
};

const only = process.argv[3];
let failed = 0;
try {
  const queue = Object.entries(scenarios).filter(([n]) => !only || n.includes(only));
  const work = async () => {
    for (let next; (next = queue.shift());) {
      const [name, run] = next;
      const t = Date.now();
      try {
        const note = await run();
        console.log(`ok    ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)${note ? ` ${note}` : ''}`);
      } catch (e) {
        failed++;
        console.log(`FAIL  ${name}\n${e.stack}`);
      }
    }
  };
  // More at once would only compete for the same disk and processor, and run into time limits.
  await Promise.all(Array.from({ length: 4 }, work));
} finally {
  await browser.close();
  rmSync(dir, { recursive: true });
}
process.exit(failed ? 1 : 0);
