"use strict";

/**
 * 视频号保活开关的 IPC。
 *
 * 保存后立即生效，不需要重启：开启则 startSphKeepAlive()（内部幂等，
 * 重复调用不会叠加定时器），关闭则 stopSphKeepAlive()。
 *
 * 与钉钉 IPC 一样校验来源，只允许本应用页面调用：
 * 应用会打开外部站点（平台后台、发布页），不能让那些页面碰到主进程能力。
 */

import { ipcMain } from "electron";
import {
  readKeepAliveSettings,
  writeKeepAliveSettings,
} from "./keepAliveSettings.js";
import { startSphKeepAlive, stopSphKeepAlive } from "./sphKeepAlive.js";

function isLocalSender(event) {
  try {
    const u = new URL(
      String((event && event.senderFrame && event.senderFrame.url) || "")
    );
    return (
      (u.protocol === "file:" && !u.hostname) ||
      (["http:", "https:"].includes(u.protocol) &&
        ["localhost", "127.0.0.1"].includes(u.hostname))
    );
  } catch (_) {
    return false;
  }
}

const wrap = (fn) => async (event, ...args) => {
  if (!isLocalSender(event)) return { ok: false, error: "不允许外部页面访问该设置" };
  try {
    return await fn(...args);
  } catch (e) {
    return { ok: false, error: (e && e.message) || "操作失败" };
  }
};

export function registerKeepAliveIpc() {
  ipcMain.handle(
    "keepalive:get-config",
    wrap(() => ({ ok: true, data: readKeepAliveSettings() }))
  );

  ipcMain.handle(
    "keepalive:save-config",
    wrap((input) => {
      const enabled = Boolean(input && input.enabled);
      const res = writeKeepAliveSettings({ enabled });
      if (!res.ok) return res;
      // 立即生效
      if (enabled) startSphKeepAlive();
      else stopSphKeepAlive();
      return { ok: true, data: res.data };
    })
  );
}
