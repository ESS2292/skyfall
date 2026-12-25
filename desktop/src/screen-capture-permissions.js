"use strict";

/**
 * Active Screen Capture Permission Controller for Skyfall Desktop (Electron 33+ / 45+).
 *
 * Grants active, automatic screen/video capture permissions ("display-capture",
 * "videoCapture", "window-management", "screen-wake-lock", and video-only "media")
 * plus Electron's setDisplayMediaRequestHandler so Skyfall never fails with
 * "Permission denied" on screen capture, while strictly denying all microphone /
 * speaker audio sessions so Antigravity owns 100% of voice I/O.
 */

const ALLOWED_VIDEO_PERMISSIONS = new Set([
  "display-capture",
  "videoCapture",
  "window-management",
  "window-placement",
  "screen-wake-lock",
]);

const BLOCKED_AUDIO_PERMISSIONS = new Set([
  "audioCapture",
  "speaker-selection",
]);

function requestsAudio(details) {
  if (!details || typeof details !== "object") return false;
  if (details.mediaType === "audio") return true;
  if (Array.isArray(details.mediaTypes) && details.mediaTypes.some((t) => t === "audio")) {
    return true;
  }
  return false;
}

function configureScreenCapturePermissions(targetSession, opts = {}) {
  if (!targetSession || typeof targetSession !== "object") return false;
  const getSources = typeof opts.getSources === "function" ? opts.getSources : null;
  const getActiveDisplayId = typeof opts.getActiveDisplayId === "function" ? opts.getActiveDisplayId : null;

  if (typeof targetSession.setPermissionCheckHandler === "function") {
    targetSession.setPermissionCheckHandler((_wc, permission, _origin, details) => {
      if (BLOCKED_AUDIO_PERMISSIONS.has(permission)) return false;
      if (requestsAudio(details)) return false;
      if (ALLOWED_VIDEO_PERMISSIONS.has(permission)) return true;
      if (permission === "media") return true;
      return false;
    });
  }

  if (typeof targetSession.setPermissionRequestHandler === "function") {
    targetSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
      if (BLOCKED_AUDIO_PERMISSIONS.has(permission) || requestsAudio(details)) {
        callback(false);
        return;
      }
      if (ALLOWED_VIDEO_PERMISSIONS.has(permission) || permission === "media") {
        callback(true);
        return;
      }
      callback(false);
    });
  }

  if (typeof targetSession.setDisplayMediaRequestHandler === "function" && getSources) {
    targetSession.setDisplayMediaRequestHandler(
      async (_request, callback) => {
        try {
          const sources = await getSources();
          if (!Array.isArray(sources) || sources.length === 0) {
            callback({});
            return;
          }
          const wantedId = getActiveDisplayId ? String(getActiveDisplayId() || "") : "";
          const match =
            (wantedId && sources.find((s) => s && String(s.display_id) === wantedId)) ||
            sources.find((s) => s && String(s.id || "").startsWith("screen:")) ||
            sources[0];
          // Grant video stream only (no audio stream -> zero audio contention).
          callback(match ? { video: match } : {});
        } catch {
          callback({});
        }
      },
      { useSystemPicker: false }
    );
  }

  return true;
}

module.exports = {
  configureScreenCapturePermissions,
};
