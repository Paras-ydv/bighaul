import { existsSync } from 'node:fs';

const PLACES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

/** Where Chrome is installed. Set CHROME to use another Chromium browser. */
export function chrome() {
  const found = process.env.CHROME ?? PLACES.find((p) => existsSync(p));
  if (!found) throw new Error('Chrome was not found. Set CHROME to the path of a Chromium browser.');
  return found;
}
