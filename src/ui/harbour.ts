import { h } from './dom.ts';
import { cargo, mixedCargo, shipSVG } from './ship.ts';

const CRANE = `<svg viewBox="0 0 220 260"><g fill="none" stroke="currentColor" stroke-width="9">
<path d="M40 212V62M128 212V62M8 62h206M84 62V14L8 62M84 14l126 48"/><path d="M40 138h88M40 138l88-76" stroke-width="5"/></g>
<path d="M176 66v44M164 110h24" stroke="currentColor" stroke-width="3" fill="none"/>
<rect x="30" y="48" width="34" height="26" fill="#d8492a"/><path d="M0 208h170v52H0z" class="pier"/><path d="M0 208h170v9H0z" class="edge"/></svg>`;

/**
 * The scene at the top of every page. The ship carries the files from the
 * sender's dock to the recipient's, and its position is the progress.
 *
 * Only transforms are animated, so it costs next to nothing during a transfer.
 */
export class Harbour {
  readonly over = h('div', { class: 'over' });
  readonly sun = h('div', { class: 'sun' });
  private ship = h('div', { class: 'bob' });
  private from = h('b', { class: 'sign' });
  private to = h('b', { class: 'sign' });
  private water: HTMLElement;
  readonly el: HTMLElement;

  constructor() {
    const dock = (side: string, sign: HTMLElement) => {
      const crane = h('div', { class: 'crane' });
      crane.innerHTML = CRANE;
      sign.classList.add(side);
      return h('div', { class: `dock ${side}` }, crane);
    };
    this.water = h(
      'div',
      { class: 'water' },
      h('div', { class: 'wave far' }),
      dock('left', this.from),
      dock('right', this.to),
      h('div', { class: 'ship' }, this.ship),
      h('div', { class: 'wave near' }),
      this.from,
      this.to,
    );
    this.water.setAttribute('aria-hidden', 'true');
    this.el = h('section', { class: 'harbour' }, this.sun, this.over, this.water);
  }

  /** A full screen with room for words above the ship. */
  welcome() {
    this.el.className = 'harbour welcome';
    this.ship.innerHTML = shipSVG(mixedCargo());
  }

  /** A strip with a dock at each end. */
  crossing(from: string, to: string) {
    this.el.className = 'harbour crossing';
    this.over.replaceChildren();
    this.sun.replaceChildren();
    this.from.textContent = from;
    this.to.textContent = to;
    this.progress(0);
  }

  load(sizes: number[]) {
    this.ship.innerHTML = shipSVG(cargo(sizes));
  }

  /** From 0, at the sender's dock, to 1, at the recipient's. */
  progress(part: number) {
    this.water.style.setProperty('--at', String(Math.min(1, Math.max(0, part))));
  }

  /** The containers hop when everything has arrived. */
  celebrate() {
    this.el.classList.remove('party');
    void this.el.offsetWidth; // restarts the animation
    this.el.classList.add('party');
  }
}
