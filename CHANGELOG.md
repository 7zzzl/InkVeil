# Changelog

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
