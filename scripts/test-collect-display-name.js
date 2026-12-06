"use strict";
/**
 * 采集显示名解析的真实行为测试（import 真模块并调用，非字符串检查）。
 * 教训：之前静态检查查不出"changeData 未定义"这类运行时错误。
 */
import assert from "assert";
const { buildNameMap, resolveAccountDisplayName } = await import("../src/shared/collectDisplayName.js");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log("=== 映射构建 ===");
const data = {
  "2026-12-06": [
    { id: 1, accountKey: "amxb9jci9xek4", pt: "视频号", displayName: "东莞市潮州商会", accountName: "" },
    { id: 2, accountKey: "abc123", pt: "视频号", displayName: "", accountName: "我的备注号" },
    { id: 3, accountKey: "", pt: "视频号", displayName: "无key不该进映射" },
    { id: 4, accountKey: "nul4", pt: "视频号", displayName: "", accountName: "" },
  ],
};
const map = buildNameMap(data);

await t("displayName 优先进入映射", () => {
  assert.strictEqual(map.get("amxb9jci9xek4__视频号"), "东莞市潮州商会");
});
await t("无 displayName 时用 accountName", () => {
  assert.strictEqual(map.get("abc123__视频号"), "我的备注号");
});
await t("空 accountKey 不进映射", () => {
  assert.strictEqual(map.size, 2, `应为 2 条，实际 ${map.size}`);
});

console.log("\n=== 解析（用户看到的失败明细）===");
await t("命中映射 → 显示真名（用户截图那个号）", () => {
  const name = resolveAccountDisplayName(map, {
    accountKey: "amxb9jci9xek4", platform: "视频号", group: "客户组",
  });
  assert.strictEqual(name, "东莞市潮州商会");
  assert.ok(!name.includes("amxb9jci9xek4"), "绝不能把 accountKey 显示给用户");
});
await t("映射未命中 → 结果自带 accountName", () => {
  const name = resolveAccountDisplayName(map, {
    accountKey: "unknown", platform: "视频号", group: "客户组", accountName: "采集时抓到的真名",
  });
  assert.strictEqual(name, "采集时抓到的真名");
});
await t("都没命中 → 回退「分组/平台」，不是 accountKey", () => {
  const name = resolveAccountDisplayName(map, {
    accountKey: "nul4", platform: "视频号", group: "客户组",
  });
  assert.strictEqual(name, "客户组/视频号");
  assert.ok(!name.includes("nul4"));
});
await t("全空 → 未知账号（仍不暴露 key）", () => {
  assert.strictEqual(resolveAccountDisplayName(map, { accountKey: "zzz" }), "未知账号");
});
await t("map 为空时不抛错", () => {
  assert.strictEqual(resolveAccountDisplayName(new Map(), { group: "A", platform: "视频号" }), "A/视频号");
});
await t("acc 为 null 不抛错", () => {
  assert.strictEqual(resolveAccountDisplayName(map, null), "未知账号");
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
