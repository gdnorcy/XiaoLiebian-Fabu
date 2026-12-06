"use strict";

/**
 * 数据统计 IPC 入口。
 *
 * - stats:collect       采集一组账号（串行队列，账号间间隔防风控），进度经 stats:progress 推送
 * - stats:get-data      读取单账号本地数据（daily + works + meta）
 * - stats:get-overview  全账号按日聚合（所有账号总览页）
 *
 * 采集全程使用平台页面上下文 fetch（复用分组 partition 登录态），不做任何签名构造。
 */

const { ipcMain } = require("electron");
const { collectAccount } = require("./collector");
const store = require("./store");
const { changeData } = require("../../server/utils");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let collecting = false;
let cancelled = false;

async function collectAccounts(accounts, sender) {
  const results = [];
  const total = accounts.length;
  const startedAt = Date.now();

  // 建立 accountKey → 显示名映射（真名 displayName 优先，回退 accountName）。
  // 失败时采集还没跑完拿不到 nickname，靠这张表让通知/记录能分清是哪个号。
  // 纯逻辑抽到 shared/collectDisplayName.js，便于单测覆盖回退顺序。
  let buildNameMap = () => new Map();
  let resolveAccountDisplayName = (_, acc) =>
    String((acc && acc.accountName) || "").trim() ||
    [acc && acc.group, acc && acc.platform].filter(Boolean).join("/") ||
    "未知账号";
  let nameMap = new Map();
  try {
    const mod = await import("../../../shared/collectDisplayName.js");
    buildNameMap = mod.buildNameMap;
    resolveAccountDisplayName = mod.resolveAccountDisplayName;
    const res = changeData({ fileName: "account", type: "get", item: { page: 1, pageSize: 9999 } });
    nameMap = buildNameMap((res && res.data) || {});
    console.log(`[dataStats] 账号显示名映射: ${nameMap.size} 条`);
  } catch (e) {
    // 映射构建失败不影响采集，只是显示名回退到分组/平台
    console.warn("[dataStats] 账号显示名映射构建失败:", e && e.message);
  }
  const displayNameOf = (acc) => resolveAccountDisplayName(nameMap, acc);
  for (let i = 0; i < total; i++) {
    if (cancelled) break;
    const acc = accounts[i];
    const progress = (status, extra = {}) => {
      try {
        sender.send("stats:progress", {
          index: i,
          total,
          group: acc.group,
          platform: acc.platform,
          status,
          ...extra,
        });
      } catch (_) {
        /* 窗口可能已关闭 */
      }
    };
    progress("running");
    try {
      const data = await collectAccount({
        partition: acc.partition,
        platform: acc.platform,
        group: acc.group,
        accountKey: acc.accountKey,
      });
      store.mergeDaily(acc.group, acc.platform, acc.accountKey, data.overview, data.fansHistory);
      store.mergeWorks(acc.group, acc.platform, acc.accountKey, data.works);
      // 降级警告（如粉丝趋势接口失败但作品列表正常）记入 lastError，
      // 采集本身算成功，避免单个接口抖动把整次同步标记成失败
      store.writeMeta(acc.group, acc.platform, acc.accountKey, {
        lastCollectAt: Date.now(),
        lastError: data.warning || "",
        workCount: data.works.length,
        // 平台侧账号昵称（账号改名后随同步自动更新；空表示本次未抓到）
        ...(data.nickname ? { nickname: data.nickname } : {}),
      });
      results.push({
        group: acc.group,
        platform: acc.platform,
        accountKey: acc.accountKey || "",
        accountName: data.nickname || displayNameOf(acc),
        success: true,
        workCount: data.works.length,
        warning: data.warning || "",
        // 平台侧账号昵称：渲染层据此回填账号树显示名（真名从此全界面生效）
        nickname: data.nickname || "",
      });
      progress("success");
    } catch (err) {
      const message = (err && err.message) || String(err);
      store.writeMeta(acc.group, acc.platform, acc.accountKey, {
        lastCollectAt: Date.now(),
        lastError: message,
      });
      results.push({
        group: acc.group,
        platform: acc.platform,
        accountKey: acc.accountKey || "",
        accountName: displayNameOf(acc),
        success: false,
        error: message,
      });
      progress("failed", { error: message });
    }
    if (i < total - 1) await sleep(2000); // 账号间间隔
  }
  // 任务日志落盘（拉取记录弹窗用）
  store.appendCollectLog({
    startedAt,
    finishedAt: Date.now(),
    cancelled,
    results,
  });
  // 钉钉通知：同步完成汇总（失败静默）。取消的任务不发，避免噪音。
  // 本文件是 CommonJS，通知服务是 ESM，用动态 import 加载。
  if (!cancelled) {
    try {
      const successCount = results.filter((r) => r.success).length;
      const failedCount = results.length - successCount;
      const payload = {
        successCount,
        failedCount,
        // 成功/失败都带账号真名，便于一眼看清是哪个号
        succeeded: results
          .filter((r) => r.success)
          .map((r) => r.accountName || `${r.group || ""}/${r.platform || ""}`),
        failed: results
          .filter((r) => !r.success)
          .map((r) => r.accountName || `${r.group || ""}/${r.platform || ""}`),
      };
      import("../dingTalkService.js")
        .then((m) => m.sendDingNotify("stats", payload))
        .catch(() => {});
    } catch (_) {}
  }
  return { results, cancelled };
}

function registerDataStatsIpc() {
  ipcMain.handle("stats:collect", async (event, args) => {
    if (collecting) {
      return { results: [], error: "已有采集任务进行中" };
    }
    const accounts = Array.isArray(args && args.accounts) ? args.accounts : [];
    if (!accounts.length) return { results: [], error: "没有可采集的账号" };
    collecting = true;
    cancelled = false;
    try {
      return await collectAccounts(accounts, event.sender);
    } finally {
      collecting = false;
    }
  });

  ipcMain.handle("stats:cancel", async () => {
    cancelled = true;
    return { ok: true };
  });

  ipcMain.handle("stats:get-data", async (_event, args) => {
    const { group, platform, accountKey } = args || {};
    return store.readAccount(group, platform, accountKey || "");
  });

  ipcMain.handle("stats:get-overview", async () => {
    return store.readOverview();
  });

  ipcMain.handle("stats:get-logs", async () => {
    return store.readCollectLogs();
  });

  /** 删除某账号的全部统计数据（账号删除时联动清理；目录不存在视为成功） */
  ipcMain.handle("stats:remove-account", async (_event, args) => {
    const group = String((args && args.group) || "");
    const platform = String((args && args.platform) || "");
    const accountKey = String((args && args.accountKey) || "");
    if (!group || !platform) return { ok: false, message: "缺少分组或平台" };
    const removed = store.removeAccount(group, platform, accountKey);
    return { ok: removed, message: removed ? "" : "统计数据清理失败（不影响账号删除）" };
  });

  /**
   * 发布状态匹配（视频管理「获取状态」）：
   * 输入若干条发布记录，按「分组 × 平台」聚合后各跑一次采集，
   * 在作品列表里按标题匹配——命中即说明发布成功，返回作品链接。
   *
   * @param {Array<{key, group, platform, partition, title}>} args.tasks
   * @returns {{ matches: Record<string, {found: boolean, url?: string, workId?: string}>, errors: Array }}
   */
  ipcMain.handle("stats:match-works", async (_event, args) => {
    const tasks = Array.isArray(args && args.tasks) ? args.tasks : [];
    const matches = {};
    const errors = [];
    // 按平台聚合，每平台只采集一次（顺带写入本地快照，数据页同步受益）
    const groupsMap = new Map();
    for (const t of tasks) {
      if (!t || !t.partition || !t.platform || !t.key) continue;
      const gk = `${t.partition}`;
      if (!groupsMap.has(gk)) {
        groupsMap.set(gk, {
          partition: t.partition,
          platform: t.platform,
          group: t.group || "",
          // partition = "persist:" + accountKey + platform，还原账号标识用于分账号存储
          accountKey: store.accountKeyOfPartition(t.partition, t.platform),
          tasks: [],
        });
      }
      groupsMap.get(gk).tasks.push(t);
    }

    const normalizeTitle = (s) =>
      String(s || "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();

    for (const { partition, platform, group, accountKey, tasks: groupTasks } of groupsMap.values()) {
      try {
        const data = await collectAccount({ partition, platform, group, accountKey });
        // 顺带落库（与「同步数据」同效果，按账号存储）
        store.mergeDaily(group, platform, accountKey, data.overview, data.fansHistory);
        store.mergeWorks(group, platform, accountKey, data.works);
        store.writeMeta(group, platform, accountKey, {
          lastCollectAt: Date.now(),
          lastError: data.warning || "",
          workCount: data.works.length,
          ...(data.nickname ? { nickname: data.nickname } : {}),
        });
        const byTitle = new Map();
        for (const w of data.works || []) {
          const key = normalizeTitle(w.title);
          if (key && !byTitle.has(key)) byTitle.set(key, w);
        }
        for (const t of groupTasks) {
          const hit = byTitle.get(normalizeTitle(t.title));
          matches[t.key] = hit
            ? { found: true, url: hit.url || "", workId: hit.workId }
            : { found: false };
        }
      } catch (err) {
        const message = (err && err.message) || String(err);
        errors.push({ group, platform, error: message });
        for (const t of groupTasks) {
          matches[t.key] = { found: false, error: message };
        }
      }
      await sleep(2000); // 平台间间隔
    }
    return { matches, errors };
  });
}

module.exports = { registerDataStatsIpc };
