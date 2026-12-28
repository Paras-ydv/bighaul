// A picture of a finished transfer to share. It never includes names, files or the link.

import { SITE } from '../config.ts';
import { h } from './dom.ts';
import { duration, size } from './format.ts';
import { mixedCargo, SHIP, shipSVG } from './ship.ts';

const WIDTH = 1200;
const HEIGHT = 675;

async function shipImage() {
  const img = new Image();
  img.src = `data:image/svg+xml,${encodeURIComponent(shipSVG(mixedCargo()))}`;
  await img.decode();
  return img;
}

function waves(g: CanvasRenderingContext2D, y: number, fill: string, shift: number) {
  g.fillStyle = fill;
  g.beginPath();
  g.moveTo(-shift, HEIGHT);
  g.lineTo(-shift, y);
  for (let x = -shift; x < WIDTH + 80; x += 80) {
    g.quadraticCurveTo(x + 20, y - 16, x + 40, y);
    g.quadraticCurveTo(x + 60, y + 16, x + 80, y);
  }
  g.lineTo(WIDTH + 80, HEIGHT);
  g.fill();
}

async function picture(bytes: number, seconds: number): Promise<Blob> {
  const [ship] = await Promise.all([shipImage(), document.fonts.load('880 100px "Archivo Variable"')]);
  const c = document.createElement('canvas');
  c.width = WIDTH;
  c.height = HEIGHT;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffc933';
  g.fillRect(0, 0, WIDTH, HEIGHT);
  g.fillStyle = '#fff0b8';
  g.beginPath();
  g.arc(1020, 210, 100, 0, 7);
  g.fill();

  g.fillStyle = '#15303a';
  const say = (text: string, y: number, px: number, weight: number, stretch: CanvasFontStretch = 'expanded') => {
    g.font = `${weight} ${px}px "Archivo Variable"`;
    g.fontStretch = stretch;
    g.fillText(text, 56, y);
  };
  say('Haul', 84, 42, 880);
  say(size(bytes), 226, 148, 880);
  say(`browser to browser in ${duration(seconds)}`, 292, 44, 780);
  say(`${size(bytes / seconds)}/s on average. Nothing stored.`, 342, 30, 560, 'normal');
  g.textAlign = 'right';
  g.font = '640 28px "Archivo Variable"';
  g.fillText(new URL(SITE).host, WIDTH - 56, 82);

  waves(g, 610, '#1f8794', 30);
  const w = 790;
  g.drawImage(ship, 354, 652 - (w * SHIP.height) / SHIP.width, w, (w * SHIP.height) / SHIP.width);
  waves(g, 636, '#0c5c6c', 0);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('No picture'))), 'image/png'));
}

export function receipt(bytes: number, ms: number, sent: boolean) {
  const seconds = Math.max(1, ms / 1000);
  const text = `${sent ? 'Sent' : 'Received'} ${size(bytes)} straight from browser to browser in ${duration(seconds)}. No account, nothing stored.`;
  const img = h('img', { alt: text, width: WIDTH, height: HEIGHT });
  const save = h('a', { class: 'button', download: 'haul-receipt.png' }, 'Save picture');
  const post = new URL('https://x.com/intent/post');
  post.searchParams.set('text', text);
  post.searchParams.set('url', SITE);
  void picture(bytes, seconds).then((b) => {
    img.src = save.href = URL.createObjectURL(b);
  });
  return h(
    'section',
    { class: 'receipt' },
    img,
    h(
      'div',
      { class: 'row' },
      h('a', { class: 'button primary', href: post.href, target: '_blank', rel: 'noopener' }, 'Post on X'),
      save,
    ),
  );
}
