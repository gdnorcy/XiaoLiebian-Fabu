"use strict";

import {
  grabNicknameFromWebContents,
  writeDisplayName,
} from "./cliLogin/sphNicknameCapture.js";

const accountLoginWindows = new Map();

/** 视频号创作者中心域名（登录成功后会跳到这里，非 login 页） */
const SPH_ORIGIN = "https://channels.weixin.qq.com";

function isWindowAlive(win) {
  return win && (!win.isDestroyed || !win.isDestroyed());
}

export function registerAccountLoginWindow(win, partition) {
  if (!win || !partition) return;
  accountLoginWindows.set(partition, win);
  win._mmAccountLoginPartition = partition;
  if (typeof win.on === "function") {
    win.on("closed", () => {
      if (accountLoginWindows.get(partition) === win) {
        accountLoginWindows.delete(partition);
      }
    });
  }

  // 登录窗每次页面加载完成后：视频号 → 顺手抓一次平台真名写 displayName。
  // 这是内置登录窗唯一的"登录成功可观测时点"（扫码后页面跳到创作者中心主页）。
  // 失败完全静默、不影响登录；只抓一次，不再重复。
  if (win.webContents && typeof win.webContents.on === "function") {
    let captured = false;
    let grabbing = false;
    let timer = null;

    const tryCapture = () => {
      if (captured || grabbing) return;
      if (!isWindowAlive(win)) {
        if (timer) clearInterval(timer);
        return;
      }
      let url = "";
      try {
        url = String(win.webContents.getURL() || "");
      } catch (_) {
        return;
      }
      // 只处理视频号创作者中心主页（排除 login 页）
      if (!url.startsWith(SPH_ORIGIN) || /\/login/.test(url)) return;
      grabbing = true;
      grabNicknameFromWebContents(win.webContents)
        .then((name) => {
          // 只有真抓到名字才算完成；未登录时主页可能没有昵称 DOM，
          // 保持未锁定，等扫码后页面变化再重试
          if (!name) {
            grabbing = false;
            console.log("[displayName] 登录窗未抓到昵称（选择器未命中/页面未就绪），等待下次重试");
            return;
          }
          const n = writeDisplayName(partition, name);
          if (n) {
            captured = true;
            if (timer) clearInterval(timer);
            console.log(`[displayName] 登录窗回填真名: ${name}`);
          } else {
            // 抓到了但写入失败（partition 未匹配 / 记录未落盘）：不锁定，继续重试
            grabbing = false;
            console.warn("[displayName] 抓到昵称但写入失败，继续重试:", partition);
          }
        })
        .catch(() => {
          grabbing = false;
        });
    };

    // 页面加载完成立即试一次
    win.webContents.on("did-finish-load", tryCapture);
    // SPA 内部跳转不触发 did-finish-load，用低频轮询兜底（2秒一次，抓到即停）
    timer = setInterval(tryCapture, 2000);
    // 窗口关掉时清定时器
    win.on("closed", () => {
      if (timer) clearInterval(timer);
    });
  }
}

export function getAccountLoginWindowByPartition(partition) {
  const win = accountLoginWindows.get(partition);
  if (isWindowAlive(win)) return win;
  accountLoginWindows.delete(partition);
  return null;
}

export function closeOtherAccountLoginWindows(partition) {
  for (const [currentPartition, win] of accountLoginWindows.entries()) {
    if (!isWindowAlive(win)) {
      accountLoginWindows.delete(currentPartition);
      continue;
    }
    if (currentPartition === partition) continue;
    try {
      win.close();
    } catch (_) {
      /* ignore */
    }
  }
}

export function destroyAccountLoginWindows() {
  for (const [partition, win] of accountLoginWindows.entries()) {
    if (!isWindowAlive(win)) {
      accountLoginWindows.delete(partition);
      continue;
    }
    try {
      win.destroy();
    } catch (_) {
      /* ignore */
    }
  }
  accountLoginWindows.clear();
}
