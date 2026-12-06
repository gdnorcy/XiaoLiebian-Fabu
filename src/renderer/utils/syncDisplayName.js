"use strict";
/**
 * 把采集到的平台真实昵称写入账号记录（唯一入口）。
 *
 * 关键设计：
 *   - 只写 displayName 字段（展示用），绝不碰 accountName / accountKey / phone
 *     这些身份字段——它们决定 partition / 登录态，改名绝不能影响它们。
 *   - 真源是服务端账号记录（~/Documents/MatrixMedia/data/account/*.json），
 *     不是 localStorage 账号树。写服务端后由 GenerateRoutes 重建界面。
 */
import dataRequest from "@/utils/dataRequest";
import { usePermissionStore } from "@/store/permission";
import { recordAccountKeyOf } from "../../shared/accountIdentity.js";

/**
 * @param {Array<{group, platform, accountKey, nickname}>} results 采集结果
 * @returns {Promise<number>} 实际更新了几个账号
 */
export async function syncDisplayNamesFromResults(results) {
  const pairs = (results || [])
    .filter((r) => r && r.success && String(r.nickname || "").trim())
    .map((r) => ({
      group: String(r.group || ""),
      platform: String(r.platform || ""),
      accountKey: String(r.accountKey || ""),
      nickname: String(r.nickname).trim(),
    }));
  if (!pairs.length) return 0;

  // 从账号树拿每条记录的 id/date（更新服务端记录必需）
  // 账号树 meta 带 id 和 date（permission.js 生成路由时写入）
  let tree = {};
  try {
    tree = JSON.parse(localStorage.getItem("accountTree") || "{}");
  } catch (_) {
    return 0;
  }

  const updates = [];
  for (const [treeKey, node] of Object.entries(tree)) {
    for (const child of (node && node.children) || []) {
      const meta = child.meta || child;
      const key = recordAccountKeyOf(meta);
      const pt = String(meta.pt || "");
      const hit = pairs.find(
        (p) => p.accountKey === key && p.platform === pt
      );
      if (!hit || !meta.id || !meta.date) continue;
      // 已是同一个名字就跳过（避免每次同步都写盘）
      if (String(meta.displayName || "").trim() === hit.nickname) continue;
      updates.push({
        id: meta.id,
        date: String(meta.date),
        displayName: hit.nickname,
      });
    }
  }
  if (!updates.length) return 0;

  let changed = 0;
  for (const item of updates) {
    try {
      const r = await dataRequest({
        type: "update",
        fileName: "account",
        item,
      });
      if (r && r.success === false) {
        console.warn("[syncDisplayName] 更新失败:", r.message, item.id);
        continue;
      }
      changed++;
    } catch (e) {
      console.warn("[syncDisplayName] 更新异常:", e && e.message);
    }
  }
  // 重建路由/账号树：让 displayName 进入 meta，界面立即显示真名
  if (changed) {
    try {
      const store = usePermissionStore();
      await store.GenerateRoutes();
      // 兜底：Sidebar 的路由 watcher 有 60ms 折叠 + sorting 跳过窗口，
      // 首次重建可能撞上跳过。延迟再触发一次，确保界面刷新（幂等，无副作用）。
      setTimeout(() => {
        store.GenerateRoutes().catch(() => {});
      }, 250);
    } catch (_) {}
  }
  return changed;
}
