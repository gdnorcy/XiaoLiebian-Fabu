"use strict";
/**
 * 验证采集失败明细带账号真名：
 * 通知里的失败列表不能是「客户组/视频号」这种区分不了的名字。
 */
import assert from "assert";
import fs from "fs";

const file = fs.readFileSync("src/main/services/dataStats/index.js", "utf-8");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log("=== 采集结果补账号真名 ===");
t("入口建立 accountKey → 显示名映射", () => {
  assert.ok(file.includes("nameByAccount"), "应有 accountKey → 显示名映射");
  assert.ok(file.includes("row.displayName || row.accountName"), "优先 displayName 真名");
});
t("失败分支写入 accountName", () => {
  const idx = file.indexOf("success: false");
  const failBlock = file.slice(idx - 120, idx + 200);
  assert.ok(failBlock.includes("accountName: displayNameOf(acc)"), "失败结果要带真名");
});
t("通知失败明细用 accountName 而非 group/platform", () => {
  assert.ok(file.includes(".map((r) => r.accountName || `${r.group || \"\"}/${r.platform || \"\"}`)"),
    "失败明细应优先账号真名");
});
t("成功分支也带真名（采集到 nickname 优先）", () => {
  assert.ok(file.includes("accountName: data.nickname || displayNameOf(acc)"));
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
