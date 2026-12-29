// The link's fragment holds a secret that browsers never send to a server.
// Everything the two browsers say through the room, including the WebRTC
// handshake, is sealed with keys derived from that secret and the password.

type Bytes = Uint8Array<ArrayBuffer>;
const enc = new TextEncoder();

export const randomBytes = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n));
export const toHex = (b: Bytes) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
export const toB64 = (b: Bytes) =>
  btoa(String.fromCharCode(...b))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
export const fromB64 = (s: string): Bytes =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const sha256 = async (s: string): Promise<Bytes> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));

export function join(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Shared key for this transfer. Guessing the password offline also needs the link. */
export async function transferKey(secret: Bytes, password: string): Promise<Bytes> {
  if (!password) return secret;
  const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, [
    'deriveBits',
  ]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: secret, iterations: 600_000 }, base, 256),
  );
}

const hmacKey = (key: Bytes) =>
  crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

export async function prove(key: Bytes, role: 'guest' | 'host', nonces: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(key), join(enc.encode(role), nonces)));
}
export async function checkProof(key: Bytes, role: 'guest' | 'host', nonces: Bytes, proof: Bytes) {
  return crypto.subtle.verify('HMAC', await hmacKey(key), proof, join(enc.encode(role), nonces));
}

/** A key pair for one visit, for sealing short messages to another device that has announced its public key. */
export class Envelope {
  private constructor(
    private own: CryptoKeyPair,
    readonly key: string,
  ) {}

  static async create() {
    const own = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    return new Envelope(own, toB64(new Uint8Array(await crypto.subtle.exportKey('raw', own.publicKey))));
  }

  private async shared(theirs: string) {
    const key = await crypto.subtle.importKey('raw', fromB64(theirs), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: key }, this.own.privateKey, 256);
    const base = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    const salt = await sha256([this.key, theirs].sort().join('.'));
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('haul nearby') },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  }
  async seal(theirs: string, message: object) {
    const iv = randomBytes(12);
    const data = enc.encode(JSON.stringify(message));
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.shared(theirs), data);
    return toB64(join(iv, new Uint8Array(sealed)));
  }
  async open(theirs: string, box: string): Promise<unknown> {
    const b = fromB64(box);
    const iv = b.slice(0, 12);
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await this.shared(theirs), b.slice(12));
    return JSON.parse(new TextDecoder().decode(data));
  }
}

/** AES-GCM over an ordered stream. Counters make dropped, repeated or reordered frames fail to open. */
export class Sealer {
  private out = 0;
  private in = 0;
  private constructor(
    private key: CryptoKey,
    private host: boolean,
  ) {}

  static async create(key: Bytes, nonces: Bytes, host: boolean) {
    const base = await crypto.subtle.importKey('raw', key, 'HKDF', false, ['deriveKey']);
    const aes = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: nonces, info: enc.encode('haul session') },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    return new Sealer(aes, host);
  }

  private iv(fromHost: boolean, n: number): Bytes {
    const iv = new Uint8Array(12);
    iv[0] = fromHost ? 1 : 0;
    new DataView(iv.buffer).setBigUint64(4, BigInt(n));
    return iv;
  }
  async seal(data: Bytes): Promise<Bytes> {
    return new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv: this.iv(this.host, this.out++) }, this.key, data),
    );
  }
  async open(data: Bytes): Promise<Bytes> {
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: this.iv(!this.host, this.in++) }, this.key, data),
    );
  }
}
