// The container ship, drawn as an SVG so the page, the receipt and the link
// preview can all share it.

const COLORS = ['#2467d1', '#d8492a', '#0f8a62', '#f7f3ea', '#83407a', '#f08fa6'];
export const color = (i: number) => COLORS[i % COLORS.length];

export const SHIP = { width: 800, height: 262 };
const STACKS = [5, 5, 5, 5, 5, 5, 5, 5, 4, 3]; // containers in each stack, stern to bow
const BOX = { x: 196, y: 172, w: 52, h: 23, gap: 2 };
export const BOXES = STACKS.reduce((a, b) => a + b, 0);

/** Colours for the ship's containers, shared out between files by size. */
export function cargo(sizes: number[]): string[] {
  const total = sizes.reduce((a, b) => a + b, 0);
  let file = 0;
  let end = sizes[0] ?? 0;
  return Array.from({ length: BOXES }, (_, i) => {
    const middle = ((i + 0.5) / BOXES) * total;
    while (end < middle && file < sizes.length - 1) end += sizes[++file];
    return color(file);
  });
}

/** Mixed containers for when there are no files yet. */
export const mixedCargo = () =>
  Array.from({ length: BOXES }, (_, i) => color((i * 7 + (i >> 2) * 3 + (i % 3)) % COLORS.length));

function container(x: number, y: number, fill: string, order: number) {
  let ribs = '';
  for (let k = 1; k < 7; k++) ribs += `M${x + (BOX.w * k) / 7} ${y + 4}v${BOX.h - 8}`;
  return (
    `<g class="box" style="--i:${order}"><rect x="${x}" y="${y}" width="${BOX.w}" height="${BOX.h}" fill="${fill}"/>` +
    `<path d="${ribs}" stroke="#000" stroke-opacity=".2" stroke-width="1.5"/>` +
    `<path d="M${x} ${y + 1.5}h${BOX.w}" stroke="#fff" stroke-opacity=".35" stroke-width="3"/>` +
    `<path d="M${x} ${y + BOX.h - 1.5}h${BOX.w}" stroke="#000" stroke-opacity=".22" stroke-width="3"/></g>`
  );
}

export function shipSVG(colors: string[]): string {
  let boxes = '';
  let i = 0;
  STACKS.forEach((height, column) => {
    for (let row = 0; row < height; row++, i++) {
      boxes += container(BOX.x + column * (BOX.w + BOX.gap), BOX.y - (row + 1) * (BOX.h + BOX.gap), colors[i], i);
    }
  });
  const windows = [0, 1, 2]
    .map((r) =>
      [0, 1, 2, 3].map((c) => `<rect x="${88 + c * 21}" y="${88 + r * 26}" width="12" height="11" rx="1.5"/>`).join(''),
    )
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SHIP.width} ${SHIP.height}" width="${SHIP.width}" height="${SHIP.height}">
<rect x="104" y="6" width="34" height="42" fill="#d8492a"/><rect x="104" y="6" width="34" height="11" fill="#15303a"/><path d="M127 6h11v42h-11z" fill="#000" opacity=".18"/>
<path d="M170 44V14M162 22h16" stroke="#15303a" stroke-width="4"/>
<path d="M76 74h108v100H76z" fill="#fbfaf5"/><path d="M160 74h24v100h-24z" fill="#cfdadb"/>
<path d="M62 44h130v32H62z" fill="#fbfaf5"/><path d="M160 44h32v32h-32z" fill="#cfdadb"/><path d="M70 52h114v13H70z" fill="#15303a"/>
<g class="windows" fill="#2f5e6d">${windows}</g>
${boxes}
<path d="M24 170h690l64-20c6-2 12 3 9 9l-37 103H62C40 240 26 206 24 170z" fill="#15303a" class="hull"/>
<path d="M714 170l64-20c6-2 12 3 9 9l-37 103h-46c16-28 20-60 10-92z" fill="#fff" opacity=".1"/>
<path d="M24 170h690l64-20" fill="none" stroke="#fbfaf5" stroke-width="5"/>
<path d="M38 222h726l-14 40H62c-10-11-18-25-24-40z" fill="#d8492a"/>
<path d="M722 182v14m-7-5q7 12 14 0" fill="none" stroke="#fbfaf5" stroke-width="3.5"/>
<path d="M250 184v26M250 197h22M272 184v26M284 210l13-26 13 26M288 202h18M322 184v15q0 11 11 11t11-11v-15M358 184v24h18" fill="none" stroke="#fbfaf5" stroke-width="6.5"/>
</svg>`;
}
