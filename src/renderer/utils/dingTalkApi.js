"use strict";
/** 钉钉通知设置：渲染层 → 主进程 IPC */
import { ipcRenderer } from "electron";

export function getDingConfig() {
  return ipcRenderer.invoke("ding:get-config");
}

export function saveDingConfig(config) {
  return ipcRenderer.invoke("ding:save-config", config);
}

export function testDingNotify(config) {
  return ipcRenderer.invoke("ding:test", config);
}
