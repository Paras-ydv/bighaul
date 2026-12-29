# Contributing

Thanks for helping. Small fixes can go straight to a pull request. For anything larger, open an issue first so we can
agree on the approach.

## Make a change

1. Fork the repository and create a branch.
2. Run `npm install`, then `npm run dev`, and open http://localhost:8799 in two windows.
3. Make the change. Add a scenario to `test/e2e.mjs` if it changes how transfers behave.
4. Run `npm run format`, `npm run check` and `npm test`.
5. With `npm run dev` still running, run `npm run test:e2e`. Add part of a scenario's name to run only that one:
   `node test/e2e.mjs http://localhost:8799 "folder"`.
6. Open a pull request that says what changed and how you tested it. Include screenshots for visual changes.

## What to keep in mind

- **No files are stored.** The server must never write files, names or links to storage or logs. Its only stored value is
  the total number of bytes sent. What a browser needs to continue a transfer stays in that browser.
- **The server can't read anything.** Names, previews and relayed data are encrypted before they leave the browser.
- **Memory stays flat.** Never hold a whole file in memory. Transfers can be larger than the computer's RAM.
- **Few dependencies.** The site ships one font and one QR code library. Please discuss new ones first.
- **Both versions can meet.** During a deploy, a new page may talk to an old one. Messages in `src/transfer/` must
  tolerate that.
- **Plain words.** Interface text is short, in sentence case, and says what to do next.

## Good places to help

Testing in Firefox, on iPhones and on Android phones is especially useful. Please include the browser, its version, the
file sizes and whether the page said "Direct connection" or "Encrypted relay".
