"use strict";
/**
 * 采集结果的账号显示名解析（纯逻辑，不依赖 Electron，便于单测）。
 *
 * 背景：采集失败时拿不到平台昵称（还没跑到抓昵称那步），通知/拉取记录
 * 只能显示 group/platform，同组同平台多账号会变成「客户组/视频号、客户组/视频号」，
 * 分不清是谁。这里从账号记录建 accountKey→真名 映射补上。
 *
 * 回退顺序（绝不把内部 accountKey 直接展示给用户）：
 *   映射命中真名 → 结果自带 accountName → 「分组/平台」→ 未知账号
 */

/**
 * 从 changeData get 返回的账号数据建映射。
 * @param {object} accountData changeData 的 data：{ [dateKey]: [records] }
 * @returns {Map<string, string>} key = `${accountKey}__${pt}`
 */
export function buildNameMap(accountData) {
  const map = new Map();
  const data = accountData && typeof accountData === "object" ? accountData : {};
  for (const rows of Object.values(data)) {
    for (const row of rows || []) {
      if (!row) continue;
      const key = String(row.accountKey || "").trim();
      const name = String(row.displayName || row.accountName || "").trim();
      if (key && name) map.set(`${key}__${row.pt || ""}`, name);
    }
  }
  return map;
}

/**
 * 解析某采集账号的显示名。
 * @param {Map<string,string>} nameMap buildNameMap 的结果
 * @param {object} acc 采集账号 { accountKey, platform, group, accountName }
 * @returns {string}
 */
export function resolveAccountDisplayName(nameMap, acc) {
  const a = acc && typeof acc === "object" ? acc : {};
  const mapped = nameMap && nameMap.get(`${a.accountKey || ""}__${a.platform || ""}`);
  if (mapped) return mapped;
  const own = String(a.accountName || "").trim();
  if (own) return own;
  const gp = [a.group, a.platform].filter(Boolean).join("/");
  if (gp) return gp;
  return "未知账号";
}
