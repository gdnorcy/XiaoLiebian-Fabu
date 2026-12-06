"use strict";

/**
 * 钉钉通知单例 + IPC 注册。
 * 各业务模块（发布/采集/登录）通过 sendDingNotify(event, data) 发通知，
 * 通知失败一律静默，绝不影响主流程。
 */
import { ipcMain } from "electron";
import path from "path";
import { app } from "electron";
import { createDingNotifier } from "./dingTalkNotifier.js";
import { validateWebhook, APP_NAME } from "../../shared/dingTalk.js";

let notifier = null;
let safeStorageRef = null;

function getNotifier() {
  if (!notifier) {
    notifier = createDingNotifier({
      filePath: path.join(app.getPath("userData"), "dingtalk-settings.json"),
      safeStorage: safeStorageRef,
    });
  }
  return notifier;
}

/** 业务侧调用：发通知（失败静默，返回 {ok}） */
export function sendDingNotify(event, data) {
  try {
    return getNotifier().notify(event, data);
  } catch (_) {
    return Promise.resolve({ ok: false });
  }
}

/** 注册钉钉 IPC（仅本应用页面可调用，校验 sender 与 AI IPC 一致） */
export function registerDingTalkIpc(safeStorage) {
  safeStorageRef = safeStorage || null;

  const isLocal = (event) => {
    try {
      const u = new URL(String((event && event.senderFrame && event.senderFrame.url) || ""));
      return (
        (u.protocol === "file:" && !u.hostname) ||
        (["http:", "https:"].includes(u.protocol) && ["localhost", "127.0.0.1"].includes(u.hostname))
      );
    } catch (_) {
      return false;
    }
  };
  const wrap = (fn) => async (event, ...args) => {
    if (!isLocal(event)) return { ok: false, error: "不允许外部页面访问钉钉设置" };
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "操作失败" };
    }
  };

  ipcMain.handle("ding:get-config", wrap(() => getNotifier().getConfig()));

  ipcMain.handle("ding:save-config", wrap((input) => {
    const webhook = String((input && input.webhook) || "").trim();
    const secret = String((input && input.secret) || "").trim();
    // 打码值（含 ***）是回显，不校验；空串表示清空
    if (webhook && !webhook.includes("***")) {
      const err = validateWebhook(webhook);
      if (err) return { error: err };
    }
    if (secret && !secret.includes("***") && !secret.startsWith("SEC")) {
      return { ok: false, error: "加签密钥应以 SEC 开头" };
    }
    return getNotifier().saveConfig(input || {});
  }));

  ipcMain.handle("ding:test", wrap(async (input) => {
    const n = getNotifier();
    // 界面测试时若填了新地址（非打码回显），先校验并保存，再发测试消息
    const raw = String((input && input.webhook) || "").trim();
    if (raw && !raw.includes("***")) {
      const err = validateWebhook(raw);
      if (err) return { ok: false, error: err };
      n.saveConfig({
        enabled: true,
        webhook: raw,
        events: (input && input.events) || undefined,
      });
    }
    return n.notify(
      "test",
      {
        appName: APP_NAME,
        time: new Date().toLocaleString("zh-CN", { hour12: false }),
      },
      { force: true }
    );
  }));
}
