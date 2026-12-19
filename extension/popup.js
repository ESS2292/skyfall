const dot = document.getElementById("dot");
const statusText = document.getElementById("status-text");
const codeInput = document.getElementById("code-input");
const pairBtn = document.getElementById("pair-btn");
const msg = document.getElementById("msg");

function refreshStatus() {
  chrome.runtime.sendMessage({ type: "get_status" }, (res) => {
    if (!res) return;
    dot.classList.toggle("live", Boolean(res.connected));
    statusText.textContent = res.connected
      ? `Connected (:${res.port})`
      : res.paired
        ? "Reconnecting…"
        : "Not paired";
  });
}

pairBtn.addEventListener("click", () => {
  const raw = codeInput.value.trim();
  const m = /^(?:skyfall-pair:)?(\d{2,5}):([a-f0-9]{16,128})$/i.exec(raw);
  if (!m) {
    msg.textContent = "Invalid pair code format (expected skyfall-pair:port:token).";
    return;
  }
  chrome.runtime.sendMessage({ type: "pair", port: Number(m[1]), token: m[2] }, () => {
    msg.textContent = "Paired! Connecting to Skyfall Desktop…";
    codeInput.value = "";
    setTimeout(refreshStatus, 650);
  });
});

refreshStatus();
setInterval(refreshStatus, 2000);
