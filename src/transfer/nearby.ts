import { Envelope } from './crypto.ts';
import type { Gift } from './peer.ts';
import { RoomSocket, type Device } from './room.ts';

const FIRST = [
  'Amber',
  'Brave',
  'Calm',
  'Coral',
  'Golden',
  'Jolly',
  'Lucky',
  'Mellow',
  'Misty',
  'Quick',
  'Rosy',
  'Swift',
];
const SECOND = [
  'Crab',
  'Dolphin',
  'Gull',
  'Heron',
  'Lobster',
  'Narwhal',
  'Otter',
  'Pelican',
  'Puffin',
  'Seal',
  'Turtle',
  'Whale',
];

/** A name people can read out across a room. Kept, so a device is recognised next time. */
function ownName() {
  const pick = (from: string[]) => from[crypto.getRandomValues(new Uint8Array(1))[0] % from.length];
  const name = localStorage.getItem('haul.device') ?? `${pick(FIRST)} ${pick(SECOND)}`;
  localStorage.setItem('haul.device', name);
  return name;
}
function ownKind() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return 'Linux';
}

type Note = ({ t: 'give' } & Gift) | { t: 'took' };

/** Other devices on the same internet connection that also have this page open. */
export class Nearby {
  onchange: () => void = () => {};
  ongift: (from: Device, gift: Gift) => void = () => {};
  ontook: (from: Device) => void = () => {};
  devices: Device[] = [];
  online = false;
  readonly name = ownName();
  private room?: RoomSocket;
  private envelope!: Envelope;

  async open() {
    this.envelope = await Envelope.create();
    const room = (this.room = new RoomSocket('nearby'));
    room.onstate = (online) => {
      this.online = online;
      if (online) room.tell({ t: 'me', name: this.name, kind: ownKind(), key: this.envelope.key });
      else this.devices = [];
      this.onchange();
    };
    room.onevent = async (e) => {
      if (e.t === 'devices') {
        this.devices = e.list.filter((d) => d.id !== e.you);
        this.onchange();
      } else if (e.t === 'from') {
        const from = this.devices.find((d) => d.id === e.id);
        const note = from && ((await this.envelope.open(from.key, e.box).catch(() => {})) as Note | undefined);
        if (note?.t === 'give') {
          this.ongift(from!, note);
          void this.post(from!, { t: 'took' });
        } else if (note?.t === 'took') this.ontook(from!);
      }
    };
  }

  private async post(to: Device, note: Note) {
    this.room?.tell({ t: 'to', id: to.id, box: await this.envelope.seal(to.key, note) });
  }
  give = (to: Device, gift: Gift) => this.post(to, { t: 'give', ...gift });

  close() {
    this.room?.close();
  }
}
