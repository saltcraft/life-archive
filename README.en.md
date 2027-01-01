[简体中文](README.md) · [English](README.en.md) · **[Live Demo (Chinese-language UI)](https://saltcraft.github.io/life-archive/)** · [![CI](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml/badge.svg)](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml) · [![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE) · `v1.6.0`

# Life Archive

**A quiet, local-only personal archive on your own machine: collect diary entries and photographs without rewriting your original words, with zero cloud sync and no real-time AI judgment—and return to any full entry from a single line you saved.**

> **Language note:** The application UI and the live fictional demo are currently in **Simplified Chinese only** (`Chinese-language UI demo`). Multi-language UI (i18n) is deferred for now.

![The silent stage in the Chinese-language fictional demo](docs/assets/stage-desktop.png)

## Core principles

- **Immutable wording, traceable excerpts:** Collected diary entries keep their original wording, paragraph breaks and order. Any quote you highlight lands on the cover and links directly back to its paragraph and full text.
- **Separated provenance:** Diary originals, personal photographs, historical AI responses and later notes keep independent identities. Photos can stand on their own; historical responses have a separate reading view.
- **Strictly local and offline:** The local server runs on loopback with zero external requests, zero accounts, zero telemetry and zero streak nudges. Reading requires no AI service.

## Non-goals

To stay calm and maintainable over years, Life Archive deliberately does **not** aim to build:
- Mandatory cloud sync, user accounts, or social feeds;
- Daily-writing streaks, habit reminders, or push-style "on this day" popups;
- Rich-text formatting editors or a high-frequency note-taking inbox on the cover;
- Live AI chat, automatic summarization, or judgmental feedback right after writing;
- Separate "general" vs. "author" forks—everything stays on one transparent codebase.

## Reading and organizing

- **Quiet stage and magnetic page turns**: Weighted discovery brings selected passages and photographs to the cover, with a date beneath each passage. Move forward to discover a new clue and back to retrace your route, or look up entries by month and original wording.
- **Find a passage and return to the list.** In 查阅, browse confirmed passages by entry date or by the date you saved them. Open a passage at its original paragraph, then return to the same filters, sort order and place in the list.
- **Uncluttered reading:** Stay still for 7 seconds or press `F` to fade chrome into the margins; resume your paragraph when stepping briefly between an entry and its historical response. Long runs of em dashes in the original text sit on a line of their own.
- **Paper color.** Choose warm paper (the default), dark paper, or the system setting. Photos keep their original colors.
- **Explore nearby dates.** Open 看看那几天 at the end of a dated entry. The centered card lets you switch between 7 and 30 days on either side. Items dated only to the same month appear in a collapsed section. Open an independent photo from the card or explore nearby material from the photo itself. Returning restores your place.
- **Save a passage while reading.** Select text within one paragraph and click 留下这句话. Press `Esc` to dismiss the selection. The readable export shows the date you saved the passage in Beijing time (UTC+8) when a reliable timestamp exists.
- **Organize in three steps.** Open 整理, choose a section and then a task. Under 提醒, two tabs with a thin underline separate entries awaiting quotes from those without linked responses. Expand 暂不处理 at the bottom to restore a reminder. 收日记 has tabs for a single entry and batch import. Under 按篇整理, step between entries and expand 历史回应 to add a response.
- **Review before saving.** Preview the layout of a handwritten entry and correct highlighted fields inline. Entry, response and batch drafts survive navigation within the same session. Reloading or closing the page can discard them.
- **Photos & archive bin:** Browse albums and loose photographs, batch-move items to the bin, restore them, or confirm permanent removal separately (original files on your disk are never touched).

![The reader showing a fictional Chinese-language diary entry](docs/assets/reader-desktop.png)

## Quick start

### A · Try the fictional demo (no install, Chinese-language UI)

Open the [GitHub Pages demo (Chinese-language UI)](https://saltcraft.github.io/life-archive/) or download the standalone [`life-archive-demo-v1.6.0.html`](https://github.com/saltcraft/life-archive/releases/download/v1.6.0/life-archive-demo-v1.6.0.html) from [Releases](https://github.com/saltcraft/life-archive/releases/tag/v1.6.0) and double-click it offline.

The demo starts with the fictional *Paperfold Riverbank* archive and saves changes to your browser's local storage (clearing site storage resets it). If private mode blocks storage or browser quota is full, read-only browsing still works and any write explicitly warns that changes only last for the current tab and will be lost on reload—never store real diaries in the browser demo.

### B · Run the full local archive (recommended prebuilt zip, no Node.js required)

1. Install **Python 3.11+** on Windows, macOS, or Linux;
2. Download and unzip [`life-archive-v1.6.0-prebuilt.zip`](https://github.com/saltcraft/life-archive/releases/download/v1.6.0/life-archive-v1.6.0-prebuilt.zip) from [Releases](https://github.com/saltcraft/life-archive/releases/tag/v1.6.0) (includes prebuilt `studio/frontend/dist/`, so **Node.js is not required**);
3. Install the two backend packages and launch:

```sh
python -m pip install -r studio/backend/requirements.txt
```

Run `./scripts/start.cmd` from PowerShell on Windows, or `./scripts/start.sh` on macOS/Linux (use `python3` if `python` is unavailable). The archive starts empty, ready for your first diary entry or photos. Use `start-demo.cmd` or `start-demo.sh` for the isolated local fictional archive.

#### Optional · Windows 11 desktop reading window

Install the optional desktop packages into the same Python environment, then launch from PowerShell:

```powershell
python -m pip install -r studio/backend/requirements-desktop.txt
./scripts/start-desktop.cmd
```

When you close WebView2 with unsaved work, a warm-paper dialog asks whether to continue editing or discard changes. If the page does not acknowledge the request within 500 ms, Windows shows a native prompt. Its title bar has six color states, one for each combination of view (cover, entry, or response) and paper color (warm or dark), and `F11` toggles fullscreen. Run `./scripts/install-start-menu.cmd` to create a Start menu shortcut for the current user. When the optional desktop packages are unavailable, the launcher uses a standalone Chrome or Edge app window, or the default browser if neither is available.

### C · Build from source (for developers)

With Python 3.11+ and Node.js 20.19+ (20.x) or 22.12+ installed:

```sh
python -m pip install -r studio/backend/requirements.txt
npm --prefix studio/frontend ci
npm --prefix studio/frontend run build
```

## Upgrading and choosing a data directory

**Close all instances and back up the entire data directory before upgrading.** Upgrading from v1.5.1 to v1.6.0 keeps schema v4 and the same dependencies. No migration is required. With no overrides or saved binding, the first launch creates an empty archive under `data/personal/` in the installation folder. The fictional demo uses `data/demo/fixture/`. For a personal archive with a saved external binding, add `--require-external` when launching the server or desktop app, or when creating its shortcut. If the binding is missing, startup stops before falling back to the built-in directory. Check the location before launching from a fresh extraction.

**An empty external directory no longer creates an archive on launch.** From the project root, run `python -B -m studio.backend.server show-config`. Replace `show-config` with one command below. Use the absolute path to the root **containing** `personal/`, such as `D:\LifeArchiveData` or `"$HOME/LifeArchiveData"`. Keep it separate from the installation and configuration file. Avoid `..`, symlinks and junctions.

| Command | Effect |
| --- | --- |
| `show-config` | Inspect the saved binding, effective root and status. |
| `set-data-dir ROOT` | Save a root without creating a database. A new root still needs initialization or attachment. |
| `init-archive [ROOT]` | Create a new personal archive in an empty or absent `personal/` and assign an identity. |
| `attach-archive [ROOT]` | Verify and bind an existing personal v4 archive. Use this for an existing external v1.3.1 archive. |
| `relocate-archive ROOT` | After moving the entire root yourself, verify its identity and update the saved location. |
| `clear-data-dir` | Remove the saved configuration, leaving archive files intact. |

Omit `[ROOT]` to use the configured root. Windows stores the binding in `%LOCALAPPDATA%/LifeArchive/config.json`. Linux and macOS use `$XDG_CONFIG_HOME/life-archive/config.json` or `~/.config/life-archive/config.json`. Set `LIFE_ARCHIVE_CONFIG_PATH` to override the configuration file. A nonblank `LIFE_ARCHIVE_DATA_DIR` overrides the saved location for launch. While it is set, initialization and attachment affect that root without changing the saved binding. Unset it before managing your persistent archive.

A missing drive, invalid database or mismatched bound `personal/archive_identity.json` stops startup. Reconnect the drive or restore the original identity file. No command moves or merges files. A Windows named mutex or nonblocking file lock on Linux/macOS prevents simultaneous use of the same workspace. Close the running instance before switching.

For v1.2.0 (schema v3), the default archive still gets a verified SQLite copy in `migration_backups/` before migration to v4. Backup failure stops migration, and migration failure rolls back. Keep your own copies of photos and files. External attachment accepts v4 only and never upgrades an older archive.

## Batch import and historical AI responses

Open 整理 → 收日记 → 批量导入. Select UTF-8 Markdown, TXT, CSV, folders, Notion export ZIPs or readable packages. Review skipped files, duplicates and associations before confirming. The local service allows 2,000 files per batch, 256 MiB uploaded and 512 MiB expanded. Split large edits when the confirmation exceeds 256 KiB. Portable imports allow up to 500 files per batch.

Previews stay in memory for 15 minutes. If a preview expires, choose 重新校验原批次. Only uniquely matched, unchanged items carry edits forward. Check newly deselected duplicates. The server checks duplicates and links again under the write lock. An HTTP 409 pauses the import for review before you confirm again.

Dates support day, month, year or unknown precision. A blank title stays distinct from the literal title 无题. Responses can stand alone and retain headings, quotes and tables. Explicit material IDs take priority. Conflicting IDs cause a skip. Linking to an existing entry requires a unique body match, checked again on confirmation. Missing capture dates stay unknown.

### Optional HEIC / HEIF support

The local service starts with Waitress and Pillow alone. To import HEIC/HEIF, add the codec to the same Python environment as the launcher and restart.

```sh
python -m pip install -r studio/backend/requirements-heic.txt
```

The original stays intact alongside a JPEG for display. If the codec is missing or fails to load, batch import warns and skips affected photos. Portable HTML and Pages cannot decode HEIC. If a readable package declares a paired HEIC original, import also skips the display JPEG when the original cannot be preserved. Use the local codec or convert and attach a photo manually.

## Backup, export and recovery

Open 阅读设置 → 备份与导出. Keep both types of ZIP confidential. They may contain plaintext and original photographs.

- **Readable package** includes Markdown entries and historical responses, confirmed quotes, a photo index and media. It excludes trash. Reimport covers original diary text, eligible embedded photos and historical responses. Quote anchors, standalone album structure and protection of historical originals do not round-trip.
- **Full SQLite backup** is available from the local service. It preserves the database, trash, associated originals and display copies, a UTF-8 `snapshot.json` and a SHA-256 manifest. Use it to recover archive structure. Keep separate copies of external documents, preferences and desktop settings.
- Portable HTML exports only the readable package. Browser storage depends on the browser, origin and page path. Renaming the HTML, clearing site data or restricting storage may hide previous changes.

Close the running app first. The commands below export, rehearse and restore. Omit the `.zip` suffix to export a directory bundle. Use `--scope fixture` for the demo. With a custom root, replace every example path with a separate location inside that root. Restore into a new or empty directory outside active workspaces.

```sh
python -B -m studio.backend.backup_restore export_backup data/backup.zip --scope personal
python -B -m studio.backend.backup_restore verify_restore data/backup.zip --root data/rehearsal --scope personal
python -B -m studio.backend.backup_restore restore data/backup.zip --root data/restored --scope personal
```

**`verify_restore` writes a fictional record into the rehearsal copy. Never use that copy as your live archive.** For recovery, run `restore` again from the original backup into a fresh directory and inspect it before replacement. The command leaves the active archive selection unchanged.

## Development and tests

Run from a clean test checkout. Unset `LIFE_ARCHIVE_DATA_DIR` and point `LIFE_ARCHIVE_CONFIG_PATH` to an unused absolute file in a disposable directory outside the checkout. Run the backend suite in separate base and HEIC environments. Browser checks require Playwright and Chromium. Override tools and output with `LA_PYTHON`, `LA_PLAYWRIGHT`, `LA_TEST_BROWSER` and `LA_PORTABLE_FILE`. Install desktop dependencies and set `LA_DESKTOP_GUI_TEST=1` on an interactive Windows desktop for native selection and close-dialog checks. Leave it unset for headless runs.

```sh
python -B -X utf8 -m unittest discover -s studio/tests -p "test_*.py" -v
npm --prefix studio/frontend run build
npm --prefix studio/frontend run build:portable-demo
node studio/tests/test_encounter.mjs
node studio/tests/test_nearby.mjs
node studio/tests/test_quote_catalog.mjs
node studio/tests/portable_checks.mjs
node studio/frontend/checks/v11-fixture.cjs
node studio/frontend/checks/stage-motion.cjs
node studio/frontend/checks/v13-entry.cjs
node studio/frontend/checks/v13-export.cjs
node studio/frontend/checks/v13-batch-import.cjs
node studio/frontend/checks/v14-quotes.cjs
node studio/frontend/checks/v14-intake.cjs
node studio/frontend/checks/v15-theme.cjs
node studio/frontend/checks/v15-nearby.cjs
node studio/frontend/checks/v15-nearby-photos.cjs
node studio/frontend/checks/v16-quotes-lookup.cjs
node studio/frontend/checks/v16-lookup-return.cjs
```

## Local security

The server binds exclusively to a random port on `127.0.0.1`, guarded by a random session path, same-origin checks, a write token and a strict CSP. The portable demo CSP blocks all network connections. Network access is only needed to install dependencies or load the hosted demo page once.

## Technology, changelog and license

Python, SQLite, Waitress, Pillow, React, TypeScript, Vite and Framer Motion. See [design principles](docs/DESIGN_PRINCIPLES.md) and [CHANGELOG.md](CHANGELOG.md). Licensed under the [MIT License](LICENSE).
