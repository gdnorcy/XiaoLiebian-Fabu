"use strict";
/**
 * 视频号登录成功后顺手抓平台真名（displayName）。
 *
 * 设计原则（失败面隔离）：
 *   1. 纯附加动作：抓不到绝不改变"登录成功"的结论，只在后台静默写
 *   2. 超时 3 秒：绝不让用户多等
 *   3. 只写 displayName 字段：不碰 accountName / accountKey / phone（身份字段）
 *   4. 幂等：名字没变就不写盘
 *
 * 调用方在两条登录成功路径上 fire-and-forget 调用，不 await。
 */
import electron from "electron";
const { BrowserWindow } = electron || {};
import { changeData } from "../../server/utils.js";
import { recordAccountKeyOf, buildAccountPartitionOf } from "../../../shared/accountIdentity.js";

/** 视频号创作者中心页面顶部账号名选择器（与采集脚本一致） */
const NICK_SELECTORS = [
  ".weui-desktop-account__nickname",
  ".account-nickname",
  ".user-name",
  ".nickname",
  ".wx-header__nickname",
  ".profile-name",
  ".account-name",
  ".weui-desktop__account-name",
  ".header-nickname",
  ".js_account_nickname",
  ".account__nickname",
  ".FinderNickname",
  ".finder-nickname",
];

/**
 * 在页面上下文执行的 DOM 抓名逻辑（字符串形式，puppeteer / Electron 通用）。
 * 注意：注入脚本里不能用闭包变量，选择器要作为参数传入。
 */
const DOM_GRAB_FN = (sels) => {
  try {
    for (const sel of sels) {
      const el = document.querySelector(sel);
      const v = el && el.textContent && el.textContent.trim();
      if (v) return v;
    }
    const t = String(document.title || "").trim();
    if (t && t.length <= 20 && !/助手|平台|管理|中心/.test(t)) return t;
  } catch (_) {}
  return "";
};

/**
 * 在 puppeteer 页面上下文抓昵称（纯 DOM 读取，零网络请求）。
 * @param {object} page puppeteer page
 * @returns {Promise<string>} 昵称或空串（失败一律空串）
 */
export async function grabNicknameFromPage(page) {
  if (!page || typeof page.evaluate !== "function") return "";
  try {
    const name = await Promise.race([
      page.evaluate(DOM_GRAB_FN, NICK_SELECTORS),
      new Promise((resolve) => setTimeout(() => resolve(""), 3000)),
    ]);
    return String(name || "").trim();
  } catch (_) {
    return "";
  }
}

/**
 * 在 Electron BrowserWindow 的 webContents 里抓昵称（内置登录窗用）。
 * @param {object} webContents Electron webContents
 * @returns {Promise<string>} 昵称或空串（失败一律空串）
 */
export async function grabNicknameFromWebContents(webContents) {
  if (!webContents || typeof webContents.executeJavaScript !== "function") return "";
  try {
    const name = await Promise.race([
      webContents.executeJavaScript(
        `(${DOM_GRAB_FN.toString()})(${JSON.stringify(NICK_SELECTORS)})`,
        true
      ),
      new Promise((resolve) => setTimeout(() => resolve(""), 3000)),
    ]);
    return String(name || "").trim();
  } catch (_) {
    return "";
  }
}

/**
 * 把昵称写入账号记录的 displayName（只写展示字段）。
 * @param {string} partition 账号 partition（用于定位记录）
 * @param {string} nickname 平台真名
 * @returns {number} 更新条数
 */
export function writeDisplayName(partition, nickname) {
  const name = String(nickname || "").trim();
  const part = String(partition || "").trim();
  if (!name || !part) return 0;

  let raw;
  try {
    const res = changeData({ fileName: "account", type: "get", item: { page: 1, pageSize: 9999 } });
    raw = (res && res.data) || {};
  } catch (_) {
    return 0;
  }

  let updated = 0;
  for (const dateKey of Object.keys(raw)) {
    for (const row of raw[dateKey] || []) {
      if (!row || !row.id) continue;
      // 用 partition 精确定位（登录成功时只有该账号的会话是新的）
      const rowPartition = buildAccountPartitionOf(row, row.pt);
      if (rowPartition !== part && recordAccountKeyOf(row) !== part) continue;
      if (String(row.displayName || "").trim() === name) continue;
      try {
        const r = changeData({
          fileName: "account",
          type: "update",
          item: { id: row.id, date: row.date || dateKey, displayName: name },
        });
        if (r && r.success !== false) updated++;
      } catch (_) {}
    }
  }
  // 写盘后通知界面重建路由/账号树，否则真名已落库但侧边栏要等下次刷新才显示。
  // 只发给主窗口（排除登录窗这类临时窗口），失败静默。
  if (updated) {
    try {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue;
        // 登录窗标题带 partition 前缀，跳过（避免自己刷自己）
        const t = String(win.getTitle() || "");
        if (t.includes("账号登录 ")) continue;
        win.webContents.send("display-name-updated", { partition: part, name });
      }
    } catch (_) {}
  }
  return updated;
}

/**
 * 登录成功后的完整动作：抓昵称 → 写 displayName（失败静默）。
 * fire-and-forget 调用，不 await。
 */
export function captureNicknameAfterLogin(page, partition) {
  grabNicknameFromPage(page)
    .then((name) => {
      if (!name) return;
      const n = writeDisplayName(partition, name);
      if (n) console.log(`[displayName] 已回填真名: ${name}`);
    })
    .catch(() => {});
}
