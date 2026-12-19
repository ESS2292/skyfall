"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("skyfallOverlay", {
  onCommand: (cb) => {
    const listener = (_ev, payload) => cb(payload);
    ipcRenderer.on("overlay:cmd", listener);
    return () => ipcRenderer.removeListener("overlay:cmd", listener);
  },
});
