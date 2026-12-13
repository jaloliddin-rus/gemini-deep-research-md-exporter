# Deep Research to Markdown for Gemini

Export Google Gemini Deep Research reports directly from `https://gemini.google.com/` to clean Markdown (`.md`) without routing through Google Docs.

Works in **Vivaldi**, **Google Chrome**, **Edge**, **Brave**, and other Chromium-based browsers (Manifest V3).

**[Install from the Chrome Web Store →](https://chromewebstore.google.com/detail/deep-research-to-markdown/keolnhalgajfgaoacdfooadfckgcklpl)**

---

## Screenshots

### 1. Direct export right inside Gemini's Deep Research toolbar
![In-page Export to Markdown toolbar and confirmation toast](docs/screenshots/in-page-export.png)

### 2. Extension popup (Light & Dark themes with live Markdown preview)
![Extension popup in light and dark modes](docs/screenshots/extension-popup.png)

### 3. Self-contained Markdown output (embedded chart images, inline links & used sources)
![Raw Markdown alongside rendered preview](docs/screenshots/markdown-output.png)

---

## Features

- **Direct Deep Research extraction** from Gemini's immersive report panel (`deep-research-immersive-panel`), Canvas panels, inline responses, or selected text.
- **Preserves rich formatting & visuals**: headings, nested lists, task checkboxes, blockquotes, GFM pipe tables (stripping *Export to Sheets* footers), fenced code blocks with language tags (stripping *Copy* buttons), LaTeX math (`$...$` / `$$...$$`), and **images, figures, charts, and diagrams** (`<img>`, `<canvas>`, `<svg>`, `<web-preview>` chart iframes via direct in-iframe Canvas/SVG/DOM extraction with automatic screenshot fallback, and Shadow DOM media).
- **Self-contained Base64 images & original SVGs**: embeds report visuals using clean reference-style `[image1]: <data:image/...;base64,...>` definitions (matching Google Docs Markdown export), preserving original vector `<svg>` charts and diagrams as crisp `data:image/svg+xml;base64,...` (with PNG for canvas/raster visuals), or optionally using external image URLs or excluding images completely.
- **Select what to copy or export**: pick any combination of **Report**, **Research Plan**, and **Prompt** directly from the extension popup or the compact in-page toolbar selector menu (applied to both Copy and Download `.md`).
- **Readiness-aware in-page controls**: in-page Export/Copy buttons wait until the Deep Research report has finished researching and streaming before appearing.
- **Asks where to save by default**: the in-page **Export .md** button opens the native Save As picker directly (even when Vivaldi is set to auto-save extension downloads), and popup/shortcut exports pass `saveAs: true`.
- **Smart citation & used-only sources**:
  - Resolves inline `<source-footnote>` citations cleanly inside sentences without splitting paragraphs
  - Extracts only **Sources used in the report** (excluding unused background browsing links) with clean titles
  - **Inline links**: `[\[1\]](url)` (wikilink-safe — won't collide with Obsidian `[[wikilink]]` syntax)
  - **Footnotes**: `[^1]` with `[^1]: [Title](url)` definitions at the bottom
  - **Plain**: `[1]`
  - **Strip**: removes inline citation markers cleanly
  - Automatically unwraps Google `/url?q=...` redirect links and avoids duplicating existing *Works cited* / *Sources* sections.
- **Multiple convenient triggers**:
  1. **Toolbar pill**: `Export .md` + copy button directly inside the Deep Research / Canvas panel toolbar.
  2. **Share & export menu**: adds **Export to Markdown (.md)** directly under *Export to Docs*.
  3. **Extension popup**: live preview, report switcher, word/heading/table/source stats, and persistent export options.
  4. **Keyboard shortcut**: `Alt+Shift+M` (`Option+Shift+M` on macOS).

---

## Installation

### Chrome Web Store (Recommended)

Install directly in **Google Chrome**, **Vivaldi**, **Microsoft Edge**, **Brave**, or any Chromium-based browser:

1. Open [Deep Research to Markdown for Gemini on the Chrome Web Store](https://chromewebstore.google.com/detail/deep-research-to-markdown/keolnhalgajfgaoacdfooadfckgcklpl).
2. Click **Add to Chrome** (or **Add to Vivaldi / Edge / Brave**).

### Manual Installation (Unpacked)

1. Clone this repository or click **Code → Download ZIP** and extract it:
   ```bash
   git clone https://github.com/jaloliddin-rus/gemini-deep-research-md-exporter.git
   ```
2. Open `vivaldi://extensions` or `chrome://extensions` in your address bar.
3. Enable **Developer mode** (top-right corner).
4. Click **Load unpacked** and select the cloned/extracted `gemini-deep-research-md-exporter` folder.

> If you already had a `gemini.google.com` tab open before installing, either refresh it once or click the extension icon — the popup automatically injects the extractor into open Gemini tabs.

---

## Export Options

- **Include in copy & export**: Choose any combination of **Report**, **Research Plan**, and **Prompt** (available in both the popup and the in-page toolbar dropdown).
- **Citation format**: `Inline links`, `Footnotes`, `Plain`, or `Strip citations`.
- **Images & charts**: `Embed images (keep original SVG)` (default, portable single-file `.md` preserving vector SVGs), `Image links (URLs only)`, or `Exclude images`.
- **Include Sources section**: Appends a clean numbered `## Sources` list when sources exist and aren't already present in the report body.
- **Include YAML frontmatter**: Prepends `title`, `source`, `exported_at`, `generator`, and `sources_count` YAML metadata.
- **Ask where to save (Save As)**: Enabled by default — opens a Save As dialog instead of saving silently to Downloads.
- **Show in-page Export button**: Toggles the injected toolbar / menu / floating export controls inside Gemini.

---

## Running Tests

Requires Node.js (zero external npm dependencies):

```bash
node --test tests/run-tests.mjs
```

---

## Privacy & Permissions

This extension runs **100% locally in your browser** — there are no analytics, tracking, third-party servers, or external dependencies. See [PRIVACY.md](PRIVACY.md) for the full privacy policy.

- `activeTab` & `https://gemini.google.com/*`: read the open Gemini Deep Research DOM and inject the export controls.
- `scripting` & `<all_urls>`: extract visuals embedded inside Gemini's cross-origin preview frames (`*.scf.usercontent.goog`), fetch external report images cleanly without CORS blockers, and allow `captureVisibleTab` fallback when an interactive chart cannot be serialized directly.
- `downloads`: save exported `.md` files with Save As support.
- `storage`: persist your citation, image, and export preferences locally.

**Security hardening:** The background service worker validates extension sender identity and `https://gemini.google.com/` origin/frame privileges on every message, blocks private/local-network SSRF targets (including redirect destinations), restricts Google credentialed image fetches to Google image/Gemini hosts, verifies image magic bytes/MIME types before embedding, and sanitizes exported filenames.

---

## License

Released under the [MIT License](LICENSE).
