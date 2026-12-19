"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("skyfallApproval", {
  decide: (confirmId, approved) => ipcRenderer.invoke("approval:decide", String(confirmId), Boolean(approved)),
  onPrompt: (cb) => {
    const listener = (_ev, payload) => cb(payload);
    ipcRenderer.on("approval:prompt", listener);
    return () => ipcRenderer.removeListener("approval:prompt", listener);
  },
});
