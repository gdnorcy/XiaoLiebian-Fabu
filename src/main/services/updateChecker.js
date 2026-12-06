"use strict";

// 应用更新检查 / 下载的公共实现。
//
// ⚠️ 开发阶段这里刻意放着两条互不相干的数据源，对外发版前必须拆开：
//
//   1. 自有仓库（GitHub gdnorcy/XiaoLiebian-Fabu）—— 给终端客户用
//      判断「晓裂变有没有新版」，由 checkForUpdate() / downloadLatestUpdate() 提供，
//      结果会进入用户可见的界面。
//
//   2. 上游仓库（Gitee gzlingyi_0/pubtw）—— 只给我们自己用
//      提醒「该合并上游了」，由 checkUpstreamUpdate() 提供，结果只推钉钉群，
//      不进任何用户可见界面。
//
// TODO(对外发版前必须做)：把第 2 部分整体搬到 scripts/check-upstream.js，
// 从客户端彻底移除。原因：客户机器每次启动都会请求上游仓库地址，抓包 / 代理日志 /
// 报错堆栈里都能看到上游身份，且这条通知对客户没有任何意义。

const https = require("https");
const pkg = require("../../../package.json");
// 对外版本号，客户看到的就是它
const version = pkg.version;
// 我们当前基于的上游版本。上游检查拿它做比较基准——不能用 version，
// 否则 1.0.0 vs 0.15.x 永远比较不出「上游有没有新版本」。
const upstreamBase = pkg.upstreamBase || "";

import { app as electronApp } from "electron";
import downloadFile from "./downloadFile";
import { pickReleaseInstaller } from "./pickReleaseInstaller";

// 两个数据源。Gitee v5 与 GitHub 的 Release 字段同名同结构
// （tag_name / name / body / html_url / assets[].browser_download_url），
// 所以下面共用一套解析逻辑。
const OWN_SOURCE = {
  key: "own",
  label: "自有仓库",
  hostname: "api.github.com",
  latestPath: "/repos/gdnorcy/XiaoLiebian-Fabu/releases/latest",
  listPath: "/repos/gdnorcy/XiaoLiebian-Fabu/releases?per_page=20",
};

const UPSTREAM_SOURCE = {
  key: "upstream",
  label: "上游仓库",
  hostname: "gitee.com",
  latestPath: "/api/v5/repos/gzlingyi_0/pubtw/releases/latest",
  listPath:
    "/api/v5/repos/gzlingyi_0/pubtw/releases?page=1&per_page=20&direction=desc",
  // Gitee v5 的 release 对象没有 html_url 字段，得自己拼发布页地址，
  // 否则钉钉消息里的「查看发布页」永远是空链接。
  tagUrlBase: "https://gitee.com/gzlingyi_0/pubtw/releases",
};

function requestJson(source, path, fallback) {
  return new Promise((resolve) => {
    const options = {
      hostname: source.hostname,
      path,
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        // GitHub API 缺 User-Agent 会直接 403；Gitee 不校验，带上也无害
        "User-Agent": "XiaoLiebian-Fabu",
        Accept: "application/vnd.github+json",
      },
    };

    const req = https.request(options, (res) => {
      let data = "";

      res.on("data", (chunk) => {
        data += chunk;
      });

      res.on("end", () => {
        if (res.statusCode !== 200) {
          console.warn(
            `${source.label} API ${path} 返回 ${res.statusCode}，跳过解析`
          );
          resolve(fallback);
          return;
        }
        try {
          resolve(JSON.parse(data));
        } catch (error) {
          console.warn(`${source.label} 响应非 JSON，跳过:`, data.slice(0, 80));
          resolve(fallback);
        }
      });
    });

    req.on("error", (error) => {
      console.error(`Error fetching ${source.label} releases:`, error);
      resolve(fallback);
    });

    req.end();
  });
}

// 每个数据源各缓存 1 小时，避免重复调用被限流（GitHub 匿名 60 次/小时/IP）
const _cache = new Map();
const RELEASE_CACHE_TTL_MS = 60 * 60 * 1000;

async function getLatestRelease(source) {
  const hit = _cache.get(source.key);
  if (hit && Date.now() - hit.at < RELEASE_CACHE_TTL_MS) {
    return hit.data;
  }

  const latest = await requestJson(source, source.latestPath, null);
  if (latest && latest.id) {
    _cache.set(source.key, { data: latest, at: Date.now() });
    return latest;
  }

  // /releases/latest 取不到（例如全部是预发布）时退回列表第一条
  const list = await requestJson(source, source.listPath, []);
  const result = Array.isArray(list) && list.length > 0 ? list[0] : null;
  if (result) {
    _cache.set(source.key, { data: result, at: Date.now() });
  }
  return result;
}

/** 解析 v0.9.7 / 0.9.7 为可比较的数字（按段比较，避免 0.9.10 与 parseInt 拼接错误） */
function compareSemver(remoteRaw, localRaw) {
  const norm = (s) =>
    String(s || "")
      .replace(/^v/i, "")
      .trim()
      .split(".")
      .map((x) => parseInt(x, 10) || 0);
  const a = norm(remoteRaw);
  const b = norm(localRaw);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const da = a[i] || 0;
    const db = b[i] || 0;
    if (da !== db) {
      return da > db ? 1 : -1;
    }
  }
  return 0;
}

/**
 * 把一条 Release 归一化成统一结构。
 * requireInstaller=true 时，只有「有本平台安装包且版本更高」才算有新版本；
 * 上游监控用 false——只要 tag 更高就该提醒，不管它传没传安装包。
 */
function buildResult(lastData, baseline, { requireInstaller = true, urlBase = "" } = {}) {
  const remoteVer =
    (lastData.tag_name && String(lastData.tag_name).replace(/^v/i, "")) ||
    (lastData.name && String(lastData.name).replace(/^v/i, ""));
  const cmp = compareSemver(remoteVer, baseline);

  const installer = pickReleaseInstaller(lastData.assets || [], {
    translated: Boolean(electronApp.runningUnderARM64Translation),
  });
  const downloadURL = (installer && installer.browser_download_url) || "";
  // Gitee 不返回 html_url，用 tagUrlBase 自己拼；GitHub 直接用返回值
  const releaseUrl =
    lastData.html_url ||
    (urlBase && remoteVer ? `${urlBase}/tag/v${remoteVer}` : "");

  return {
    hasUpdate: requireInstaller ? Boolean(downloadURL && cmp > 0) : cmp > 0,
    currentVersion: baseline,
    latestVersion: remoteVer || "",
    releaseName: lastData.name || lastData.tag_name || "",
    releaseBody: lastData.body || "",
    // 发布页地址：只用于通知里给人点，不参与下载判断
    releaseUrl,
    downloadURL,
  };
}

/**
 * 检查「我们自己」有没有新版本。客户端用，结果可进用户界面。
 * 只做检测、不自动开始下载；是否下载由调用方通过 downloadLatestUpdate 触发。
 */
async function checkForUpdate() {
  const lastData = await getLatestRelease(OWN_SOURCE);
  if (!lastData) {
    return { hasUpdate: false, currentVersion: version };
  }
  return buildResult(lastData, version, { requireInstaller: true });
}

/**
 * 检查「上游」有没有新版本。只推钉钉，不进客户端界面。
 * 比较基准是 upstreamBase，不是 version。
 */
async function checkUpstreamUpdate() {
  if (!upstreamBase) {
    console.warn("[update] package.json 未配置 upstreamBase，跳上游检查");
    return { hasUpdate: false, currentVersion: "", upstreamBase: "" };
  }
  const lastData = await getLatestRelease(UPSTREAM_SOURCE);
  if (!lastData) {
    return { hasUpdate: false, currentVersion: upstreamBase, upstreamBase };
  }
  return {
    ...buildResult(lastData, upstreamBase, {
      requireInstaller: false,
      urlBase: UPSTREAM_SOURCE.tagUrlBase,
    }),
    upstreamBase,
  };
}

/**
 * 下载最新版安装包（永远从自有仓库取）。
 * 下载地址不信任调用方传参，由主进程重新解析一次 Release（1 小时缓存），避免被篡改。
 * 进度通过窗口 webContents 的 download-progress / download-done 等事件推送。
 */
async function downloadLatestUpdate(win) {
  try {
    const lastData = await getLatestRelease(OWN_SOURCE);
    if (!lastData) {
      return { ok: false, message: "未获取到版本信息，请检查网络" };
    }
    const installer = pickReleaseInstaller(lastData.assets || [], {
      translated: Boolean(electronApp.runningUnderARM64Translation),
    });
    const downloadURL = installer && installer.browser_download_url;
    if (!downloadURL) {
      return { ok: false, message: "未找到适合当前平台的安装包" };
    }
    if (!win || win.isDestroyed()) {
      return { ok: false, message: "主窗口已关闭，无法下载" };
    }
    downloadFile.download(win, downloadURL);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: (e && e.message) || "启动下载失败" };
  }
}

export {
  getLatestRelease,
  compareSemver,
  checkForUpdate,
  checkUpstreamUpdate,
  downloadLatestUpdate,
  version,
  upstreamBase,
  OWN_SOURCE,
  UPSTREAM_SOURCE,
};
export default {
  getLatestRelease,
  compareSemver,
  checkForUpdate,
  checkUpstreamUpdate,
  downloadLatestUpdate,
  version,
  upstreamBase,
};
