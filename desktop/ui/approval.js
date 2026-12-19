"use strict";

(() => {
  const appPill = document.getElementById("app-pill");
  const hiddenWarn = document.getElementById("hidden-warn");
  const summaryEl = document.getElementById("summary");
  const timerEl = document.getElementById("timer");
  const denyBtn = document.getElementById("deny-btn");
  const allowBtn = document.getElementById("allow-btn");

  let activeConfirmId = null;
  let settled = false;
  let scrolledToEnd = true;
  let tick = null;

  function refreshAllowButton() {
    allowBtn.disabled = !activeConfirmId || !settled || !scrolledToEnd;
    if (!scrolledToEnd) allowBtn.textContent = "Scroll to end…";
    else allowBtn.textContent = "Allow Once";
  }

  summaryEl.addEventListener("scroll", () => {
    if (summaryEl.scrollTop + summaryEl.clientHeight >= summaryEl.scrollHeight - 6) {
      scrolledToEnd = true;
      refreshAllowButton();
    }
  });

  denyBtn.addEventListener("click", (ev) => {
    if (!ev.isTrusted || !activeConfirmId) return;
    const id = activeConfirmId;
    activeConfirmId = null;
    window.skyfallApproval.decide(id, false);
  });

  allowBtn.addEventListener("click", (ev) => {
    if (!ev.isTrusted || !activeConfirmId || allowBtn.disabled) return;
    const id = activeConfirmId;
    activeConfirmId = null;
    window.skyfallApproval.decide(id, true);
  });

  window.addEventListener("keydown", (ev) => {
    if (!ev.isTrusted || !activeConfirmId) return;
    if (ev.key === "Escape") {
      const id = activeConfirmId;
      activeConfirmId = null;
      window.skyfallApproval.decide(id, false);
    } else if (ev.key === "Enter" && ev.ctrlKey && ev.shiftKey && !allowBtn.disabled) {
      const id = activeConfirmId;
      activeConfirmId = null;
      window.skyfallApproval.decide(id, true);
    }
  });

  window.skyfallApproval.onPrompt((prompt) => {
    clearInterval(tick);
    activeConfirmId = prompt.confirmId;
    settled = false;
    appPill.textContent = prompt.appName || "Active window";
    hiddenWarn.style.display = prompt.hasHidden ? "block" : "none";
    summaryEl.textContent = prompt.summary || "";
    summaryEl.scrollTop = 0;

    // Require scrolling to end if text overflows the review box (opensky safety rule).
    scrolledToEnd = summaryEl.scrollHeight <= summaryEl.clientHeight + 4;
    refreshAllowButton();

    setTimeout(() => {
      settled = true;
      refreshAllowButton();
    }, prompt.settleMs || 450);

    let remaining = Math.max(1, Math.round(prompt.countdownSec || 24));
    timerEl.textContent = `Auto-cancels in ${remaining}s`;
    tick = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        clearInterval(tick);
        timerEl.textContent = "Timed out (cancelled)";
      } else {
        timerEl.textContent = `Auto-cancels in ${remaining}s`;
      }
    }, 1000);
  });
})();
