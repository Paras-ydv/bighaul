# Security

Please report security problems privately, not in a public issue. On GitHub, open the
[Security tab](https://github.com/Paras-ydv/bighaul/security/advisories/new) and describe the problem and how to
reproduce it.

Useful reports include ways to read files, names or passwords without the link and password, to get past the wrong
password limit, to run code in someone else's page, or to use the relay for something other than Haul.

Anyone with both the link and the password can download the files. That is how Haul is meant to work.

## Known limits

- **Nearby devices** trusts the server to pass on public keys honestly. A server that swapped them could read the link
  being sent. Links shared by any other route don't depend on the server.
- **Nearby devices** shows everyone on the same internet connection who has that page open, which can include strangers
  in an office or café.
- **Unfinished transfers** are remembered for a week in the browser's own database, including the link's secret and
  password. Anyone who can use that browser profile can continue them.
- **The total** comes from browsers, so it can be inflated. The room limits how much each connection can add.
