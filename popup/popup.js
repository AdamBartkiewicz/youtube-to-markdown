const generateBtn = document.getElementById("generate-btn");
const statusEl = document.getElementById("status");
const videoInfoEl = document.getElementById("video-info");
const videoTitleEl = document.getElementById("video-title");
const optionsLink = document.getElementById("options-link");

optionsLink.addEventListener("click", (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

function showStatus(message, type) {
  statusEl.className = `status ${type}`;
  statusEl.innerHTML = message;
  statusEl.classList.remove("hidden");
}

function setLoading(loading) {
  generateBtn.disabled = loading;
  if (loading) {
    generateBtn.innerHTML = '<span class="spinner"></span>Processing...';
  } else {
    generateBtn.textContent = "Generate Markdown";
  }
}

generateBtn.addEventListener("click", async () => {
  setLoading(true);
  videoInfoEl.classList.add("hidden");

  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    if (!tab?.url?.includes("youtube.com/watch")) {
      showStatus("Please navigate to a YouTube video page.", "error");
      setLoading(false);
      return;
    }

    showStatus("Extracting transcript...", "info");

    // Everything happens in one call — background injects into the page,
    // extracts metadata, fetches captions, parses XML, returns clean data
    const response = await chrome.runtime.sendMessage({
      action: "extractTranscript",
      tabId: tab.id,
    });

    if (response.error && (!response.title || !response.transcript?.length)) {
      showStatus(response.error, "error");
      setLoading(false);
      return;
    }

    videoTitleEl.textContent = response.title;
    videoInfoEl.classList.remove("hidden");

    if (!response.transcript || response.transcript.length === 0) {
      showStatus(
        response.error || "No captions available for this video.",
        "error"
      );
      setLoading(false);
      return;
    }

    showStatus("Generating markdown...", "info");

    const markdown = buildMarkdown(response);

    const downloadResult = await chrome.runtime.sendMessage({
      action: "downloadMarkdown",
      markdown,
      filename: sanitizeFilename(response.title) + ".md",
    });

    if (downloadResult.error) {
      showStatus(`Download error: ${downloadResult.error}`, "error");
    } else {
      showStatus("Markdown file downloaded!", "success");
    }
  } catch (err) {
    showStatus(`Error: ${err.message}`, "error");
  }

  setLoading(false);
});

function buildMarkdown(data) {
  const lines = [];

  lines.push(`# ${data.title}`);
  lines.push("");
  if (data.channel) lines.push(`- **Channel:** ${data.channel}`);
  if (data.date) lines.push(`- **Date:** ${data.date}`);
  lines.push(`- **URL:** ${data.url}`);
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push("## Transcript");
  lines.push("");

  // Group segments into paragraphs (every ~30 seconds gets a timestamp)
  const PARAGRAPH_INTERVAL = 30; // seconds between paragraph breaks
  let paragraphStart = null;
  let paragraphTexts = [];

  for (let i = 0; i < data.transcript.length; i++) {
    const entry = data.transcript[i];
    const text = entry.text.trim();
    if (!text) continue;

    if (paragraphStart === null) {
      paragraphStart = entry.startTime;
    }

    paragraphTexts.push(text);

    // Check if we should end this paragraph
    const nextEntry = data.transcript[i + 1];
    const isLast = !nextEntry;
    const timeSinceStart = nextEntry
      ? nextEntry.startTime - paragraphStart
      : Infinity;

    if (isLast || timeSinceStart >= PARAGRAPH_INTERVAL) {
      const timestamp = formatTimestamp(paragraphStart);
      lines.push(`**[${timestamp}]** ${paragraphTexts.join(" ")}`);
      lines.push("");
      paragraphStart = null;
      paragraphTexts = [];
    }
  }

  return lines.join("\n");
}

function formatTimestamp(seconds) {
  const s = Math.floor(seconds) || 0; // guard against NaN
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map((v) => String(v).padStart(2, "0")).join(":");
}

function sanitizeFilename(name) {
  return name
    .replace(/[<>:"/\\|?*]/g, "")
    .replace(/\s+/g, "-")
    .substring(0, 100);
}
