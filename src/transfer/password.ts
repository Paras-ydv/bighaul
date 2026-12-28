import { randomBytes } from './crypto.ts';

const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'; // 31 that are hard to misread

/** Three groups of four letters and digits: about 59 bits. */
export function newPassword() {
  const out: string[] = [];
  // Bytes from 248 up are skipped so every letter is equally likely.
  while (out.length < 12) for (const b of randomBytes(24)) if (b < 248 && out.length < 12) out.push(LETTERS[b % 31]);
  return [0, 4, 8].map((i) => out.slice(i, i + 4).join('')).join('-');
}
