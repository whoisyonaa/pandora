"use strict";
const { contextBridge, ipcRenderer } = require("electron");

const versionArg = (process.argv || []).find((a) => a.startsWith("--pandora-version="));
const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld("pandora", {
  version: versionArg ? versionArg.slice("--pandora-version=".length) : "1.1.0",
  vault: {
    read: () => invoke("vault:read"),
    write: (text, preserveCurrent, expected) => invoke("vault:write", text, preserveCurrent === true, expected),
    backups: () => invoke("vault:backups"),
    readBackup: (name) => invoke("vault:readBackup", name),
  },
  legacy: {
    read: () => invoke("legacy:read"),
    clear: (digest) => invoke("legacy:clear", digest),
  },
  unlock: {
    status: () => invoke("unlock:status"),
    enrollPin: (key, keyId, pin) => invoke("unlock:enrollPin", key, keyId, pin),
    unlockPin: (pin) => invoke("unlock:unlockPin", pin),
    enrollBiometric: (key, keyId) => invoke("unlock:enrollBiometric", key, keyId),
    unlockBiometric: () => invoke("unlock:unlockBiometric"),
    disableBiometric: () => invoke("unlock:disableBiometric"),
    clear: () => invoke("unlock:clear"),
  },
  fetchIcon: (host) => invoke("favicon:get", host),
  http: (request) => invoke("http:request", request),
  copySecret: (text, seconds) => invoke("copySecret", text, seconds),
  setScreenProtection: (enabled) => invoke("setScreenProtection", enabled),
  chooseExport: (name) => invoke("export:choose", name),
  finishExport: (ticket, text) => invoke("export:finish", ticket, text),
  openExternal: (url) => invoke("openExternal", url),
  onSystemLock: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("system:lock", listener);
    return () => ipcRenderer.removeListener("system:lock", listener);
  },
  setTitleBarTheme: (theme) => ipcRenderer.send("setTitleBarTheme", theme),
});
