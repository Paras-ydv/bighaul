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
function instrument({ relay, save, breakAt }) {
  globalThis.__sockets = [];
  globalThis.__rtc = [];
  globalThis.__writes = 0;
  const WS = WebSocket;
  globalThis.WebSocket = class extends WS {
    constructor(...a) {
      super(...a);
      __sockets.push(this);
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
  if (save === 'browser') {
    delete window.showSaveFilePicker;
    delete window.showDirectoryPicker;
    return;
  }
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
  window.showSaveFilePicker = async () => {
    const file = await (await navigator.storage.getDirectory()).getFileHandle('out', { create: true });
    return {
      createWritable: async () => {
        const w = await file.createWritable();
        return {
          write: async (b) => {
            await w.write(b);
            if (++__writes === breakAt) globalThis.__break();
          },
          close: () => w.close(),
          abort: () => w.abort(),
        };
      },
    };
  };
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
}) {
  const [a, b] = await Promise.all([browser.createBrowserContext(), browser.createBrowserContext()]);
  const [host, guest] = await Promise.all([a.newPage(), b.newPage()]);
  const errors = [];
  for (const p of [host, guest]) {
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  }
  await Promise.all([
    host.evaluateOnNewDocument(instrument, { relay }),
    guest.evaluateOnNewDocument(instrument, { relay, save, breakAt }),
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
const savedHash = (page, name = 'out') =>
  page.evaluate(async (n) => {
    const f = await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile();
    const d = await crypto.subtle.digest('SHA-256', await f.arrayBuffer());
    return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }, name);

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

const scenarios = {
  'direct, one large file': single({}),
  'relayed, one large file': single({ relay: true, password: false }),
  'direct, connection cut part-way': single({ breakAt: 15 }),
  'relayed, connection cut part-way': single({ relay: true, breakAt: 15 }),
  'going back from the setup page': async () => {
    const page = await (await browser.createBrowserContext()).newPage();
    const choose = async (...files) => (await page.waitForSelector('#files')).uploadFile(...files);
    const home = 'Send 50';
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
  await Promise.all(
    Object.entries(scenarios)
      .filter(([n]) => !only || n.includes(only))
      .map(async ([name, run]) => {
        const t = Date.now();
        try {
          const note = await run();
          console.log(`ok    ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)${note ? ` ${note}` : ''}`);
        } catch (e) {
          failed++;
          console.log(`FAIL  ${name}\n${e.stack}`);
        }
      }),
  );
} finally {
  await browser.close();
  rmSync(dir, { recursive: true });
}
process.exit(failed ? 1 : 0);
