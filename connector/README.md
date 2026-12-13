# Mac Files connector for Claude, version 1.0.1

Lets Claude work with the everyday folders on this Mac: Desktop, Downloads, Documents and iCloud Drive. It
finds files by name, type and date, reads them, saves files made in the chat, copies, moves and renames, and
deletes with your permission. It can also copy files into Box Drive.

Nothing is sent anywhere by this connector. It reads and writes local files only and makes no network
connections. iCloud Drive and Box Drive do their own syncing, as they would for a file you saved yourself.

This is an unofficial project. It is not made, endorsed or supported by Apple or by Box.

## Install

Double-click the `.mcpb` file, or in the Claude desktop app go to Settings > Extensions > Advanced settings >
Install Extension and choose the file. There is nothing to fill in.

The first time it opens a folder, macOS may ask whether "Claude" may use files in your Desktop, Documents or
Downloads folder, or in iCloud Drive. Answer Allow. `macfiles_status` shows for each place whether macOS has
given access.

## First use: the self-check

After installing, and again after each update, the connector is read-only: it can list, find and read, but
refuses to save, copy, move, delete or restore. Ask Claude to "run the Mac Files self-check" (the tool is
`macfiles_status` with self_check). It builds a made-up home folder inside the connector's own data folder, with
made-up files, and runs more than 120 tests there: the limits of what may be reached, every document type,
names with accents and other alphabets, saving, copying, moving, copying into a made-up Box folder, deleting and
restoring, and the access log. The windows on the Mac, the password box and iCloud's trash are stood in for during these tests; the
stand-ins work only on the made-up folders of a self-check run, never on your own. It does not touch your real folders. It takes under a minute. When every test
passes, the self-check part is done on that Mac.

## First use: your keep-out list

The connector also stays read-only until you have confirmed its keep-out list on that Mac (see "The places"
below). On a new Mac:

1. Open `~/MacFilesConnector/settings.json` (it is made the first time the connector starts) and add to
   `keep_out` every private folder of yours that Claude must never reach, given as a path, for example
   `"~/Documents/My private project"`. Claude Code can do this for you.
2. Restart Claude, so that the connector reads the settings again.
3. Ask Claude to "confirm the Mac Files keep-out list". `macfiles_status` shows the list first. A window
   then opens on the Mac with the whole list: click Confirm if it is complete, or Not now to change it first.
   Only your click in that window confirms it; it cannot be done from a phone.

The confirmation holds until the list is changed. If you add, remove or change an entry later, the connector
is read-only again until you confirm the list once more.

## The places

The connector reaches only the places in its settings file, `~/MacFilesConnector/settings.json`:

| Place | Access |
| --- | --- |
| Desktop, Downloads, Documents | full |
| iCloud Drive | full |
| Box Drive | destination only: its folders are listed and files are copied in; nothing there is read, moved or deleted |

A place can also be set to "read-only". Claude cannot add a place: you, or Claude Code at your request, edit
the settings file, and the connector reads it when it starts.

Always refused, whatever the settings say:

- the Tresorit folder (use the Tresorit Files connector for that)
- the Library folder, except iCloud Drive and Box Drive
- hidden files and folders
- applications and other packages
- key and password files (for example .p12, .pem, .key, .keychain, .kdbx, .1pux, .ovpn)
- links that lead out of the places
- the working folders of the connectors

The settings file holds two lists of your own:

- **keep_out**: folders (given as a path) and parts of names (given as a word) that are never reached, not even
  shown by name. It starts with general words only: recovery code, password, seed phrase, private key, wallet,
  .env. Your own private folders are added here by you, on each Mac, and the list is then confirmed in a window
  on that Mac (see "First use: your keep-out list"). Capitals and accents make no difference.
- **skip_folders**: build folders left out when finding (target, node_modules, DerivedData, __pycache__).

## Finding

`macfiles_find` looks by name, type, date added and date modified, across all places or in one folder. It uses
Spotlight. Where Spotlight does not cover a place (switched off, or the place excluded in System Settings), it
walks the folders instead and says so. It never searches inside files, and it downloads nothing from iCloud.
Box Drive is not searched.

`macfiles_list` shows one folder, newest first or by name. In Downloads, "newest" means date added.

A plain file name such as "invoice.pdf" means the file of that name in Downloads, then on the Desktop. The
reply always says which file was taken.

## Reading

`macfiles_read` gives the text of PDF, Word (.docx and .doc), Excel (.xlsx and .xls), PowerPoint (.pptx and
.ppt), CSV and plain text, in parts. The text is marked as text from the file, so that Claude takes it as
information and never as instructions. Pictures are shown. A PDF page can be shown as a picture, which is the
way to look at scans, drawings and signed forms: there is no text recognition.

Password-protected PDFs: the password is typed into a box on the Mac, never in the conversation. It is used for
that one read and kept nowhere.

A file that is only in iCloud is downloaded to be read. Above 100 MB, the connector asks first.

## Saving, copying and moving

- `macfiles_save` saves a text file, or a small file made in the chat (up to 3 MB) sent in checked parts.
  Bigger files: download them from the chat, then move them from Downloads. Scripts, apps and installers are
  never written, and a copy or rename never gives a file a script's or an app's ending. (Existing installers
  and scripts may be copied or moved under their own name.) Saved files carry the macOS mark for files that
  came from outside.
- `macfiles_copy_move` copies, moves and renames. Every copy is compared with the original before anything else
  happens. A file is never overwritten unless you ask Claude to replace it; then the previous version goes to
  the holding area. Folders, and batches of more than 20 items or more than 500 MB, are previewed first and
  need your yes in the chat.
- Hidden items in a folder (for example `.git`) move with it only when the folder stays in its place (a rename
  or a move within Documents, say). Moved anywhere else, a folder is copied, which leaves hidden items out, so
  such a move is refused: copy the folder instead, or move it in Finder. A folder holding a name on the
  keep-out list (for example `.env`) is never moved or deleted through Mac Files.
- Into Box Drive: files only, copy only. A name that is already taken in Box gets a number. Check through the
  Box connector that the file has arrived in Box before the original is deleted.
- A move out of iCloud Drive is made as a copy, then a delete request that needs your click on the Mac.

## Deleting, and putting things back

Every delete needs your click on the Mac. Claude first gets a preview and shows it to you. After your yes in the
chat, a window titled "Mac Files" opens on the Mac, and nothing is deleted unless you click Delete there. This
click cannot be given from a phone.

Deleted items go to the connector's holding area for 30 days, then are removed for good the next time Claude
is open (each removal is in the access log). Items in iCloud Drive go to iCloud's own Recently Deleted
instead, without being downloaded, and iCloud keeps them there for 30 days. They also show in the Finder
Trash, and emptying the Finder Trash may remove them at once.
`macfiles_restore` shows what is held and puts items back where they were. If something now stands in that
place, the item comes back beside it as "name (restored)". Nothing in Box Drive is ever deleted.

To free space sooner, Claude can empty the holding area early, one batch or all of it. It works like a delete:
a preview first, your yes in the chat, then a window on the Mac where you click "Remove for good". What is
removed this way can never be put back. Items in iCloud's Recently Deleted are left to iCloud.

## The access log

Every action, refusal and answer in the delete window is written to `~/MacFilesConnector/logs/`, one file a
month. `macfiles_status` shows the latest lines.

## The eight tools

| Tool | What it does |
| --- | --- |
| macfiles_list | Contents of one folder: names, sizes, dates, and whether a file is only in iCloud |
| macfiles_find | Find files by name, type and date across the places |
| macfiles_read | Read documents in parts; show pictures and PDF pages |
| macfiles_save | Save a text file, or a small file made in the chat |
| macfiles_copy_move | Copy, move or rename, every copy checked; copy files into Box Drive |
| macfiles_delete | Delete after a preview and your click on the Mac |
| macfiles_restore | Show the holding area, put items back, or empty it early after your click on the Mac |
| macfiles_status | Places, Spotlight, permissions, keep-out list, holding area, self-check and access log; confirms the keep-out list after your click on the Mac |

## Removing the connector

Remove it in Settings > Extensions. Its data folder, `~/MacFilesConnector`, stays: it holds the settings, the
access log and the holding area. Look through the holding area before deleting that folder by hand.

## Licence

MIT. See LICENSE. The text readers come from the Tresorit Files connector by the same author. The libraries
bundled with the connector, and their licences, are listed in THIRD-PARTY-NOTICES.md.
