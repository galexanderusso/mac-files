# Changes

What changed in each published version, newest first. Every version is on the Releases page of this project,
with its installer and that installer's SHA-256 fingerprint. The full description of each version is in
[connector/README.md](connector/README.md), the README inside the bundle.

After every update the self-check has to pass once more on each Mac before the connector changes anything.

## 1.0.1 (13 December 2026)

The first published version. Version 1.0.0 was used on one Mac and not published; 1.0.1 differs from it in
these points:

- The built-in keep-out list holds general words only (recovery code, password, seed phrase, private key,
  wallet, .env). Your own private folders go into the settings on each Mac.
- The connector stays read-only until the keep-out list has been confirmed with a click in its window on that
  Mac, and again after the list is changed.
- A folder holding a subfolder that cannot be opened is not moved or deleted: the reply points to Finder.
- A settings file made by an earlier version does not receive keep-out entries that a newer version adds to its
  defaults. The status and the confirmation window now name such missing entries; nothing is added by itself.
- The self-check: 127 tests.
