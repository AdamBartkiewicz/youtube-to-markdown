const apiKeyInput = document.getElementById("api-key");
const saveBtn = document.getElementById("save-btn");
const statusEl = document.getElementById("status");

// Load saved key
chrome.storage.sync.get("openaiApiKey", ({ openaiApiKey }) => {
  if (openaiApiKey) {
    apiKeyInput.value = openaiApiKey;
  }
});

saveBtn.addEventListener("click", () => {
  const key = apiKeyInput.value.trim();
  chrome.storage.sync.set({ openaiApiKey: key }, () => {
    statusEl.style.display = "block";
    setTimeout(() => {
      statusEl.style.display = "none";
    }, 2000);
  });
});
