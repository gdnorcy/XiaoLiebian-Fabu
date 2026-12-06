"use strict";
/**
 * 单账号同步必须按 accountKey 精确过滤，不能把同组同平台的其他账号一起采了。
 */
import assert from "assert";
import fs from "fs";

const api = fs.readFileSync("src/renderer/utils/statsApi.js", "utf-8");
const group = fs.readFileSync("src/renderer/views/dataStats/group.vue", "utf-8");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log("=== buildCollectAccounts 暴露 accountKey 维度 ===");
t("filter 调用传入第三个参数 accountKey", () => {
  assert.ok(api.includes("filter(group, pt, accountKey)"), "filter 应传 accountKey");
});
t("accountKey 在 filter 前计算好", () => {
  const fIdx = api.indexOf("filter(group, pt, accountKey)");
  const aIdx = api.indexOf("const accountKey = recordAccountKeyOf(meta)");
  assert.ok(aIdx >= 0 && aIdx < fIdx, "accountKey 要先算再用");
});

console.log("\n=== syncThis 单账号精确匹配 ===");
t("syncThis 用 accountKey 过滤", () => {
  assert.ok(group.includes("(!key || k === key)"), "应按 accountKey 精确过滤");
  assert.ok(group.includes("const key = this.accountKey"));
});
t("不再只按 group+platform（防止全采）", () => {
  const syncBlock = group.slice(group.indexOf("async syncThis"), group.indexOf("async syncThis") + 500);
  assert.ok(syncBlock.includes("p === this.platform &&"), "过滤条件要接 accountKey");
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
