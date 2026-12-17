<div align="center">
  <img src="src-tauri/icons/128x128.png" width="112" height="112" alt="InkVeil (墨隐) icon" />
  <h1>InkVeil · 墨隐</h1>
  <p><strong>Local-first screenshot redaction for people who paste a lot.</strong></p>

  <p>
    <a href="https://github.com/7zzzl/InkVeil/releases">
      <img alt="Release" src="https://img.shields.io/github/v/release/7zzzl/InkVeil?include_prereleases&sort=semver" />
    </a>
    <a href="LICENSE">
      <img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg" />
    </a>
    <a href="https://v2.tauri.app/">
      <img alt="Tauri v2" src="https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white" />
    </a>
    <img alt="100% Offline" src="https://img.shields.io/badge/100%25-Offline-0F172A" />
  </p>

  <p><a href="README.md">简体中文</a> · <strong>English</strong></p>
</div>

<p align="center">
  <img src="assets/demo.gif" alt="InkVeil demo" width="760" />
</p>

> The demo above is recorded from the local v0.1.1 build.

InkVeil watches the clipboard for screenshots, finds the things you probably should not share, and puts a cleaned image back on the clipboard. It is a desktop app built with Tauri v2, React, and a fully local Tesseract.js OCR pipeline. Nothing is uploaded, and the app does not download models at runtime.

## Highlights

- **`Alt+Q` — 3-second silent redaction.** Read the clipboard, run local OCR, redact, copy back, and show a native completion notification. The main window stays out of the way.
- **`Alt+Shift+Q` — review and fine-tune.** If the clipboard still holds the last silent result, InkVeil keeps the editable canvas (original image + boxes) instead of reloading the flattened output. A genuinely new screenshot replaces the canvas.
- **Local sensitive radar.** Detects API keys, JWTs/Bearer tokens, IPv4/IPv6 addresses, `IP:port`, `localhost:port`, full HTTP API URLs, emails, phone numbers, and local username paths.
- **Precise canvas editing.** Wheel zoom around the pointer, `Space`/middle-button pan, fit-to-window, 1:1 view, undo/redo, and per-box deletion.
- **History only when you copy.** The pre-redaction original is recorded only when output is actually copied or saved. History is content-deduplicated and can be removed or cleared in-app.
- **Launch at login.** Enable it in Settings to start InkVeil automatically, so the global shortcuts are ready without opening the app manually.
- **Chinese / English UI.** Follow the system language or pin the interface to Chinese or English in Settings; the tray menu and native notifications follow the same choice.
- **No network dependency.** The OCR worker, WASM core, and English trained data ship inside the app.

## Redaction modes

| Key | Mode | Best for | What it does |
| --- | --- | --- | --- |
| `1` | **Smart replace** | API keys, URLs, emails, IPs, names | Replaces the value in place with a realistic example, matched to the surrounding font, size, ink color, and baseline. Auto-detected single-line boxes never fall back to mosaic; only high-variance manual boxes may. |
| `2` | **Erase** | Solid app backgrounds | Samples the surrounding background and paints a clean fill over the value. |
| `3` | **Mosaic** | Screenshots, colorful UI, photos | Draws a stable grid of real pixel averages. A deterministic 2×2 neighborhood shuffle prevents trivial reconstruction while staying calm and consistent across zoom and export. |

All three modes share the same pure renderer in `src/utils/redactionRenderer.ts`, so the canvas preview and full-resolution export use the same drawing logic.

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Default action (silent or editor, configurable) | `Alt+Q` |
| Reverse action (editor or silent) | `Alt+Shift+Q` |
| Scan the current image | `S` |
| Switch mode | `1` Smart replace · `2` Erase · `3` Mosaic |
| Zoom | Mouse wheel |
| Pan | `Space` + left drag, or middle-button drag |
| Fit to window | `Ctrl+0` (or `Cmd+0`) |
| Actual size (1:1) | `Ctrl+1` (or `Cmd+1`) |
| Undo / redo | `Ctrl+Z` / `Ctrl+Y` or `Ctrl+Shift+Z` |
| Delete selected box | `Delete` / `Backspace` |
| Copy and close | `Enter` |
| Hide window / close panel | `Esc` |

The default/reverse actions can be swapped in **Settings → Shortcut behavior**. The silent mode is also configurable: smart replace, erase, or mosaic.

## Download and install

Download the latest build from [GitHub Releases](https://github.com/7zzzl/InkVeil/releases).

### Windows

Run the latest Windows NSIS installer from Releases (`InkVeil_<version>_x64-setup.exe`). The build is **not code-signed**, so Windows SmartScreen may show a warning:

1. Click **More info**.
2. Click **Run anyway**.

Verify the release checksum from the release page before running if you downloaded from a mirror.

### macOS

Open the `.dmg` and drag **InkVeil.app** to **Applications**. The build is not notarized; if macOS blocks it:

```bash
xattr -cr /Applications/InkVeil.app
```

Then open the app from Applications. Apple Silicon and Intel Macs are both supported by the universal release build.

### Linux

Use the `.AppImage` or `.deb` from the release page. The CI build targets Ubuntu 22.04-compatible WebKitGTK 4.1.

## Privacy and offline architecture

- Screenshots are read from the clipboard and processed in memory and on an offscreen canvas.
- OCR runs in a Web Worker with `tesseract.js`; the worker, WASM core, and `eng.traineddata.gz` are bundled under `public/ocr/` and loaded from relative local paths.
- There is no analytics, account, telemetry, model download, or network request in the redaction flow.
- Exported PNGs are re-encoded by the canvas, so source EXIF and other metadata are not carried into the output.
- The original-image history is stored only on the local machine under the app data directory (`%APPDATA%\io.github.7zzzl.inkveil\history` on Windows). It can still contain sensitive data; use a short retention window, delete individual entries, or clear history.
- Settings are stored locally in the same app data directory.

## Build from source

Requirements: Node.js 22+, npm, Rust stable, and the Tauri v2 system prerequisites for your OS.

```bash
npm install
npm run tauri dev
```

Frontend-only build check:

```bash
npm run build
```

Production desktop build:

```bash
npm run tauri build
```

Windows NSIS-only build (the release target):

```bash
npm run tauri build -- --bundles nsis
```

Windows NSIS output is written to `src-tauri/target/release/bundle/nsis/`. The macOS release workflow builds a universal binary; Linux CI installs WebKitGTK 4.1 and related Tauri v2 dependencies.

### Tech stack

- Tauri v2 (tray, global shortcuts, clipboard, notifications, filesystem, dialogs)
- React 19 + TypeScript + Vite
- Tailwind CSS v4 + lucide-react
- Tesseract.js v6 (local OCR in a Web Worker)
- Canvas 2D for the shared redaction renderer

## Repository layout

```text
src/                         React UI, OCR, rules, shared renderer
src-tauri/                   Rust shell, Tauri config, capabilities, icons
public/ocr/                  Offline Tesseract worker/WASM/language data
.github/workflows/release.yml  Tag-driven multi-platform release build
assets/                      Demo GIF
```

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for release notes.

## License

[MIT](LICENSE) © 2026 7zzzl
