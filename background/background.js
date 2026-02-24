// Service worker: orchestrates transcript extraction, downloads, and Whisper.

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "extractTranscript") {
    extractTranscript(request.tabId)
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  }

  if (request.action === "downloadMarkdown") {
    handleDownload(request.markdown, request.filename)
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  }

  if (request.action === "transcribeWithWhisper") {
    transcribeWithWhisper(
      request.audioBase64,
      request.mimeType,
      request.fileExt,
      request.apiKey
    )
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  }
});

// --- Main extraction: DOM scraping approach ---
// Instead of fighting YouTube's APIs, we open the transcript panel
// and read the text directly from the DOM elements.

async function extractTranscript(tabId) {
  const [execResult] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: async () => {
      // === Step 1: Get video metadata ===
      let playerResponse = null;
      const player = document.getElementById("movie_player");
      if (player && typeof player.getPlayerResponse === "function") {
        try { playerResponse = player.getPlayerResponse(); } catch (e) {}
      }
      if (!playerResponse && window.ytInitialPlayerResponse) {
        playerResponse = window.ytInitialPlayerResponse;
      }

      const vd = playerResponse?.videoDetails || {};
      const mf = playerResponse?.microformat?.playerMicroformatRenderer || {};

      const data = {
        title: vd.title || document.title.replace(" - YouTube", ""),
        channel: vd.author || "",
        date: mf.publishDate || mf.uploadDate || "",
        url: location.href.split("&")[0],
        transcript: [],
      };

      // === Step 2: Open the transcript panel ===
      let panelOpened = false;

      // Check if already open
      const existingPanel = document.querySelector(
        'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-searchable-transcript"]'
      );
      if (existingPanel?.getAttribute("visibility") === "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED") {
        panelOpened = true;
      }

      // Method 1: Transcript section button in expanded description
      if (!panelOpened) {
        // First expand description if collapsed
        const descExpand = document.querySelector(
          'ytd-watch-metadata tp-yt-paper-button#expand, ' +
          'ytd-watch-metadata #expand, ' +
          '#description-inline-expander #expand'
        );
        if (descExpand) {
          descExpand.click();
          await new Promise((r) => setTimeout(r, 300));
        }
        // Now find the transcript section button
        const transcriptSection = document.querySelector(
          'ytd-video-description-transcript-section-renderer'
        );
        if (transcriptSection) {
          const btn = transcriptSection.querySelector('button') ||
            transcriptSection.querySelector('[role="button"]');
          if (btn) {
            btn.click();
            panelOpened = true;
            await new Promise((r) => setTimeout(r, 500));
          }
        }
      }

      // Method 2: "..." menu → "Show transcript"
      if (!panelOpened) {
        // Find the three-dot menu button
        const menuBtns = document.querySelectorAll(
          'ytd-watch-metadata ytd-menu-renderer button, ' +
          'ytd-watch-metadata ytd-menu-renderer yt-icon-button, ' +
          '#actions ytd-menu-renderer button, ' +
          '#menu-container ytd-menu-renderer button, ' +
          '#top-level-buttons-computed + ytd-menu-renderer button'
        );
        let menuBtn = null;
        for (const b of menuBtns) {
          if (b.querySelector('yt-icon') || b.getAttribute('aria-label')?.includes('More') ||
              b.getAttribute('aria-label')?.includes('Więcej')) {
            menuBtn = b;
            break;
          }
        }
        if (!menuBtn) {
          // Broader fallback: last button in actions menu
          menuBtn = document.querySelector(
            '#actions ytd-menu-renderer #button-shape button, ' +
            '#actions ytd-menu-renderer yt-button-shape button'
          );
        }
        if (menuBtn) {
          menuBtn.click();
          await new Promise((r) => setTimeout(r, 600));
          // Search all menu items for transcript-related text
          const menuItems = document.querySelectorAll(
            'ytd-menu-service-item-renderer, tp-yt-paper-item'
          );
          for (const item of menuItems) {
            const text = item.textContent?.toLowerCase() || "";
            if (text.includes("transcript") || text.includes("transkrypcj")) {
              item.click();
              panelOpened = true;
              break;
            }
          }
          if (!panelOpened) document.body.click(); // close menu
        }
      }

      // Method 3: Brute force — search ALL clickable elements on the page
      if (!panelOpened) {
        const allClickable = document.querySelectorAll(
          'button, [role="button"], a, yt-button-shape, ytd-button-renderer'
        );
        for (const el of allClickable) {
          const text = el.textContent?.trim().toLowerCase() || "";
          const label = (el.getAttribute("aria-label") || "").toLowerCase();
          if (
            (text.includes("transcript") && text.length < 50) ||
            (text.includes("transkrypcj") && text.length < 50) ||
            label.includes("transcript")
          ) {
            el.click();
            panelOpened = true;
            await new Promise((r) => setTimeout(r, 500));
            break;
          }
        }
      }

      if (!panelOpened) {
        data.error = "Could not find transcript button. Try opening the transcript manually first, then click Generate.";
        return data;
      }

      // === Step 3: Wait for transcript segments to load, then scroll to collect ALL ===

      // Helper: read currently visible segments from DOM
      function readVisibleSegments() {
        const segEls = document.querySelectorAll(
          'ytd-transcript-segment-renderer, ' +
          'ytd-transcript-segment-list-renderer ytd-transcript-segment-renderer'
        );
        return Array.from(segEls).map((el) => {
          const fullText = el.textContent || "";
          const timeMatch = fullText.match(/(\d{1,2}:\d{2}(?::\d{2})?)/);
          const timeStr = timeMatch ? timeMatch[1] : "0:00";

          let text = "";
          const textEl = el.querySelector(
            '.segment-text, ' +
            'yt-formatted-string.segment-text, ' +
            '[class*="segment-text"], ' +
            'yt-formatted-string:not(:empty)'
          );
          if (textEl) {
            text = textEl.textContent?.trim() || "";
          }
          if (!text) {
            text = fullText.replace(/\d{1,2}:\d{2}(?::\d{2})?/, "").trim();
          }

          return { startTime: parseTime(timeStr), text, key: timeStr + "|" + text };
        }).filter((s) => s.text);
      }

      // Wait for initial segments to appear
      let initialSegments = [];
      for (let attempt = 0; attempt < 20; attempt++) {
        await new Promise((r) => setTimeout(r, 300));
        initialSegments = readVisibleSegments();
        if (initialSegments.length > 0) break;
      }

      if (initialSegments.length === 0) {
        data.error = "Transcript panel opened but no segments found.";
        data.transcript = [];
      } else {
        // Collect all segments by scrolling through the transcript panel
        const allSegments = new Map(); // key → segment (dedup by timestamp+text)

        // Add initial segments
        for (const seg of initialSegments) {
          allSegments.set(seg.key, { startTime: seg.startTime, text: seg.text });
        }

        // Find the scrollable container for the transcript panel
        const panel = document.querySelector(
          'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-searchable-transcript"]'
        );
        const scrollContainer = panel?.querySelector(
          '#body ytd-transcript-search-panel-renderer, ' +
          '#body ytd-transcript-renderer, ' +
          '#body'
        );
        // The actual scrollable element might be deeper
        const scroller = scrollContainer?.querySelector(
          'ytd-transcript-segment-list-renderer'
        )?.parentElement || scrollContainer;

        if (scroller) {
          // Scroll to top first
          scroller.scrollTop = 0;
          await new Promise((r) => setTimeout(r, 200));

          // Scroll incrementally to collect all segments
          let lastScrollTop = -1;
          let stuckCount = 0;

          for (let i = 0; i < 200; i++) { // safety limit
            // Read and store visible segments
            const visible = readVisibleSegments();
            for (const seg of visible) {
              allSegments.set(seg.key, { startTime: seg.startTime, text: seg.text });
            }

            // Scroll down
            scroller.scrollTop += 400;
            await new Promise((r) => setTimeout(r, 150));

            // Check if we've reached the bottom
            if (scroller.scrollTop === lastScrollTop) {
              stuckCount++;
              if (stuckCount >= 3) break; // truly at bottom
            } else {
              stuckCount = 0;
            }
            lastScrollTop = scroller.scrollTop;
          }

          // One final read after scrolling
          const finalVisible = readVisibleSegments();
          for (const seg of finalVisible) {
            allSegments.set(seg.key, { startTime: seg.startTime, text: seg.text });
          }
        }

        // Convert map to sorted array
        const segments = Array.from(allSegments.values())
          .sort((a, b) => a.startTime - b.startTime);

        data.transcript = segments;

        if (segments.length === 0) {
          data.error = "Transcript panel opened but no segments found.";
        }
      }

      // === Step 4: Close the transcript panel ===
      try {
        const closeBtn = document.querySelector(
          'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-searchable-transcript"] ' +
          '#header button, ' +
          'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-searchable-transcript"] ' +
          'ytd-engagement-panel-title-header-renderer button'
        );
        if (closeBtn) closeBtn.click();
      } catch (e) {}

      return data;

      // Parse "1:23" or "1:02:03" to seconds
      function parseTime(str) {
        const parts = str.split(":").map(Number);
        if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
        if (parts.length === 2) return parts[0] * 60 + parts[1];
        return 0;
      }
    },
  });

  return execResult.result;
}

// --- Download ---

async function handleDownload(markdown, filename) {
  // Use data URL instead of Blob URL (URL.createObjectURL not available in MV3 service workers)
  const base64 = btoa(unescape(encodeURIComponent(markdown)));
  const url = "data:text/markdown;base64," + base64;

  try {
    const downloadId = await chrome.downloads.download({
      url,
      filename,
      saveAs: false,
    });
    return { success: true, downloadId };
  } catch (err) {
    return { error: err.message };
  }
}

// --- Whisper ---

async function transcribeWithWhisper(audioBase64, mimeType, fileExt, apiKey) {
  const byteChars = atob(audioBase64);
  const byteArray = new Uint8Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) {
    byteArray[i] = byteChars.charCodeAt(i);
  }

  const ext = fileExt || "m4a";
  const blob = new Blob([byteArray], { type: mimeType });
  const file = new File([blob], `audio.${ext}`, { type: mimeType });

  const formData = new FormData();
  formData.append("file", file);
  formData.append("model", "whisper-1");
  formData.append("response_format", "verbose_json");
  formData.append("timestamp_granularities[]", "segment");

  try {
    const response = await fetch(
      "https://api.openai.com/v1/audio/transcriptions",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: formData,
      }
    );

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      return {
        error:
          errData.error?.message || `API returned status ${response.status}`,
      };
    }

    const data = await response.json();
    const transcript = (data.segments || []).map((seg) => ({
      startTime: seg.start || 0,
      text: seg.text?.trim() || "",
    }));

    return { transcript };
  } catch (err) {
    return { error: `Whisper request failed: ${err.message}` };
  }
}
