# Haul

Send huge files straight from one browser to another. No account, no waiting for an upload, and no files stored.

**[bighaul.pages.dev](https://bighaul.pages.dev)**

![Haul: send huge files straight to anyone](public/social.png)

## How it works

1. The sender chooses files. Their browser makes a link and a password.
2. The recipient opens the link, types the password and accepts.
3. Files go from the sender's disk to the recipient's disk over WebRTC. If a network blocks that, the same data goes
   through a relay, encrypted.

Both pages stay open during a transfer. If the connection drops, it reconnects and continues from the last byte. If a
page is closed, opening Haul again in the same browser within a week offers to continue.

## Features

- Folders, thousands of files and very large files, without filling up memory
- Compresses what shrinks, and sends only what changed when updating files that are already there
- Continuing after either page was closed, or the browser crashed
- A link that asks other people for files
- Text and links, which the recipient can copy from the page
- Sending to a nearby device without a link
- End-to-end encryption, with an optional password
- Photo and video previews before accepting, and a choice of which files to take
- Approval for each download, or a limit of one person
- Drop, paste, QR code, and a notification when a transfer finishes
- A running total on the home page of everything sent with Haul
- A picture of the finished transfer to share, which never shows names, files or the link

## Run it

You need Node 22.12 or later.

```sh
git clone https://github.com/Paras-ydv/bighaul.git
cd bighaul
npm install
npm run dev        # http://localhost:8799
```

| Command            | What it does                                                       |
| ------------------ | ------------------------------------------------------------------ |
| `npm run dev`      | Builds the site and runs it with its rooms on this computer        |
| `npm run check`    | Checks types and formatting                                        |
| `npm run format`   | Formats the code                                                   |
| `npm test`         | Checks the ZIP writer, including archives over 4 GB                |
| `npm run test:e2e` | Runs whole transfers in Chrome. Needs `npm run dev` running        |
| `npm run social`   | Redraws the link preview and app icon. Needs `npm run dev` running |

## Find your way around

| Folder          | What's inside                                                |
| --------------- | ------------------------------------------------------------ |
| `src/pages/`    | Each screen: home, setup, sending, receiving and the rest    |
| `src/ui/`       | The harbour scene, the ship, the receipt and small helpers   |
| `src/files/`    | Choosing files, previews, ZIP writing and saving to disk     |
| `src/transfer/` | Encryption, WebRTC, the relay, and both ends of a transfer   |
| `worker/`       | Introducing browsers, relaying for them, and the total       |
| `pages/`        | Cloudflare Pages settings, which pass requests to the Worker |

[docs/how-transfers-work.md](docs/how-transfers-work.md) explains the connection, encryption and resuming.

## Host your own

Haul runs on Cloudflare's free plan: a Worker for the rooms and a Pages project for the site.

1. Change the names in `wrangler.jsonc` and `pages/wrangler.jsonc`. The `service` in the second must match the `name`
   in the first.
2. Set `VITE_SITE` in `.env` to your address. Link previews and shared posts use it.
3. Run `npm run deploy:rooms`.
4. Run `npx wrangler pages project create <name> --production-branch main`, then `npm run deploy`.

`npm run deploy:rooms` drops open connections, which then reconnect and continue. `npm run deploy` leaves the rooms
running.

`wrangler` is pinned to 4.172.1 because newer releases need Node 22.19 or later.

### What it costs (checked 28 December 2026)

Page visits are free, except that an open home page asks for the total once a minute, for up to ten minutes. A direct
transfer uses only a few small messages. A relayed one uses Durable Object time and
requests, and Workers Free includes 100,000 requests and 13,000 GB-s a day. Past that, new connections fail until
00:00 UTC. On Workers Paid, use beyond the included amounts is billed. See Cloudflare's
[pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and
[limits](https://developers.cloudflare.com/durable-objects/platform/limits/).

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Report security
problems [privately](SECURITY.md).

## Licence

[MIT](LICENSE)
