[简体中文](README.md) · [English](README.en.md) · **[Live Demo (Chinese-language UI)](https://saltcraft.github.io/life-archive/)** · [![CI](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml/badge.svg)](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml) · [![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE) · `v1.3.1`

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
- **Uncluttered reading:** Stay still for 7 seconds or press `F` to fade chrome into the margins; resume your paragraph when stepping briefly between an entry and its historical response. Long runs of em dashes in the original text sit on a line of their own.
- **Inline quote selection & fast entry stepping:** Highlight a sentence directly in the original text with instant marks and safe removal, and step across adjacent entries with previous/next entry controls.
- **Photos & archive bin:** Browse albums and loose photographs, batch-move items to the bin, restore them, or confirm permanent removal separately (original files on your disk are never touched).

![The reader showing a fictional Chinese-language diary entry](docs/assets/reader-desktop.png)

## Quick start

### A · Try the fictional demo (no install, Chinese-language UI)

Open the [GitHub Pages demo (Chinese-language UI)](https://saltcraft.github.io/life-archive/) or download the standalone `life-archive-demo-v1.3.1.html` from [Releases](https://github.com/saltcraft/life-archive/releases) and double-click it offline.

The demo starts with the fictional *Paperfold Riverbank* archive and saves changes to your browser's local storage (clearing site storage resets it). If private mode blocks storage or browser quota is full, read-only browsing still works and any write explicitly warns that changes only last for the current tab and will be lost on reload—never store real diaries in the browser demo.

### B · Run the full local archive (recommended prebuilt zip, no Node.js required)

1. Install **Python 3.11+** on Windows, macOS, or Linux;
2. Download and unzip `life-archive-v1.3.1-prebuilt.zip` from [Releases](https://github.com/saltcraft/life-archive/releases) (includes prebuilt `studio/frontend/dist/`, so **Node.js is not required**);
3. Install the two backend packages and launch:

```sh
python -m pip install -r studio/backend/requirements.txt
```

Run `./scripts/start.cmd` from PowerShell on Windows, or `./scripts/start.sh` on macOS/Linux (use `python3` if `python` is unavailable). The archive starts empty, ready for your first diary entry or photos. Use `start-demo.cmd` or `start-demo.sh` for the isolated local fictional archive.

#### Optional · Windows 11 warm-paper reading window

Install the optional desktop packages into the same Python environment, then launch from PowerShell:

```powershell
python -m pip install -r studio/backend/requirements-desktop.txt
./scripts/start-desktop.cmd
```

The native window uses WebView2. Its title bar follows the cover, entry, and response colors, and `F11` toggles fullscreen. Run `./scripts/install-start-menu.cmd` to create a Start menu shortcut for the current user. When the optional desktop packages are unavailable, the launcher uses a standalone Chrome or Edge app window, or the default browser if neither is available.

### C · Build from source (for developers)

With Python 3.11+ and Node.js 20.19+ (20.x) or 22.12+ installed:

```sh
python -m pip install -r studio/backend/requirements.txt
npm --prefix studio/frontend ci
npm --prefix studio/frontend run build
```

## Upgrading and choosing a data directory

**Close all instances and back up the entire data directory before upgrading from v1.2.0.** On first open, Life Archive saves and verifies a consistent SQLite copy in the workspace’s `migration_backups/` before migrating schema v3 to v4. Existing dates default to day precision. A failed backup stops the upgrade. A failed migration rolls back. The automatic copy covers only the database. Keep photos and other files in your manual backup. Avoid writing to an upgraded archive with an older version.

The default root is `data/` under the installation folder. The personal archive lives in `personal/` and the fictional demo in `demo/fixture/` under that root. Before launching from a new installation folder, check which root you intend to use.

- In PowerShell, set `$env:LIFE_ARCHIVE_DATA_DIR = 'D:\LifeArchiveData'` and run `.\scripts\start.cmd` in the same session.
- On macOS or Linux, run `LIFE_ARCHIVE_DATA_DIR="$HOME/LifeArchiveData" ./scripts/start.sh`.

Use an absolute path. Avoid `..`, symlinks, junctions and overlap with the default personal archive. Check older custom configurations before upgrading. An unset or blank variable selects the default root. Switching roots **does not move, copy or merge data**. An empty root opens an empty archive. Unset the variable and restart to return to the default layout. Keep a single writer per archive.

## Batch import and historical AI responses

Open 整理 → 批量导入. Select UTF-8 Markdown, TXT, CSV, folders, Notion export ZIPs or readable packages. Review skipped files, duplicates and associations before confirming. The local service allows 2,000 files per batch, 256 MiB uploaded and 512 MiB expanded. Split large edits when the confirmation exceeds 256 KiB. Portable imports allow up to 500 files per batch.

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

The commands below export, rehearse and restore. Omit the `.zip` suffix to export a directory bundle. Use `--scope fixture` for the demo. With a custom root, replace every example path with a separate location inside that root. Restore into a new or empty directory outside active workspaces.

```sh
python -B -m studio.backend.backup_restore export_backup data/backup.zip --scope personal
python -B -m studio.backend.backup_restore verify_restore data/backup.zip --root data/rehearsal --scope personal
python -B -m studio.backend.backup_restore restore data/backup.zip --root data/restored --scope personal
```

**`verify_restore` writes a fictional record into the rehearsal copy. Never use that copy as your live archive.** For recovery, run `restore` again from the original backup into a fresh directory and inspect it before replacement. The command leaves the active archive selection unchanged.

## Development and tests

Run from the repository root with a dedicated temporary data root. Run the backend suite in separate base and HEIC environments. Browser checks require Playwright and Chromium. Override tools and output with `LA_PYTHON`, `LA_PLAYWRIGHT`, `LA_TEST_BROWSER` and `LA_PORTABLE_FILE`. Install desktop dependencies and set `LA_DESKTOP_GUI_TEST=1` on an interactive Windows desktop for native checks.

```sh
python -B -X utf8 -m unittest discover -s studio/tests -p "test_*.py" -v
npm --prefix studio/frontend run build:portable-demo
node studio/tests/test_encounter.mjs
node studio/tests/portable_checks.mjs
node studio/frontend/checks/v11-fixture.cjs
node studio/frontend/checks/stage-motion.cjs
node studio/frontend/checks/v13-entry.cjs
node studio/frontend/checks/v13-export.cjs
node studio/frontend/checks/v13-batch-import.cjs
```

## Local security

The server binds exclusively to a random port on `127.0.0.1`, guarded by a random session path, same-origin checks, a write token and a strict CSP. The portable demo CSP blocks all network connections. Network access is only needed to install dependencies or load the hosted demo page once.

## Technology, changelog and license

Python, SQLite, Waitress, Pillow, React, TypeScript, Vite and Framer Motion. See [design principles](docs/DESIGN_PRINCIPLES.md) and [CHANGELOG.md](CHANGELOG.md). Licensed under the [MIT License](LICENSE).
