/**
 * 视频号保活开关的渲染层封装。
 * 主进程侧见 src/main/services/keepAliveSettingsIpc.js。
 */
const { ipcRenderer } = require("electron");

export function getKeepAliveConfig() {
  return ipcRenderer.invoke("keepalive:get-config");
}

export function saveKeepAliveConfig(config) {
  return ipcRenderer.invoke("keepalive:save-config", config);
}
