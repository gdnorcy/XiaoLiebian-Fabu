"use strict";
/**
 * 保活状态机真实调用测试（import 真模块，不靠字符串检查）。
 * 重点：掉线只在「状态变化」时通知一次；保持时长计算正确；抖动不误报。
 */
import assert from "assert";
const { applyKeepAliveResult } = await import("../src/shared/sphKeepAliveState.js");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

const T0 = 1_700_000_000_000; // 基准时刻
const H = 3600e3;

console.log("=== 在线 → 在线 ===");
await t("首次在线：记 since，不通知", () => {
  const r = applyKeepAliveResult(undefined, { status: "ok", name: "A" }, T0);
  assert.strictEqual(r.next.status, "ok");
  assert.strictEqual(r.next.since, T0);
  assert.strictEqual(r.shouldNotify, false);
});
await t("持续在线：since 不被刷新（保持时长要连续）", () => {
  const prev = { status: "ok", since: T0, name: "A" };
  const r = applyKeepAliveResult(prev, { status: "ok", name: "A" }, T0 + 3 * H);
  assert.strictEqual(r.next.since, T0, "since 应保持首次在线时刻");
  assert.strictEqual(r.next.checkedAt, T0 + 3 * H);
});

console.log("\n=== 在线 → 掉线（核心）===");
await t("刚掉线：通知 + 保持时长正确", () => {
  const prev = { status: "ok", since: T0, name: "东莞市潮州商会" };
  const r = applyKeepAliveResult(prev, { status: "out", name: "东莞市潮州商会", reason: "会话已失效" }, T0 + 5 * H);
  assert.strictEqual(r.next.status, "out");
  assert.strictEqual(r.shouldNotify, true, "状态变化要通知");
  assert.strictEqual(r.keptHours, "5.0", "保持时长应为 5.0 小时");
  assert.strictEqual(r.next.since, 0, "掉线后清零 since");
  assert.strictEqual(r.next.reason, "会话已失效");
});
await t("持续掉线：不重复通知（避免每小时刷屏）", () => {
  const prev = { status: "out", since: 0, name: "A" };
  const r = applyKeepAliveResult(prev, { status: "out", name: "A", reason: "会话已失效" }, T0 + 6 * H);
  assert.strictEqual(r.shouldNotify, false, "已经是 out 不该再通知");
});

console.log("\n=== 掉线 → 恢复 ===");
await t("恢复在线：重新记 since，不通知", () => {
  const prev = { status: "out", since: 0, name: "A" };
  const r = applyKeepAliveResult(prev, { status: "ok", name: "A" }, T0 + 8 * H);
  assert.strictEqual(r.next.status, "ok");
  assert.strictEqual(r.next.since, T0 + 8 * H, "恢复后 since 应是新的在线起点");
  assert.strictEqual(r.shouldNotify, false);
});
await t("恢复后再次掉线：保持时长从恢复点算", () => {
  const prev = { status: "ok", since: T0 + 8 * H, name: "A" };
  const r = applyKeepAliveResult(prev, { status: "out", name: "A", reason: "x" }, T0 + 10 * H);
  assert.strictEqual(r.keptHours, "2.0");
  assert.strictEqual(r.shouldNotify, true);
});

console.log("\n=== 未知（网络抖动）===");
await t("unknown 不改状态、不通知", () => {
  const prev = { status: "ok", since: T0, name: "A" };
  const r = applyKeepAliveResult(prev, { status: "unknown", name: "A", reason: "请求失败" }, T0 + H);
  assert.strictEqual(r.next.status, "ok", "抖动不能把在线改成掉线");
  assert.strictEqual(r.next.since, T0, "since 不能被抖动重置");
  assert.strictEqual(r.shouldNotify, false);
  assert.strictEqual(r.next.lastUnknown, "请求失败");
});
await t("unknown 在无历史时也不产生通知", () => {
  const r = applyKeepAliveResult(undefined, { status: "unknown", name: "A" }, T0);
  assert.strictEqual(r.shouldNotify, false);
  assert.strictEqual(r.next.status, undefined);
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
