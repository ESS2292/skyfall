"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("skyfallBar", {
  getState: () => ipcRenderer.invoke("bar:get-state"),
  sendText: (text) => ipcRenderer.invoke("bar:send-text", String(text || "")),
  setMode: (mode) => ipcRenderer.invoke("bar:set-mode", String(mode || "")),
  stop: () => ipcRenderer.invoke("bar:stop"),
  showNumbers: () => ipcRenderer.invoke("bar:show-numbers"),
  runShowcaseDemo: () => ipcRenderer.invoke("bar:run-demo"),
  toggleLive: (on) => ipcRenderer.invoke("bar:toggle-live", Boolean(on)),
  speakReply: (text) => ipcRenderer.invoke("bar:speak-reply", String(text || "")),
  updateSettings: (patch) => ipcRenderer.invoke("bar:update-settings", patch),
  setApiKey: (provider, key) => ipcRenderer.invoke("bar:set-api-key", provider, String(key || "")),
  detectSubscriptions: () => ipcRenderer.invoke("bar:detect-subscriptions"),
  useSubscription: (opts) => ipcRenderer.invoke("bar:use-subscription", opts),
  signInSubscription: (planId) => ipcRenderer.invoke("bar:signin-subscription", String(planId || "")),
  reconnectBrain: () => ipcRenderer.invoke("bar:reconnect-brain"),
  discoverCdp: () => ipcRenderer.invoke("bar:discover-cdp"),
  launchCdpBrowser: (browser) => ipcRenderer.invoke("bar:launch-cdp", String(browser || "chrome")),
  inspectCdpTab: () => ipcRenderer.invoke("bar:inspect-cdp"),
  listWindows: () => ipcRenderer.invoke("bar:list-windows"),
  listWorkflows: () => ipcRenderer.invoke("bar:list-workflows"),
  saveWorkflow: (wf) => ipcRenderer.invoke("bar:save-workflow", wf),
  deleteWorkflow: (name) => ipcRenderer.invoke("bar:delete-workflow", String(name || "")),
  toggleRecording: (name) => ipcRenderer.invoke("bar:toggle-recording", name),
  getMetrics: () => ipcRenderer.invoke("bar:get-metrics"),
  checkOllama: () => ipcRenderer.invoke("bar:check-ollama"),
  resizeBar: (width, height) => ipcRenderer.send("bar:resize", { width, height }),
  hideBar: () => ipcRenderer.send("bar:hide"),
  getDesktopSource: () => ipcRenderer.invoke("bar:get-desktop-source"),
  sendCapturedFrame: (jpegArrayBuf, meta) => ipcRenderer.send("capture:frame", jpegArrayBuf, meta),
  sendAudioChunk: (pcmArrayBuf) => ipcRenderer.send("voice:chunk", pcmArrayBuf),
  endAudio: () => ipcRenderer.send("voice:end"),
  onEvent: (cb) => {
    const listener = (_ev, payload) => cb(payload);
    ipcRenderer.on("bar:event", listener);
    return () => ipcRenderer.removeListener("bar:event", listener);
  },
  onVoiceOut: (cb) => {
    const listener = (_ev, pcmBuf) => cb(pcmBuf);
    ipcRenderer.on("voice:out", listener);
    return () => ipcRenderer.removeListener("voice:out", listener);
  },
});
