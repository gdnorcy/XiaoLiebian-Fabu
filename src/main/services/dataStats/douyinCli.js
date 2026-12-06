"use strict";

/**
 * 抖音官方 CLI（douyin-open-cli）采集通道。
 *
 * 抖音开放平台 2026-12 上线的官方授权 CLI：扫码 OAuth（有效期 1 天），
 * 命令返回结构化 JSON。本模块在主进程调用 CLI（spawn），
 * 采集作品列表等官方开放数据；与页面抓取（adapters.js 的 collectScript）
 * 双通道并存：CLI 可用且已登录时优先官方通道，任何失败自动回退页面抓取。
 *
 * 注意：CLI 未开放粉丝总数/粉丝趋势（fans 数据），那部分仍走页面上下文
 * 的 dashboard 接口（只读、低风险），由 collectDouyin 内部组合。
 */

const { spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { app } = require("electron");

const CLI_BIN = "douyin-open-cli";
// App 从 Dock/Finder 启动时 PATH 不含 ~/.local/bin（CLI 默认安装位），按候选顺序解析
const CLI_CANDIDATES = [
  CLI_BIN,
  path.join(os.homedir(), ".local", "bin", CLI_BIN),
  path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "douyin-open-cli",
    "bin",
    "douyin-open-cli.exe"
  ),
];
const DAY_MS = 86400000;

/** 解析 CLI 可执行文件（首个存在的候选）；都找不到返回 null */
function resolveCliBin() {
  for (const c of CLI_CANDIDATES) {
    if (c.includes("/") || c.includes("\\")) {
      try {
        if (fs.existsSync(c)) return c;
      } catch (_) {}
    } else {
      return c; // 裸名交给 PATH 查找
    }
  }
  return null;
}

/** 运行 CLI 并解析 JSON 输出；CLI 不存在/超时/解析失败返回 null */
function runCli(args, { timeoutMs = 30000 } = {}) {
  const bin = resolveCliBin();
  if (!bin) return null;
  let res;
  try {
    res = spawnSync(bin, args, {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      encoding: "utf8",
    });
  } catch (_) {
    return null;
  }
  if (!res || res.error || res.status !== 0) return null;
  try {
    return JSON.parse(res.stdout);
  } catch (_) {
    return null;
  }
}

/** CLI 是否已安装且已登录（auth status 返回 logged_in） */
function isLoggedIn() {
  const out = runCli(["auth", "status"], { timeoutMs: 10000 });
  if (!out || !out.data) return false;
  return out.data.logged_in === true && out.data.credential_status !== "missing";
}

/** 原始响应存档（首次真实调用后用于核对字段结构，便于精调解析） */
function archiveRaw(name, obj) {
  try {
    const dir = path.join(app.getPath("userData"), "data-stats", "cli-raw");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${name}-${Date.now()}.json`),
      JSON.stringify(obj, null, 2)
    );
  } catch (_) {
    /* 存档失败不影响采集 */
  }
}

const num = (v) => Number(v) || 0;

/**
 * 分页拉取全量作品 + 账号昵称（video list，Count 上限 30，服务端 Cursor 续翻）。
 * 实测响应结构（2026-12-05 登录后核对）：
 *   { ok:true, data:{ err_no:0, data:{ Cursor, HasMore, AwemeList:[{
 *       ItemInfo:{
 *         BaseInfo:{ Id, CreateTime(秒), Desc, ItemTitle, ... },
 *         ShareInfo:{ Url }, StatisticsInfo:{ DiggCountI64, CommentCountI64,
 *                                            ShareCountI64, CollectCount } },
 *       RelatedUserInfo:{ "<id>":{ BaseInfo:{ Nickname, ... } } } } ] } } }
 * 注意：官方接口不返回播放量（play 置 0，由调用方保留历史值）。
 * @returns {{ works: Array, nickname: string, rawFirst: object|null }}
 */
function fetchWorksViaCli() {
  const works = [];
  let nickname = "";
  let cursor = 0;
  let rawFirst = null;
  for (let guard = 0; guard < 60; guard++) {
    // MaxTime 为排他上界毫秒时间戳；首翻不传（当前时间），续翻用服务端 Cursor
    const args = ["video", "list", "--count", "30"];
    if (cursor) args.push("--max-time", String(cursor));
    const out = runCli(args);
    if (!out) break;
    if (!rawFirst) rawFirst = out;
    const page = (out && out.data && out.data.data) || {};
    const items = Array.isArray(page.AwemeList) ? page.AwemeList : [];
    for (const it of items) {
      const base = (it && it.ItemInfo && it.ItemInfo.BaseInfo) || {};
      const stats = (it && it.ItemInfo && it.ItemInfo.StatisticsInfo) || {};
      const share = (it && it.ItemInfo && it.ItemInfo.ShareInfo) || {};
      works.push({
        workId: String(base.Id || ""),
        url: String(share.Url || `https://www.douyin.com/video/${base.Id || ""}`),
        title: String(base.Desc || base.ItemTitle || "(无标题)"),
        // CreateTime 为秒级时间戳，转毫秒
        publishTime: num(base.CreateTime) * 1000,
        // 官方接口未开放播放量
        play: 0,
        like: num(stats.DiggCountI64),
        comment: num(stats.CommentCountI64),
        share: num(stats.ShareCountI64),
        favorite: num(stats.CollectCount),
        fansDelta: 0,
      });
      // 账号昵称：RelatedUserInfo 各条目 BaseInfo.Nickname（取首个非空）
      if (!nickname) {
        const related = it && it.RelatedUserInfo;
        if (related && typeof related === "object") {
          for (const v of Object.values(related)) {
            const n = v && v.BaseInfo && String(v.BaseInfo.Nickname || "").trim();
            if (n) {
              nickname = n;
              break;
            }
          }
        }
      }
    }
    // 续翻游标：Cursor 为毫秒时间戳上界，HasMore 指示是否还有
    if (!page.HasMore) break;
    cursor = num(page.Cursor);
    if (!cursor || !items.length) break;
  }
  return { works, nickname, rawFirst };
}

module.exports = {
  CLI_BIN,
  isLoggedIn,
  fetchWorksViaCli,
  runCli,
};
