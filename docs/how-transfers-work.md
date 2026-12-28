# How transfers work

```
 sender's browser ───────── WebRTC, 4 connections ───────── recipient's browser
        │                                                          │
        └── WebSocket ──► room (Cloudflare Durable Object) ◄── WebSocket ┘
                 introductions, and an encrypted relay if WebRTC fails
```

## The link

`https://…/#<room>.<secret>`

- **Room** is the first 32 hex digits of the SHA-256 hash of a random token that only the sender has. The room can
  recognise the sender by hashing the token, so it doesn't need to remember anything.
- **Secret** is 16 random bytes. Browsers don't send the part of an address after `#` to servers.

## Keys and the password (`src/transfer/crypto.ts`)

The transfer key is PBKDF2 of the password, salted with the secret, with 600,000 rounds. Without a password, the secret
is the key. Each side proves it has the key by answering a random challenge with an HMAC, so the password never leaves
the browser. The sender's browser blocks the link after 20 wrong answers.

Each connection gets its own AES-GCM keys, derived with HKDF. They protect the file list and everything sent through
the relay. Direct file data is encrypted by WebRTC itself.

## Moving bytes (`src/transfer/peer.ts`)

File data is split across four WebRTC connections, because one connection is often limited well below the speed of
the network. Every chunk carries its offset, so the recipient can put chunks back in order. The recipient confirms what
it has written, and the sender only stays a limited distance ahead: 32 MiB when direct and 6 MiB when relayed. This
keeps memory use low when a disk is slow.

If WebRTC can't connect, sealed chunks go through the room's WebSocket instead.

## Resuming

The recipient keeps count of the bytes it has saved. After a dropped connection both sides rejoin the room, prove the
key again, and the sender continues from that count. The count lives in the page, so reloading starts over.

## Saving (`src/files/sinks.ts`)

- **Chrome and Edge on computers** write straight to a file or folder the recipient chooses.
- **Other browsers** use a normal download, fed by a service worker (`public/sw.js`). Several files become one ZIP,
  written as it arrives. The ZIP isn't compressed, so its exact size is known at the start.

## The room (`worker/index.ts`)

One room serves one link and up to 16 recipients. It passes messages along, writes nothing to storage, and sleeps when
nobody is talking.
