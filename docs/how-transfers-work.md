# How transfers work

```
 sender's browser ───────── WebRTC, 4–32 lanes   ───────── recipient's browser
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

File data is split across several WebRTC connections, called lanes. Each has its own congestion control and slows down
whenever it loses a packet, so over a long distance many lanes are much faster than one. On a slow line they get in each
other's way. So a transfer starts with 4 lanes, measures how fast data leaves, tries more (up to 32), and keeps them only
if that is at least 15% faster. When both sides are close together it stays at 4.

Every piece carries its offset, so the recipient can put pieces back in order. The recipient confirms what it has
written, and the sender only stays a limited distance ahead: 32 MiB when direct and 6 MiB when relayed. This keeps memory
use low when a disk is slow.

A lane that loses many packets at once can crawl for seconds while the others race ahead. Each lane is therefore given
only about half a second of data at a time. If a piece is still late, the recipient says so (`gap`), and the sender sends
everything on that lane again through the others.

After an outage, every lane can crawl at once, for minutes, on a network that is fine again. New connections start at full
speed. So when fewer than two lanes still work, or data leaves 8 times slower than before for 3 seconds, the sender opens
new lanes and moves what is missing onto them. It waits longer before each further attempt, in case the network really is
that slow.

If WebRTC can't connect, sealed chunks go through the room's WebSocket instead.

## Sending less (`src/transfer/pack.ts`, `src/transfer/same.ts`)

Most of a transfer's time is spent on the network, so the sender leaves out what it can. Both ideas come from
[rsync](https://github.com/RsyncProject/rsync). No code does: rsync is GPL and Haul is MIT.

- **Compression.** Files are read in 4 MiB blocks. The sender tries a 128 KiB sample of each block, and compresses the
  block only if the sample gets at least 10% smaller. Text, code and spreadsheets shrink a lot. Photos, videos and
  archives don't, and are sent as they are. The format is `deflate-raw`, the best one that browsers' own
  `CompressionStream` could make when this was measured in December 2026. Two background threads do the work.
- **Updating.** If the chosen folder already has files with the same names, the recipient can update them. Their browser
  sends a hash of every megabyte, and the sender leaves out the megabytes that match. rsync also finds data that has
  moved within a file. Haul doesn't, so adding a byte at the start of a file means sending all of it.

A file being updated stays as it was until the new version is complete, so stopping never leaves a mix of the two.

The recipient says whether it understands compressed blocks, so different versions of Haul can work together.

## Resuming

The recipient keeps count of the bytes it has saved. After a dropped connection both sides rejoin the room, prove the
key again, and the sender continues from that count.

### After a page was closed

Each browser remembers what it needs in its own IndexedDB (`src/files/memory.ts`), for up to a week. File contents are
never copied there.

- **The sender** keeps the link's token, secret, password and the list of files. A page can't reopen files by itself, so
  the sender chooses them again. They must have the same names, sizes and dates. The link stays the same.
- **The recipient** keeps the key, the chosen folder or file, and which file was being written. Files are written from
  start to end, so the size on the disk is how far it got. This only works when Haul writes to the disk itself, not for
  ZIPs or normal downloads. An update is compared again instead, starting with the file it had reached.

Chrome keeps what a page wrote only when the file is closed, and checks the whole file each time, at about 5 seconds a
gigabyte. So Haul closes the file when the page is being closed, which Chrome completes in the background. It also does
so now and then during the transfer, for crashes, using at most about a tenth of the time.

If the page goes away in the middle of a write, everything since the file was last closed is lost. So a background worker
(`src/files/pen.worker.ts`) does the writing. When someone leaves during a write, the browser asks “Leave site?”, which
stops the page but not the worker, so the worker finishes the write and closes the file meanwhile.

## Saving (`src/files/sinks.ts`)

- **Chrome and Edge on computers** write straight to a file or folder the recipient chooses.
- **Other browsers** use a normal download, fed by a service worker (`public/sw.js`). Several files become one ZIP,
  written as it arrives. The ZIP isn't compressed, so its exact size is known at the start.

## The room (`worker/room.ts`)

One room serves one link and up to 16 recipients. It passes messages along, writes nothing to storage, and sleeps when
nobody is talking.

## Asking for files (`src/pages/request.ts`, `src/pages/give.ts`)

`https://…/#ask.<room>.<secret>`

The person asking opens a room, as a sender would, with no files in it. Someone who opens the link starts an ordinary
transfer of their own and passes its link back through that room, sealed. Everything after that is a normal transfer.

## Nearby devices (`src/transfer/nearby.ts`, `worker/lobby.ts`)

Devices that open the page join a lobby named after the hash of their IPv4 address, or of the first half of their IPv6
address. Each announces a name, made up until its owner types one, and a public key. Links are sealed for one device with ECDH and AES-GCM.

A device using IPv4 and one using IPv6 won't see each other, even on the same Wi-Fi.

## The total (`worker/counter.ts`)

When a transfer finishes, the recipient's browser tells the room how many bytes it received. The room caps what one
connection can add and passes it to a counter, which stores only that sum and how many transfers have finished.
