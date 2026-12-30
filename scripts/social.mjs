// Draws public/social.png (the link preview) and public/icon-512.png from the running site.
//   npm run dev, then: node scripts/social.mjs
import { readFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { chrome } from '../test/chrome.mjs';

const browser = await puppeteer.launch({ executablePath: chrome(), headless: true });
const page = await browser.newPage();
await page.emulateMediaFeatures([
  { name: 'prefers-color-scheme', value: 'light' },
  { name: 'prefers-reduced-motion', value: 'reduce' },
]);

await page.setViewport({ width: 1200, height: 630 });
await page.goto(process.argv[2] ?? 'http://localhost:8799', { waitUntil: 'networkidle0' });
await page.addStyleTag({
  content: `
    header a:not(.brand), .over .row, .over .also, .drop-hint, .depths, footer { display: none !important }
    header { padding-top: 26px } .brand { font-size: 40px }
    .welcome .sun { width: 170px } .sun > * { display: none }
    .welcome { min-height: 630px } .welcome .over { padding-top: 104px; gap: 20px }
    .over h1 { font-size: 84px } .over p { font-size: 28px; font-weight: 560; max-width: none }
    .welcome .water { --ship: 780px; height: 270px }`,
});
await page.evaluate(() => {
  document.querySelector('.over p').textContent = 'No account. No waiting for an upload. Nothing stored.';
});
await page.screenshot({ path: 'public/social.png' });

await page.setViewport({ width: 512, height: 512 });
await page.setContent(
  `<style>*{margin:0}svg{display:block;width:512px;height:512px}</style>${readFileSync('public/icon.svg', 'utf8')}`,
);
await page.screenshot({ path: 'public/icon-512.png', omitBackground: true });
await browser.close();
