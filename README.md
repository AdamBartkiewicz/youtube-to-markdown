# YouTube to Markdown

Chrome extension that extracts YouTube video transcripts and downloads them as formatted Markdown files.

## Features

- **One-click extraction** — click the extension icon on any YouTube video page
- **DOM-based scraping** — reads transcripts directly from YouTube's transcript panel (no API keys needed for videos with captions)
- **Whisper fallback** — for videos without captions, uses OpenAI's Whisper API to transcribe audio
- **Clean Markdown output** — video title, channel, date, URL, and transcript grouped into readable paragraphs with timestamps
- **Auto-download** — `.md` file downloads automatically

## Installation

1. Clone or download this repository
2. Open `chrome://extensions` in Chrome
3. Enable **Developer mode** (toggle in top-right)
4. Click **Load unpacked** and select the project folder

## Usage

1. Navigate to any YouTube video
2. Click the **YT to Markdown** extension icon
3. Click **Generate Markdown**
4. The `.md` file downloads automatically

### Whisper Fallback (optional)

For videos without captions:

1. Click **Settings** in the extension popup
2. Enter your [OpenAI API key](https://platform.openai.com/api-keys)
3. The key is stored locally in your browser and only sent to OpenAI's API

> Note: Whisper has a 25MB audio limit, so very long videos (>2 hours) may not work with this fallback.

## Output Format

```markdown
# Video Title

- **Channel:** Channel Name
- **Date:** 2024-01-15
- **URL:** https://www.youtube.com/watch?v=...

---

## Transcript

**[00:00:00]** First paragraph of grouped transcript text here, combining
multiple subtitle segments into readable blocks...

**[00:00:30]** Next paragraph continues here with the following segments
of the video transcript...
```

## Project Structure

```
youtube-to-markdown/
  manifest.json          # Extension manifest (MV3)
  popup/
    popup.html           # Extension popup UI
    popup.js             # UI logic + markdown generation
    popup.css            # Styling
  background/
    background.js        # Service worker: transcript extraction, download, Whisper
  options/
    options.html         # Settings page
    options.js           # API key storage
  icons/
    icon16.png
    icon48.png
    icon128.png
```

## How It Works

1. **Popup** sends a message to the service worker with the active tab ID
2. **Service worker** injects a script into the YouTube page (MAIN world) that:
   - Extracts video metadata from YouTube's player response
   - Opens the transcript panel by clicking UI buttons
   - Scrolls through the entire transcript panel to collect all segments (handles virtual scrolling)
   - Parses timestamps and text from DOM elements
   - Closes the transcript panel
3. **Popup** receives the data, groups segments into paragraphs (~30s intervals), and formats as Markdown
4. **Service worker** triggers a file download via `chrome.downloads` API

## Permissions

| Permission | Why |
|---|---|
| `activeTab` | Access the current YouTube tab |
| `scripting` | Inject transcript extraction script into the page |
| `downloads` | Download the generated `.md` file |
| `storage` | Store OpenAI API key locally |

## License

MIT
