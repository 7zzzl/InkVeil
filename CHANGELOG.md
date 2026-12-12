# Changelog

## v0.1.3 — 2026-12-12

### Added

- Chinese and English interface with **System / 中文 / English** language
  selection in Settings. The choice is persisted locally and applies
  immediately, including the tray menu and native notifications.

## v0.1.2 — 2026-12-12

### Added

- Optional **开机自启动** setting. When enabled, InkVeil starts at login so
  the global shortcuts are available immediately; the setting is persisted
  locally and can be turned off at any time.

### Changed

- Chinese-first branding: the app display name is now **墨隐 InkVeil**, with a
  Chinese-first README and an English copy at `README.en.md`.
- Window title, notification title, and the in-app brand now use 墨隐 InkVeil.
- Package identity (`InkVeil`, `io.github.7zzzl.inkveil`, `inkveil.exe`) is
  unchanged so existing installs and app data keep working.

## v0.1.1 — 2026-12-12

### Added

- Password detection for credential forms, including Chinese `密码`/`口令`
  labels on the line above the value, standalone password values, and
  `password=...`/`pwd=...` inline forms.
- Right-click on a redaction to remove only that redaction; right-click on empty
  canvas space to undo the last operation.

### Changed

- Password placeholders are numeric only: `12345678` for passwords of eight or
  more characters, `123456` for six to seven, and `1234` for shorter values.
- Password text is rendered at the original font size, baseline, and left
  position with natural digit spacing, instead of being stretched across the
  original box.

## v0.1.0 — 2026-12-11

First public release of InkVeil.

### Added

- Fully offline OCR via bundled Tesseract.js and local language data.
- Sensitive-data detection for API keys, tokens, JWTs, URLs, IPs with ports,
  emails, phone numbers, and usernames in local paths.
- Three redaction modes: Smart Replace, Erase, and Mosaic.
- In-place smart replacement that samples the original font family, weight,
  ink color, size, and baseline.
- Pixel-boundary snapping for keys and URLs; inline reflow preserves adjacent
  `=`, `/`, and path suffixes.
- Dual global shortcuts: `Alt+Q` silent redact-and-copy and `Alt+Shift+Q`
  open the editor. The actions are configurable.
- Silent mode restores the last redacted image into the editor for further
  adjustment.
- Native system notifications for silent mode.
- Local original-image history with SHA-256 deduplication, reload, delete, and
  retention policies.
- Light, high-contrast interface with Lucide icons and drawer animations.
- Windows installers: MSI and per-user NSIS setup.
- GitHub Actions release workflow for tagged builds on Windows, macOS, and
  Linux.
- English and Chinese README, MIT license, and a demo GIF.

### Notes

- No network access is used for OCR or redaction.
- The demo GIF is recorded from the local v0.1.0 build.
- Existing data from the pre-release `com.inkveil.app` identifier is not read
  after upgrading; the stable identifier is `io.github.7zzzl.inkveil`.
