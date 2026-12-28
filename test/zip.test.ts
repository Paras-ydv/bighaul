import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { crc32 as reference } from 'node:zlib';
import { crc32, ZipWriter, zipSize } from '../src/files/zip.ts';

test('crc32 matches zlib at every alignment', () => {
  const b = new Uint8Array(1003).map((_, i) => (i * 7919) & 255);
  for (let i = 0; i < 20; i++) assert.equal(crc32(b.subarray(i)), reference(b.subarray(i)));
  assert.equal(crc32(b.subarray(500), crc32(b.subarray(0, 500))), reference(b));
});

test('archives past 4 GB open in unzip and Python', () => {
  const dir = mkdtempSync(join(tmpdir(), 'haul-'));
  try {
    // A sparse 4.1 GB file of zeros costs no disk space. Its CRC is built from repeated blocks.
    const zeros = new Uint8Array(64 * 1024 ** 2);
    const blocks = 66;
    let crc = 0;
    for (let i = 0; i < blocks; i++) crc = reference(zeros, crc);
    const text = new TextEncoder().encode('hello');
    const files = [
      { name: 'big.bin', size: zeros.length * blocks, crc },
      { name: 'फ़ोटो/hello.txt', size: 5, crc: crc32(text), text },
      { name: 'empty', size: 0, crc: 0 },
    ];
    const path = join(dir, 'a.zip');
    const fd = openSync(path, 'w');
    const zip = new ZipWriter();
    for (const f of files) {
      writeSync(fd, zip.begin(f.name, f.size), 0, undefined, zip.offset - f.size - zipHead(f));
      if (f.text) writeSync(fd, f.text, 0, undefined, zip.offset - f.size);
      const at = zip.offset;
      writeSync(fd, zip.end(f.crc), 0, undefined, at);
    }
    const at = zip.offset;
    writeSync(fd, zip.finish(), 0, undefined, at);
    closeSync(fd);
    assert.equal(statSync(path).size, zipSize(files));
    assert.match(execFileSync('unzip', ['-t', path], { encoding: 'utf8' }), /No errors detected/);
    const script = join(dir, 'check.py');
    writeFileSync(
      script,
      'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert [i.file_size for i in z.infolist()]==[' +
        files.map((f) => f.size) +
        ']\nassert z.read(z.namelist()[1])==b"hello"\n',
    );
    execFileSync('python3', ['-I', script, path]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

const zipHead = (f: { name: string; size: number }) =>
  30 + new TextEncoder().encode(f.name).length + (f.size >= 0xffffffff ? 20 : 0);
