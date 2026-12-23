"use strict";

/**
 * Plain-English intents for the six power-ups:
 *   Turbo Decision, YOLO / Safety Mode, Desktop & Downloads cleaner,
 *   step-by-step Coach controls + screen notes, Clean Page Reader, Phone/Camera.
 * Pure regex, <0.1 ms, 0 tokens.
 */

const FOLDER_RX = "(desktop|downloads?)";

function folderKey(raw) {
  return /^download/i.test(String(raw || "")) ? "downloads" : "desktop";
}

function parseDurationMinutes(num, unit) {
  const n = Number(num);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return /^h/i.test(String(unit || "")) ? Math.round(n * 60) : Math.round(n);
}

function classifyPowerUpCommand(rawText) {
  const text = String(rawText || "")
    .trim()
    .replace(/[.?!]+$/, "")
    .replace(/^(?:hey\s+)?skyfall[,\s]+/i, "")
    .replace(/^(?:please|can\s+you|could\s+you|would\s+you)\s+/i, "")
    .replace(/\s+(?:please|for\s+me|now)$/i, "")
    .trim();
  if (!text) return null;

  // ---- Desktop & Downloads cleaner ----
  const undoRx = new RegExp(
    `^(?:undo|reverse|revert|cancel)\\s+(?:the\\s+|my\\s+|that\\s+|last\\s+)*(?:${FOLDER_RX}\\s+)?(?:clean\\s*-?\\s*up|cleaning|organi[sz](?:e|ing|ation)|sort(?:ing)?|tidy(?:ing)?)$`,
    "i",
  );
  let m = undoRx.exec(text);
  if (m) return { lane: "L0", kind: "organize_undo", target: m[1] ? folderKey(m[1]) : null };
  m = new RegExp(`^put\\s+(?:my\\s+|the\\s+|all\\s+)*(?:${FOLDER_RX}\\s+)?(?:files|stuff|things)\\s+back(?:\\s+where\\s+(?:they|it)\\s+(?:was|were))?$`, "i").exec(text);
  if (m) return { lane: "L0", kind: "organize_undo", target: m[1] ? folderKey(m[1]) : null };

  m = new RegExp(
    `^(?:preview|show\\s+me|what\\s+would)\\s+(?:a\\s+|the\\s+)?(?:clean(?:ing)?\\s*-?\\s*(?:up\\s+)?|organi[sz](?:e|ing)\\s+|sort(?:ing)?\\s+|tidy(?:ing)?\\s+(?:up\\s+)?)?(?:my\\s+|the\\s+)?${FOLDER_RX}(?:\\s+folder)?(?:\\s+(?:clean\\s*-?\\s*up|cleanup|organi[sz]ation))?(?:\\s+(?:do|look\\s+like))?$`,
    "i",
  ).exec(text);
  if (m && /preview|clean|organi|sort|tidy/i.test(text)) return { lane: "L0", kind: "organize_folder", target: folderKey(m[1]), preview: true };

  m = new RegExp(
    `^(?:clean(?:\\s+up)?|tidy(?:\\s+up)?|organi[sz]e|sort(?:\\s+out)?|declutter|neaten(?:\\s+up)?)\\s+(?:up\\s+)?(?:my\\s+|the\\s+)?(?:messy\\s+|cluttered\\s+)?${FOLDER_RX}(?:\\s+(?:folder|files|screen))?$`,
    "i",
  ).exec(text);
  if (m) return { lane: "L0", kind: "organize_folder", target: folderKey(m[1]), preview: false };

  // ---- Coach controls ----
  if (/^(?:next\s+step|skip(?:\s+(?:this|the))?\s+step|(?:ok(?:ay)?,?\s+)?(?:i'?m\s+)?done,?\s+next(?:\s+step)?|go\s+to\s+(?:the\s+)?next\s+step)$/i.test(text)) {
    return { lane: "L0", kind: "coach_control", action: "next" };
  }
  if (/^(?:previous\s+step|prev\s+step|go\s+back\s+(?:a|one)\s+step|back\s+(?:a|one)\s+step|step\s+back)$/i.test(text)) {
    return { lane: "L0", kind: "coach_control", action: "back" };
  }
  if (/^(?:repeat\s+(?:the\s+|this\s+)?step|what(?:'s|\s+is)\s+(?:the\s+|this\s+)?(?:current\s+)?step|say\s+(?:the\s+)?step\s+again)$/i.test(text)) {
    return { lane: "L0", kind: "coach_control", action: "repeat" };
  }
  if (/^(?:stop|end|exit|quit|cancel|finish)\s+(?:the\s+)?(?:coach(?:ing)?|walk\s*-?\s*through|tutorial|lesson|guide(?:\s+me)?|steps)$/i.test(text)) {
    return { lane: "L0", kind: "coach_control", action: "stop" };
  }
  if (/^(?:clear|remove|hide|erase)\s+(?:the\s+|all\s+|my\s+)*(?:screen\s+)?(?:notes|callouts|markups?|annotations|fact[-\s]?checks?)$/i.test(text)) {
    return { lane: "L0", kind: "notes_clear" };
  }

  m = /^(?:(?:turn|switch)\s+(on|off)\s+(?:the\s+)?incognito shield|incognito shield (on|off)|(enable|disable) (?:the )?incognito shield)$/i.exec(text);
  if (m) return { lane: "L0", kind: "run_mode", mode: "incognito", on: /^(?:on|enable)$/i.test(m[1] || m[2] || m[3]) };

  // ---- Skyfall updates (must name Skyfall, so other apps' updates are not caught) ----
  if (/^(?:check for (?:a |any |new )?skyfall updates?|is there (?:a |any )?(?:new )?skyfall update)$/i.test(text)) {
    return { lane: "L0", kind: "app_update", action: "check" };
  }
  if (/^(?:update skyfall(?: now)?|install (?:the |a )?(?:new )?skyfall update)$/i.test(text)) {
    return { lane: "L0", kind: "app_update", action: "install" };
  }
  m = /^(?:turn|switch) (on|off) (?:automatic )?skyfall updates$/i.exec(text);
  if (m) return { lane: "L0", kind: "app_update", action: m[1].toLowerCase() };

  m = /^save shortcut(?:\s+(.+))?$/i.exec(text);
  if (m) return { lane: "L0", kind: "save_shortcut", name: m[1] || "" };

  // ---- Zero-Cloud-Inference Mode (Section 4) ----
  const zeroCloudWord = "(?:zero[\\s-]+cloud(?:\\s+inference)?|offline[\\s-]+only|strict[\\s-]+local)(?:\\s+mode)?";
  if (new RegExp(`^(?:turn\\s+on|enable|start|activate|switch\\s+on|use)\\s+${zeroCloudWord}$|^${zeroCloudWord}\\s+on$`, "i").test(text)) {
    return { lane: "L0", kind: "run_mode", mode: "zero_cloud", on: true };
  }
  if (new RegExp(`^(?:turn\\s+off|disable|stop|deactivate|switch\\s+off|exit|leave)\\s+${zeroCloudWord}$|^${zeroCloudWord}\\s+off$`, "i").test(text)) {
    return { lane: "L0", kind: "run_mode", mode: "zero_cloud", on: false };
  }
  if (new RegExp(`^(?:is\\s+${zeroCloudWord}\\s+on|${zeroCloudWord}\\s+status)$`, "i").test(text)) {
    return { lane: "L0", kind: "run_mode", mode: "zero_cloud", on: null };
  }

  // ---- Turbo Decision ----
  const turboWord = "turbo(?:\\s+decision)?(?:\\s+mode)?";
  if (new RegExp(`^(?:turn\\s+on|enable|start|activate|switch\\s+on|use|go)\\s+${turboWord}$|^${turboWord}\\s+on$`, "i").test(text)) {
    return { lane: "L0", kind: "run_mode", mode: "turbo", on: true };
  }
  if (new RegExp(`^(?:turn\\s+off|disable|stop|deactivate|switch\\s+off)\\s+${turboWord}$|^${turboWord}\\s+off$`, "i").test(text)) {
    return { lane: "L0", kind: "run_mode", mode: "turbo", on: false };
  }
  if (new RegExp(`^(?:is\\s+${turboWord}\\s+on|${turboWord}\\s+status)$`, "i").test(text)) {
    return { lane: "L0", kind: "run_mode", mode: "turbo", on: null };
  }

  // ---- YOLO / Safety Mode ----
  m = /^(?:turn\s+on|enable|start|activate|switch\s+on|go|use)\s+yolo(?:\s+mode)?(?:\s+for\s+(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?|h|m))?$|^yolo(?:\s+mode)?\s+on(?:\s+for\s+(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?|h|m))?$/i.exec(text);
  if (m) {
    const minutes = parseDurationMinutes(m[1] || m[3], m[2] || m[4]);
    return { lane: "L0", kind: "run_mode", mode: "yolo", on: true, minutes };
  }
  if (/^(?:turn\s+off|disable|stop|deactivate|switch\s+off|exit|leave)\s+yolo(?:\s+mode)?$|^yolo(?:\s+mode)?\s+off$|^(?:turn\s+on\s+|enable\s+|go\s+back\s+to\s+|back\s+to\s+|switch\s+to\s+|use\s+)?safety\s+mode(?:\s+on)?$/i.test(text)) {
    return { lane: "L0", kind: "run_mode", mode: "yolo", on: false };
  }
  if (/^(?:is\s+yolo(?:\s+mode)?\s+on|yolo(?:\s+mode)?\s+status|which\s+mode\s+am\s+i\s+in|am\s+i\s+in\s+(?:yolo|safety)\s+mode)$/i.test(text)) {
    return { lane: "L0", kind: "run_mode", mode: "yolo", on: null };
  }

  // ---- Clean Page Reader ----
  if (
    /^(?:reader\s+mode|clean\s+read|read\s+(?:it\s+)?clean|(?:read|grab|get|pull|copy)\s+(?:the\s+)?(?:clean\s+)?(?:text|content|article)\s+(?:from|on|of)\s+(?:this|the)\s+(?:page|tab|site|article))$/i.test(text) ||
    /^(?:grab|get|pull)\s+(?:this|the)\s+(?:clean\s+)?(?:page|article|tab|webpage|web\s+page|site)(?:\s+(?:text|content))?$/i.test(text) ||
    /^read\s+(?:this|the)\s+(?:webpage|web\s+page|site|website)(?:\s+(?:text|content))?$/i.test(text)
  ) {
    return { lane: "L2", kind: "clean_read" };
  }

  // ---- Phone mirroring ----
  if (/^(?:mirror|show|cast|open|pull\s+up)\s+my\s+(?:android\s+|iphone\s+|mobile\s+)?phone(?:\s+screen)?$|^(?:mirror|cast)\s+my\s+(?:android|iphone)(?:\s+screen)?$/i.test(text)) {
    return { lane: "L0", kind: "open", target: "phone link", label: "Phone Link" };
  }

  return null;
}

module.exports = { classifyPowerUpCommand, parseDurationMinutes };
