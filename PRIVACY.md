# Privacy Policy — Deep Research to Markdown for Gemini

_Last updated: November 28, 2026_

**Deep Research to Markdown for Gemini** ("the extension") exports Google Gemini Deep Research reports to Markdown files. It runs entirely inside your browser.

## Summary

- The extension **does not collect, transmit, sell, or share** any personal data, browsing history, or report contents.
- There are **no external servers, analytics, advertising, or tracking** of any kind.
- Reports are converted to Markdown locally and saved to your computer using your browser's download feature.

## Data stored locally

The extension saves only your export preferences, using `chrome.storage` in your own browser:

- Citation format
- Image mode (embed or link)
- Include Sources section, include YAML frontmatter
- Ask where to save (Save As)
- Show in-page Export button

These settings never leave your device.

## Permissions and why they are needed

| Permission | Why it is needed |
| --- | --- |
| `activeTab` | Read the Gemini report in the tab you are using when you click the extension or press the shortcut. |
| `scripting` | Inject the extractor into Gemini tabs that were already open, and into Gemini's chart preview frames. |
| `downloads` | Save the exported `.md` file, with Save As support. |
| `storage` | Remember your export preferences locally. |
| `https://gemini.google.com/*` | Run the content script that detects the report and adds the export buttons. |
| `<all_urls>` | Used only when you export a report: to fetch external images in the report so they can be embedded in the Markdown file, and to read charts rendered inside Gemini's cross-origin preview frames (such as `*.scf.usercontent.goog`). Fetched images are used only to build your file and are not stored or sent anywhere else. |

## Remote code

The extension does not load or execute any remotely hosted code. All code ships inside the extension package.

## Open source and contact

The source code is public: https://github.com/jaloliddin-rus/gemini-deep-research-md-exporter

For questions or privacy concerns, open an issue: https://github.com/jaloliddin-rus/gemini-deep-research-md-exporter/issues

## Changes

If this policy changes, the updated version will be published in this file with a new date.
