[简体中文](README.md) · [English](README.en.md) · **[Live Demo (Chinese-language UI)](https://saltcraft.github.io/life-archive/)** · [![CI](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml/badge.svg)](https://github.com/saltcraft/life-archive/actions/workflows/ci.yml) · [![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE) · `v1.2.0`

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

Open the [GitHub Pages demo (Chinese-language UI)](https://saltcraft.github.io/life-archive/) or download the standalone `life-archive-demo-v1.2.0.html` from [Releases](https://github.com/saltcraft/life-archive/releases) and double-click it offline.

The demo starts with the fictional *Paperfold Riverbank* archive and saves changes to your browser's local storage (clearing site storage resets it). If private mode blocks storage or browser quota is full, read-only browsing still works and any write explicitly warns that changes only last for the current tab and will be lost on reload—never store real diaries in the browser demo.

### B · Run the full local archive (recommended prebuilt zip, no Node.js required)

1. Install **Python 3.11+** on Windows, macOS, or Linux;
2. Download and unzip `life-archive-v1.2.0-prebuilt.zip` from [Releases](https://github.com/saltcraft/life-archive/releases) (includes prebuilt `studio/frontend/dist/`, so **Node.js is not required**);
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

Then run the platform launch script above. The default data root is `data/`; set `LIFE_ARCHIVE_DATA_DIR` before launching to choose a custom directory.

## Reading your archive 10 years from now without Life Archive

Even if you stop running Life Archive years from now, your data stays open and readable with zero proprietary lock-in:
- **Standard SQLite database:** Entries (`entries`, `paragraphs`), quotes (`quotes`), links and historical responses are stored as plain UTF-8 rows in `personal.sqlite`, readable by any SQLite tool or script;
- **Direct local photo files:** Imported photographs remain standard image files in your local data directory;
- **Verified offline backup + plaintext JSON snapshot:** Directory backups include the SQLite copy, original photo files, a `SHA-256` manifest, and a full human-readable UTF-8 **`snapshot.json`** you can open in any text editor:

```sh
python -B -m studio.backend.backup_restore export_backup data/backup --scope personal
python -B -m studio.backend.backup_restore verify_restore data/backup --root data/rehearsal --scope personal
```

*(When using a custom `LIFE_ARCHIVE_DATA_DIR`, point backup and restore paths to separate directories under that root. `restore` reproduces the archive into an empty folder; `verify_restore` additionally checks writeability on the rehearsal copy. A future release is planned to add one-click backup in the interface and Markdown/TXT import and export.)*

## Local security

The server binds exclusively to a random port on `127.0.0.1`, guarded by a random session path, same-origin checks, a write token and a strict CSP. The portable demo CSP blocks all network connections. Network access is only needed to install dependencies or load the hosted demo page once.

## Technology, changelog and license

Python, SQLite, Waitress, Pillow, React, TypeScript, Vite and Framer Motion. See [design principles](docs/DESIGN_PRINCIPLES.md) and [CHANGELOG.md](CHANGELOG.md). Licensed under the [MIT License](LICENSE).
