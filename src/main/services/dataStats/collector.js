"use strict";

/**
 * 采集执行器：为单个「分组 × 平台」账号开隐藏窗口，复用其 session 登录态，
 * 在平台落地页上下文执行适配器脚本，返回归一化数据。
 */

const path = require("path");
const fs = require("fs");
const { BrowserWindow, app } = require("electron");
const { ADAPTERS } = require("./adapters");
const { PRELOAD_SOURCE } = require("./preloadSource");
const douyinCli = require("./douyinCli");
const store = require("./store");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * preload 文件必须是磁盘真实文件，且不能依赖源码目录
 * （webpack 打包后 __dirname 指向 dist，源码旁的文件不存在，preload 会静默失败）。
 * 每次采集前把内嵌源码写入 userData，路径稳定且随版本更新。
 */
function ensureSnifferPreloadPath() {
  const file = path.join(
    app.getPath("userData"),
    "data-stats",
    "preload-sniffer.js"
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, PRELOAD_SOURCE);
  return file;
}

/**
 * @param {object} opts
 * @param {string} opts.partition  例如 persist:123抖音
 * @param {string} opts.platform   平台中文名（ADAPTERS 键）
 * @param {string} [opts.group]    分组名（CLI 通道保留历史 play 值用）
 * @param {string} [opts.accountKey] 账号标识（同上）
 * @param {number} [opts.timeoutMs] 单账号总超时
 * @returns {Promise<{overview, fansHistory, works, collectedAt}>}
 */
async function collectAccount({ partition, platform, group, accountKey, timeoutMs = 120000 }) {
  const adapter = ADAPTERS[platform];
  if (!adapter) throw new Error(`暂不支持的平台：${platform}`);

  // backgroundThrottling:false 关键：隐藏窗口默认会被节流（定时器/网络挂起），
  // 会导致页面迟迟不发出列表请求（快手就曾因此嗅探超时）
  const webPreferences = { partition, backgroundThrottling: false };
  if (adapter.sniffer) {
    // 嗅探模式：preload 在页面脚本之前注入 fetch/XHR hook，
    // 页面自己发出的请求（含签名）响应体存入 window.__mmSniffed
    webPreferences.preload = ensureSnifferPreloadPath();
    webPreferences.contextIsolation = false;
  }

  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences,
  });

  try {
    if (adapter.userAgent) win.webContents.setUserAgent(adapter.userAgent);
    win.webContents.on("render-process-gone", () => {
      /* 窗口崩溃由超时兜底 */
    });

    // 签名嗅探（如快手 __NS_sig3）：页面自身请求带出的签名，捕获后注入页面复用
    let capturedSig3 = "";
    if (adapter.capturePattern) {
      win.webContents.session.webRequest.onBeforeRequest(
        (details, callback) => {
          if (!capturedSig3) {
            const m = details.url.match(adapter.capturePattern);
            if (m) capturedSig3 = m[1];
          }
          callback({});
        }
      );
    }

    await Promise.race([
      win.loadURL(adapter.landingPage),
      sleep(30000).then(() => {
        throw new Error("落地页加载超时");
      }),
    ]);

    // 登录态检测：被重定向到登录页则直接判定未登录
    const finalUrl = win.webContents.getURL();
    if (adapter.loginUrlPattern && adapter.loginUrlPattern.test(finalUrl)) {
      const err = new Error("登录态已失效，请先在「媒体平台管理」重新登录");
      err.code = "NOT_LOGGED_IN";
      throw err;
    }

    await sleep(adapter.settleMs || 5000); // 等平台 SDK 初始化

    // 注入嗅探到的签名（页面脚本里以 window.__mmSig3 使用）
    if (adapter.capturePattern) {
      if (!capturedSig3) {
        throw new Error("未能从页面请求中捕获接口签名（页面可能未自动加载列表）");
      }
      console.log(
        `[dataStats] 捕获到签名：${capturedSig3.slice(0, 16)}…（共 ${capturedSig3.length} 位）`
      );
      await win.webContents.executeJavaScript(
        `window.__mmSig3 = ${JSON.stringify(capturedSig3)}; true`
      );
    }

    // 双通道：抖音官方 CLI（douyin-open-cli）已登录时，作品列表走官方授权接口，
    // 页面窗口只跑轻量粉丝脚本（CLI 未开放粉丝数据）；CLI 不可用则回退全量页面抓取
    let cliWorks = null;
    let cliNickname = "";
    if (adapter.cliWorks && douyinCli.isLoggedIn()) {
      try {
        const cliResult = douyinCli.fetchWorksViaCli();
        cliWorks = cliResult.works;
        cliNickname = cliResult.nickname || "";
        console.log(`[dataStats] 抖音作品列表走官方 CLI：${cliWorks.length} 条`);
        // 官方接口未开放播放量（play=0）：保留上次页面采集的 play 值，避免被 0 覆盖
        try {
          const existing = store.readWorks(group, platform, accountKey);
          const playById = new Map(
            (existing.works || []).map((w) => [String(w.workId), w.play])
          );
          for (const w of cliWorks) {
            if (!w.play && playById.has(String(w.workId))) {
              w.play = playById.get(String(w.workId));
            }
          }
        } catch (_) {
          /* 无历史数据时不处理 */
        }
      } catch (e) {
        console.warn("[dataStats] 官方 CLI 采集失败，回退页面抓取：", e && e.message);
        cliWorks = null;
      }
    }

    const result = await Promise.race([
      win.webContents.executeJavaScript(
        adapter.cliWorks && cliWorks ? adapter.fansScript() : adapter.collectScript(),
        true
      ),
      sleep(timeoutMs).then(() => {
        throw new Error("采集执行超时");
      }),
    ]);

    if (!result || typeof result !== "object") {
      throw new Error("采集脚本未返回有效数据");
    }
    // 页面通道（视频号等）：顺手从页面 DOM 抓账号昵称（创作者中心头部展示），
    // 抓不到为空——昵称同步是附带能力，不影响主流程
    let pageNickname = result.nickname || "";
    if (!pageNickname && !adapter.cliWorks) {
      try {
        pageNickname = await Promise.race([
          win.webContents.executeJavaScript(
            `(function(){
              var sels = ['.weui-desktop-account__nickname','.account-nickname',
                '.user-name','.nickname','.wx-header__nickname','.profile-name'];
              for (var i=0;i<sels.length;i++){
                var el = document.querySelector(sels[i]);
                if (el && el.textContent && el.textContent.trim()) return el.textContent.trim();
              }
              return '';
            })()`,
            true
          ),
          sleep(3000).then(() => ""),
        ]);
      } catch (_) {
        pageNickname = "";
      }
    }
    return {
      overview: result.overview || {},
      fansHistory: Array.isArray(result.fansHistory) ? result.fansHistory : [],
      works: cliWorks || (Array.isArray(result.works) ? result.works : []),
      nickname: cliNickname || pageNickname || "",
      warning:
        adapter.cliWorks && cliWorks && result.warning
          ? "粉丝趋势走页面接口（官方 CLI 未开放粉丝数据）"
          : typeof result.warning === "string"
            ? result.warning
            : "",
      collectedAt: Date.now(),
    };
  } finally {
    try {
      win.destroy();
    } catch (_) {
      /* ignore */
    }
  }
}

module.exports = { collectAccount };
