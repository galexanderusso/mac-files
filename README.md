# Mac Files: a connector between Claude and the everyday folders on your Mac

Lets Claude work with Desktop, Downloads, Documents and iCloud Drive on your Mac: find files by name, type and
date, read them, save files made in the chat, copy, move and rename, and, with your click on the Mac each time,
delete. It can also copy files into Box Drive.

Nothing is sent anywhere by this connector. It reads and writes local files only and makes no network
connections. iCloud Drive and Box Drive do their own syncing, as they would for a file you saved yourself.

This is an unofficial project. It is not made, endorsed or supported by Apple or by Box, whose names are their
trademarks.

## What you need

- A Mac. The connector is offered for macOS only.
- The Claude desktop app.
- Box Drive only if you want to copy files into Box.

## Install

1. Download `mac-files-1.0.1.mcpb` from the Releases page of this project. The release gives the file's
   SHA-256 fingerprint; on a Mac, `shasum -a 256` followed by the file shows it.
2. Double-click the file, or in the Claude desktop app go to Settings > Extensions > Advanced settings >
   Install Extension and choose the file. There is nothing to fill in.
3. The first time it opens a folder, macOS may ask whether "Claude" may use files in your Desktop, Documents
   or Downloads folder, or in iCloud Drive. Answer Allow.
4. Run the self-check and confirm your keep-out list (next two sections).

## First use: the self-check

After installing, and again after each update, the connector is read-only: it can list, find and read, but
refuses to save, copy, move, delete or restore. Ask Claude to "run the Mac Files self-check". It builds a
made-up home folder inside the connector's own data folder, with made-up files, and runs 127 tests there. Your
real folders are not touched. It takes under a minute.

## First use: your keep-out list

The connector also stays read-only until you have confirmed its keep-out list on that Mac.

1. Open `~/MacFilesConnector/settings.json` (it is made the first time the connector starts) and add to
   `keep_out` every private folder of yours that Claude must never reach, given as a path, for example
   `"~/Documents/My private project"`.
2. Quit Claude and open it again, so that the connector reads the settings.
3. Ask Claude to "confirm the Mac Files keep-out list". A window opens on the Mac with the whole list: click
   Confirm if it is complete, or Not now to change it first. Only that click confirms it.

If you change the list later, the connector is read-only again until you confirm it once more.

## What it may reach, and what never

The places are set in `~/MacFilesConnector/settings.json`: Desktop, Downloads, Documents and iCloud Drive with
full access, Box Drive as a destination only (its folders are listed and files copied in; nothing there is read,
moved or deleted). A place can be set to read-only. Claude cannot add a place.

Always refused, whatever the settings say: the Tresorit folder, the Library folder (except iCloud Drive and Box
Drive), hidden files and folders, applications and other packages, key and password files, links that lead out
of the places, the working folders of the connectors, and everything on your keep-out list.

## The safety rules

- Every delete needs your click on the Mac. Claude first shows a preview; after your yes in the chat, a window
  titled "Mac Files" opens, and nothing is deleted unless you click Delete there. It cannot be done from a phone.
- Deleted items go to the connector's holding area for 30 days and can be put back. Items in iCloud Drive go to
  iCloud's own Recently Deleted instead.
- A file is never overwritten unless you ask for it; the previous version then goes to the holding area.
- Every copy is compared with the original before anything else happens.
- Folders, and batches of more than 20 items or more than 500 MB, are previewed first and need your yes.
- Scripts, apps and installers are never written by the connector.
- Passwords of PDFs are typed into a box on the Mac, never in the conversation, and kept nowhere.
- Every action, refusal and answer in the delete window is written to an access log on the Mac, in
  `~/MacFilesConnector/logs/`.

The README inside the bundle, [connector/README.md](connector/README.md), describes each tool and rule in full.

## Limits

- No text recognition: scans, drawings and signed forms can be shown as pictures, page by page.
- Finding is by name, type and date, with Spotlight. It never searches inside files.
- A file that is only in iCloud is downloaded to be read; above 100 MB the connector asks first.
- Files made in the chat are saved up to 3 MB; bigger ones are downloaded from the chat and then moved from
  Downloads.

## What was tested, and what was not

Tested, for version 1.0.1, on a Mac with Apple silicon:

- The self-check, on the unpacked bundle, under a stand-in for the Claude app's built-in Node.js (it refuses to
  start Node.js again, as the app's does): 127 of 127. On a slow day Spotlight did not take in the test files
  within 30 seconds; the self-check then passed 126 of 126 and named its Spotlight test as not run.
- Installed in the Claude app: the self-check passed (126 of 126, Spotlight slow again); then by hand a save
  refused before the keep-out list was confirmed, the confirmation window (Not now, then Confirm), a save, a
  kept-out folder still refused, and a delete with the click in the window.
- `tools/check.mjs`: no network module or network call anywhere in the program, the eight tools the same in the
  manifest and the program, no path into a real home folder anywhere in the bundle.

Tested for a test build of 1.0.0, and not repeated for 1.0.1:

- Deleting into iCloud's Recently Deleted and putting back, on made-up files in one scratch folder of a real
  iCloud Drive.

Not tested:

- No system-call trace was made: that no network connection is attempted rests on the program itself, which
  contains no network code.
- No automated test opens the real windows of macOS: the self-check answers through stand-ins. The windows have
  been seen working in real use, on one Mac.
- A Mac whose Desktop and Documents folders are kept in iCloud Drive.
- A real Box Drive: the self-check copies into a made-up Box Drive folder only.
- What iCloud Drive, Box Drive and Spotlight do themselves.
- Macs with Intel processors, and versions of macOS other than the one on the test Mac.

## What is in this repository

- `connector/`: the program, laid out exactly as the bundle. `connector/node_modules` holds the bundled
  libraries. Do not run `npm install` there. The tests are part of the program: the self-check, in
  `connector/server/selfcheck.js`, with its made-up sample documents in `connector/server/selfcheck/samples/`.
- `tools/`: `check.mjs`, which runs the checks; `selfcheck-run.mjs`, which runs the self-check in a scratch folder
  with a made-up home folder, never on your own; `no-self-exec.mjs`, the stand-in for the app's built-in Node.js
  that it uses; `make-icon.mjs`, which draws the icon.

## Checking and building it yourself

From the top folder, with Node 20 or newer:

    node tools/check.mjs quick     a few seconds: the structure checks
    node tools/check.mjs full      the same, and the self-check in a scratch folder under work/

The bundle is a plain zip of `connector/`:

    cd connector
    zip -q -r -X ../mac-files-1.0.1.mcpb .

Unpacked, the result holds the same files with the same contents as the released file. (The two zip files
themselves differ, because a zip records the time each file was packed.)

## Support

Extensively tested. Provided as it is, without warranty. For questions or problems, open an issue in this
project; they are answered as time allows.

## Licence

MIT: see the file `LICENSE`. The text readers come from [Tresorit Files](https://github.com/galexanderusso/tresorit-files),
a connector by the same author. The libraries bundled with the connector keep their own licences: see
`THIRD-PARTY-NOTICES.md`.
