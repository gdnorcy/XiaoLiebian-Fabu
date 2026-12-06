"use strict";
/**
 * 账号身份 vs 显示名解耦测试：
 * 1. 不填名字 → 生成稳定 accountKey
 * 2. displayName 改变 → accountKey / partition 不变（核心：改名不丢登录态）
 * 3. 显示名优先级：displayName > accountName > phone 后缀 > 分组名
 */
import assert from "assert";
const id = await import("../src/shared/accountIdentity.js");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log("=== 1. 稳定 accountKey 生成 ===");
t("生成 key 非空、不含 '-'、符合 partition 规则", () => {
  const k = id.generateAccountKey();
  assert.ok(k && k.length >= 8, "key 应有足够长度");
  assert.ok(!/[\s\-]/.test(k), "key 不能含空白或连字符");
});
t("连续生成两个 key 不重复", () => {
  const a = id.generateAccountKey();
  const b = id.generateAccountKey();
  assert.notStrictEqual(a, b);
});

console.log("\n=== 2. 改名不影响身份（核心死结验证）===");
t("displayName 从 A 改成 B → accountKey 完全不变", () => {
  const rec = { accountKey: "a1f3k9x2m", displayName: "旧真名", accountName: "备注", group: "分组1", pt: "视频号" };
  const keyBefore = id.recordAccountKeyOf(rec);
  const partitionBefore = id.buildAccountPartitionOf(rec, rec.pt);
  const renamed = { ...rec, displayName: "新真名（平台改名）" };
  const keyAfter = id.recordAccountKeyOf(renamed);
  const partitionAfter = id.buildAccountPartitionOf(renamed, renamed.pt);
  assert.strictEqual(keyBefore, "a1f3k9x2m");
  assert.strictEqual(keyAfter, keyBefore, "改名绝不能改变 accountKey");
  assert.strictEqual(partitionAfter, partitionBefore, "改名绝不能改变 partition / 登录态");
});
t("用户手填 accountName 改变 → accountKey 也不变（已有 key 时）", () => {
  const rec = { accountKey: "stable123", accountName: "旧备注" };
  assert.strictEqual(id.recordAccountKeyOf({ ...rec, accountName: "新备注" }), "stable123");
});

console.log("\n=== 3. 显示名优先级 ===");
t("displayName 优先于 accountName", () => {
  assert.strictEqual(id.recordAccountNameOf({ displayName: "平台真名", accountName: "我的备注" }), "平台真名");
});
t("无 displayName 时用 accountName", () => {
  assert.strictEqual(id.recordAccountNameOf({ displayName: "", accountName: "我的备注" }), "我的备注");
});
t("都没有时用 phone 后缀", () => {
  assert.strictEqual(id.recordAccountNameOf({ phone: "分组1-客户2", group: "分组1" }), "客户2");
});
t("全空时回退分组名", () => {
  assert.strictEqual(id.recordAccountNameOf({ phone: "分组1", group: "分组1" }), "分组1");
});

console.log("\n=== 4. 兼容老数据（无新字段）===");
t("老记录无 accountKey → 回退 phone 前缀，登录态不迁移", () => {
  assert.strictEqual(id.recordAccountKeyOf({ phone: "分组1-客户2", pt: "视频号" }), "分组1");
});
t("纯 phone 字符串仍可解析", () => {
  assert.strictEqual(id.recordGroupOf("分组1-客户2"), "分组1");
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
