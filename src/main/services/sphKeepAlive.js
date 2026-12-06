"use strict";

import fs from "fs";
import path from "path";
import { app, BrowserWindow } from "electron";
import { listAllAccountRecords } from "./accountLookup.js";
import { probeSphSession } from "./sphAuthProbe.js";
import {
  buildAccountPartitionOf,
  recordAccountNameOf,
} from "../../shared/accountIdentity.js";
import { isSphLoginUrl } from "../../shared/loginState.js";
import { sendDingNotify } from "./dingTalkService.js";
import { applyKeepAliveResult } from "../../shared/sphKeepAliveState.js";

/**
 * 视频号登录保活。
 *
 * 背景：视频号 sessionid 不按时间过期，服务端可以随时作废（errCode 300334），
 * 其中「长期未用」是很常见的一种。定时打开一次创作者中心后台，让会话保持活跃，
 * 能显著降低被动失效的概率；同时顺带体检，掉线立即通知。
 *
 * 设计要点：
 *   - 隐藏窗口（show:false）：不打扰用户
 *   - backgroundThrottling:false：隐藏窗口默认被节流，页面可能迟迟不发起请求
 *   - 串行 + 间隔：避免多账号并发请求触发风控
 *   - 只有状态「发生变化」才通知，避免每小时刷屏
 *   - 网络异常/超时视为「未知」，不改状态、不误报掉线
 *   - 状态落盘（userData/sph-keepalive-state.json），重启后能续上保持时长
 */

const SPH_PLATFORM = "视频号";
const SPH_HOME = "https://channels.weixin.qq.com/platform";
const LOAD_TIMEOUT_MS = 25000;
const ACCOUNT_GAP_MS = 3000;
const DEFAULT_INTERVAL_MIN = 60;

let timer = null;
let running = false;

function stateFile() {
  return path.join(app.getPath("userData"), "sph-keepalive-state.json");
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), "utf8")) || {};
  } catch (_) {
    return {};
  }
}

function writeState(state) {
  try {
    fs.writeFileSync(stateFile(), JSON.stringify(state, null, 2), { mode: 0o600 });
  } catch (e) {
    console.warn("[sphKeepAlive] 状态落盘失败:", e && e.message);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));



/** 打开后台首页让会话活跃，然后探测真实登录态 */
async function keepAliveOne(record) {
  const partition = buildAccountPartitionOf(record, record.pt);
  const name = recordAccountNameOf(record) || record.accountKey || "";
  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 800,
    webPreferences: { partition, backgroundThrottling: false },
  });

  try {
    // 加载后台首页：既保活，也顺便看会不会被踢到登录页
    const loaded = await Promise.race([
      win.loadURL(SPH_HOME).then(() => true),
      sleep(LOAD_TIMEOUT_MS).then(() => false),
    ]).catch(() => false);
    if (!loaded) {
      return { name, partition, status: "unknown", reason: "页面加载超时" };
    }

    // 快速判据：被重定向到登录页
    let currentUrl = "";
    try {
      currentUrl = String(win.webContents.getURL() || "");
    } catch (_) {}
    if (isSphLoginUrl(currentUrl)) {
      return { name, partition, status: "out", reason: "后台跳转到登录页", errCode: null };
    }

    // 准确判据：调鉴权接口看 errCode（300330/300334 = 会话作废）
    const probe = await probeSphSession(partition).catch(() => null);
    if (probe && probe.loggedIn === false) {
      return {
        name,
        partition,
        status: "out",
        reason: probe.reason || "会话已失效",
        errCode: probe.errCode != null ? probe.errCode : null,
      };
    }
    if (!probe || probe.ok === false) {
      // 接口判不了（改版/未知码/网络抖动）时，用页面文案兜底：
      // 登录页会出现「扫码登录」+「验证码登录|密码登录」的组合。
      const looksLoggedOut = await looksLikeLoginPage(win.webContents);
      if (looksLoggedOut) {
        return {
          name,
          partition,
          status: "out",
          reason: "页面显示登录表单（会话已失效）",
          errCode: null,
        };
      }
      return { name, partition, status: "unknown", reason: (probe && probe.reason) || "探测失败" };
    }
    return { name, partition, status: "ok", reason: "" };
  } finally {
    try {
      win.destroy();
    } catch (_) {}
  }
}

/** 页面文案判定：同时出现「扫码登录」与「验证码登录/密码登录」视为未登录 */
async function looksLikeLoginPage(webContents) {
  try {
    const v = await Promise.race([
      webContents.executeJavaScript(
        `(() => {
          try {
            const t = String((document.body && document.body.innerText) || "");
            return /扫码登录/.test(t) && /验证码登录|密码登录/.test(t);
          } catch (_) { return false; }
        })()`,
        true
      ),
      sleep(3000).then(() => false),
    ]);
    return Boolean(v);
  } catch (_) {
    return false;
  }
}

/**
 * 跑一轮保活。返回本轮结果数组（供测试/调试）。
 * @param {{notify?: boolean}} options notify=false 时不发钉钉（默认发）
 */
export async function runKeepAliveRound({ notify = true } = {}) {
  if (running) return [];
  running = true;
  const results = [];
  try {
    const accounts = listAllAccountRecords().filter((r) => r && r.pt === SPH_PLATFORM);
    if (!accounts.length) return results;

    const state = readState();
    for (let i = 0; i < accounts.length; i++) {
      const rec = accounts[i];
      let r;
      try {
        r = await keepAliveOne(rec);
      } catch (e) {
        r = {
          name: recordAccountNameOf(rec) || rec.accountKey || "",
          partition: buildAccountPartitionOf(rec, rec.pt),
          status: "unknown",
          reason: (e && e.message) || "执行异常",
        };
      }
      results.push(r);

      const key = r.partition;
      const applied = applyKeepAliveResult(state[key], r, Date.now());
      state[key] = applied.next;

      if (applied.shouldNotify) {
        if (notify) {
          sendDingNotify("login", {
            platform: SPH_PLATFORM,
            account: r.name,
            reason: applied.keptHours
              ? `${r.reason}（这次保持了 ${applied.keptHours} 小时）`
              : r.reason,
          });
        }
        console.log(
          `[sphKeepAlive] ${r.name} 掉线：${r.reason}${applied.keptHours ? `（保持 ${applied.keptHours} 小时）` : ""}`
        );
      }

      if (i < accounts.length - 1) await sleep(ACCOUNT_GAP_MS);
    }
    writeState(state);
  } finally {
    running = false;
  }
  return results;
}

/** 启动定时保活（重复调用不会叠加） */
export function startSphKeepAlive(intervalMinutes = DEFAULT_INTERVAL_MIN) {
  if (timer) return;
  const interval = Math.max(5, Number(intervalMinutes) || DEFAULT_INTERVAL_MIN) * 60e3;
  // 启动后延迟 2 分钟跑首轮，避开应用刚启动时的登录态探测
  setTimeout(() => {
    runKeepAliveRound().catch((e) => console.warn("[sphKeepAlive] 首轮失败:", e && e.message));
  }, 2 * 60e3);
  timer = setInterval(() => {
    runKeepAliveRound().catch((e) => console.warn("[sphKeepAlive] 定时失败:", e && e.message));
  }, interval);
  // 不阻止进程退出
  if (timer.unref) timer.unref();
  console.log(`[sphKeepAlive] 已启动，每 ${interval / 60e3} 分钟一轮`);
}

export function stopSphKeepAlive() {
  if (timer) {
    clearInterval(timer);
    timer = null;
    console.log("[sphKeepAlive] 已停止");
  }
}

/** 读当前保活状态（供界面展示） */
export function getKeepAliveState() {
  return readState();
}
