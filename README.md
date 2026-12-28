<img src="connector/icon.png" width="96" alt="Mac Files icon">

# Mac Files: a connector between Claude and the everyday folders on your Mac

Lets Claude work with Desktop, Downloads, Documents, iCloud Drive and Box Drive on your Mac: find files by name, type
and date, read them, save files made in the chat, copy, move and rename, and, with your click on the Mac each time,
delete.

Nothing is sent anywhere by this connector. It reads and writes local files only and makes no network
connections. iCloud Drive and Box Drive do their own syncing, as they would for a file you saved yourself.

This is an unofficial project. It is not made, endorsed or supported by Apple or by Box, whose names are their
trademarks.

## What you need

- A Mac. The connector is offered for macOS only.
- The Claude desktop app.
- Box Drive, installed and signed in, only if you want to work with files in Box.

## Install

1. Download `mac-files-1.1.0.mcpb` from the Releases page of this project. The release gives the file's
   SHA-256 fingerprint; on a Mac, `shasum -a 256` followed by the file shows it.
2. Double-click the file, or in the Claude desktop app go to Settings > Extensions > Advanced settings >
   Install Extension and choose the file. There is nothing to fill in.
3. The first time it opens a folder, macOS may ask whether "Claude" may use files in your Desktop, Documents
   or Downloads folder, or in iCloud Drive. Answer Allow.
4. Run the self-check and confirm what the connector may reach (next two sections).

## First use: the self-check

After installing, and again after each update, the connector is read-only: it can list, find and read, but
refuses to save, copy, move, delete or restore. Ask Claude to "run the Mac Files self-check". It builds a
made-up home folder inside the connector's own data folder, with made-up files, and runs 165 tests there. Your
real folders are not touched. It takes under a minute.

## First use: confirm what it may reach

The connector also stays read-only until you have confirmed, on that Mac, what it may reach: the places, the access to
each of them, the pick-up from Tresorit Files (below) and your keep-out list. One click confirms it all.

1. Open `~/MacFilesConnector/settings.json` (it is made the first time the connector starts). Look at the places, and
   add to `keep_out` every private folder of yours that Claude must never reach, given as a path, for example
   `"~/Documents/My private project"`.
2. Quit Claude and open it again, so that the connector reads the settings.
3. Ask Claude to "confirm what Mac Files may reach". A window opens on the Mac with the places, their access and the
   whole keep-out list: click Confirm if all is right, or Not now to change it first. Only that click confirms it.

If you change any of this later, the connector is read-only again until you confirm it once more.

**After an update from 1.0.1**, run the self-check and confirm once again, because 1.0.1 confirmed the keep-out list
only. Your settings file keeps Box Drive as it was, a destination that files are only copied into. To make it a full
place, change its access to "full" in the settings file, quit Claude and open it again, and confirm.

## What it may reach, and what never

The places are set in `~/MacFilesConnector/settings.json`: Desktop, Downloads, Documents, iCloud Drive and, when it is
found on the Mac, Box Drive, all with full access. A place can be set to read-only, and Box Drive also to
"destination" (its folders are listed and files copied in; nothing there is read, moved or deleted). Claude cannot add
a place.

Always refused, whatever the settings say: the Tresorit folder, the Library folder (except iCloud Drive and Box
Drive; the folders of other cloud services there stay out), hidden files and folders, applications and other
packages, key and password files, links that lead out of the places, the working folders of the connectors, and
everything on your keep-out list.

One exception, off by default: with `"tresorit_transfer": true` in the settings, Claude can list the files that the
[Tresorit Files](https://github.com/galexanderusso/tresorit-files) connector has exported to its transfer folder, and
copy them to Box or any other place. Nothing in that folder is changed or deleted.

## Box Drive

Box folders are often shared with other people, so they have rules of their own:

- Anything that enters Box from outside it, even one file, and any replacement of a file there, is previewed first
  and needs your yes in the chat. The preview names the folder and says that others who share it will see the change.
  Renaming a file, moving it within Box and making empty folders go straight.
- After every change the reply says whether Box Drive shows the item as uploaded, or that it is waiting to upload.
- Deleting needs your click on the Mac, as everywhere. The item is kept in the holding area for 30 days.
- Box Notes and web links are listed but not read, copied out or deleted: they open on Box's website only.

## The safety rules

- Every delete needs your click on the Mac. Claude first shows a preview; after your yes in the chat, a window
  titled "Mac Files" opens, and nothing is deleted unless you click Delete there. It cannot be done from a phone.
- Deleted items go to the connector's holding area for 30 days and can be put back. Items in iCloud Drive go to
  iCloud's own Recently Deleted instead.
- A file is never overwritten unless you ask for it; the previous version then goes to the holding area.
- Every copy is compared with the original before anything else happens.
- Folders, and batches of more than 20 items or more than 500 MB, are previewed first and need your yes in the chat.
- Scripts, apps and installers are never written by the connector.
- Passwords of PDFs are typed into a box on the Mac, never in the conversation, and kept nowhere.
- Every action, refusal and answer in the delete window is written to an access log on the Mac, in
  `~/MacFilesConnector/logs/`.

The README inside the bundle, [connector/README.md](connector/README.md), describes each tool and rule in full.

## Limits

- No text recognition: scans, drawings and signed forms can be shown as pictures, page by page.
- Finding is by name, type and date, with Spotlight. It never searches inside files.
- A file that is only in iCloud, or online only in Box, is downloaded to be read; above 100 MB the connector asks
  first.
- In a very large Box Drive a search may stop at its time limit. The reply says so; search in one folder then.
- Files made in the chat are saved up to 3 MB; bigger ones are downloaded from the chat and then moved from
  Downloads.

## What was tested, and what was not

Tested, for version 1.1.0, on Macs with Apple silicon:

- The self-check, on the unpacked bundle, under a stand-in for the Claude app's built-in Node.js (it refuses to
  start Node.js again, as the app's does): 165 of 165.
- Installed in the Claude app on two Macs: the self-check passed (165 of 165), and what it may reach was confirmed
  with the click in the window. On one of the two, the Desktop and Documents folders are kept in iCloud Drive.
- By hand in a test folder of a real Box Drive, with the release candidate of 1.1.0, which has the same code: a save,
  a copy in, a replacement (Box kept the old version), a folder renamed, a move out of Box with the delete, a
  restore, and the pick-up from Tresorit Files.
- `tools/check.mjs`: no network module or network call anywhere in the program, the eight tools the same in the
  manifest and the program, no path into a real home folder anywhere in the bundle.

Tested for a test build of 1.0.0, and not repeated since:

- Deleting into iCloud's Recently Deleted and putting back, on made-up files in one scratch folder of a real
  iCloud Drive.

Not tested:

- No system-call trace was made: that no network connection is attempted rests on the program itself, which
  contains no network code.
- No automated test opens the real windows of macOS: the self-check answers through stand-ins. The windows have
  been seen working in real use.
- A real Box Drive holding files that are online only, and a Box folder that you may only view.
- Whether an item deleted through Box Drive also lands in Box's own trash.
- What iCloud Drive, Box Drive and Spotlight do themselves.
- Macs with Intel processors, and versions of macOS other than those on the two Macs.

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
    zip -q -r -X ../mac-files-1.1.0.mcpb .

Unpacked, the result holds the same files with the same contents as the released file. (The two zip files
themselves differ, because a zip records the time each file was packed.)

## Support

Extensively tested. Provided as it is, without warranty. For questions or problems, open an issue in this
project; they are answered as time allows.

## Licence

MIT: see the file `LICENSE`. The text readers come from [Tresorit Files](https://github.com/galexanderusso/tresorit-files),
a connector by the same author. The libraries bundled with the connector keep their own licences: see
`THIRD-PARTY-NOTICES.md`.
