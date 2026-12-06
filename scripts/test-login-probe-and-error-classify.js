"use strict";
/**
 * 本轮架构修复的针对性单测（无框架，node 直跑）：
 * 1. applyLoginProbeResult 三态判定（登录/未登录/探测失败）
 * 2. classifyError / friendlyErrorText 错误分类（不再把网络错误误报成登录失效）
 */
import assert from "assert";

// mock localStorage
const store = {};
globalThis.localStorage = {
  getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; },
};

const flag = await import("../src/renderer/utils/accountLoginFlag.js");
const err = await import("../src/shared/collectError.js");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log("=== 1. 登录态三态判定 ===");
t("已登录：写入标记", () => {
  const v = flag.applyLoginProbeResult({ success: true, result: "k=true; path=/", loginExpiresAtMs: 9999999999999, flagName: "f1" });
  assert.strictEqual(v, "logged-in");
  assert.ok(flag.isAccountLoginFlagSet("f1"));
});
t("明确未登录：清除标记", () => {
  flag.setAccountLoginFlag("f2", Date.now() + 10000);
  const v = flag.applyLoginProbeResult({ success: true, result: "", flagName: "f2" });
  assert.strictEqual(v, "logged-out");
  assert.ok(!flag.isAccountLoginFlagSet("f2"));
});
t("探测失败（网络抖动）：保留原标记 ← 关键修复", () => {
  flag.setAccountLoginFlag("f3", Date.now() + 10000);
  const v = flag.applyLoginProbeResult({ success: false, error: "request failed", flagName: "f3" });
  assert.strictEqual(v, "probe-failed");
  assert.ok(flag.isAccountLoginFlagSet("f3"), "探测失败绝不能清标记");
});
t("探测失败且原本未登录：仍不误写", () => {
  const v = flag.applyLoginProbeResult({ success: false, error: "timeout", flagName: "f4" });
  assert.strictEqual(v, "probe-failed");
  assert.ok(!flag.isAccountLoginFlagSet("f4"));
});
t("data 为空：安全返回 probe-failed", () => {
  assert.strictEqual(flag.applyLoginProbeResult(null, "f5"), "probe-failed");
});
t("过期标记自动失效", () => {
  flag.setAccountLoginFlag("f6", Date.now() - 1000);
  assert.ok(!flag.isAccountLoginFlagSet("f6"));
});

console.log("\n=== 2. 错误分类（不再误报登录失效）===");
t("post_list: request failed → 网络错误，不引导扫码", () => {
  assert.strictEqual(err.classifyError("post_list: request failed"), "network");
  assert.ok(!/重新登录/.test(err.friendlyErrorText("post_list: request failed")));
});
t("fans_trend: request failed → 网络错误", () => {
  assert.strictEqual(err.classifyError("fans_trend: request failed"), "network");
});
t("fans_trend: 具体errMsg → 平台接口错误，不引导扫码", () => {
  assert.strictEqual(err.classifyError("fans_trend: 系统繁忙"), "fans-trend");
  assert.ok(!/重新登录/.test(err.friendlyErrorText("fans_trend: 系统繁忙")));
});
t("明确的登录失效 → 才引导扫码", () => {
  assert.strictEqual(err.classifyError("NOT_LOGGED_IN"), "login");
  assert.ok(/重新登录/.test(err.friendlyErrorText("NOT_LOGGED_IN")));
});
t("会话已失效 → 登录失效", () => {
  assert.strictEqual(err.classifyError("会话已失效"), "login");
});
t("未知错误原样展示", () => {
  assert.strictEqual(err.classifyError("某个新错误"), "unknown");
  assert.strictEqual(err.friendlyErrorText("某个新错误"), "某个新错误");
});


console.log("\n=== 会话作废码不能被当成网络错误（12-06 真实事故）===");
t("NOT_LOGGED_IN + errCode 300334 → 登录失效", () => {
  const msg = "NOT_LOGGED_IN: 视频号会话已失效（errCode 300334），请重新扫码登录";
  assert.strictEqual(err.classifyError(msg), "login");
  assert.ok(/重新登录/.test(err.friendlyErrorText(msg)), "应引导重新登录");
});
t("裸 errCode 300334 → 登录失效（平台 errMsg 是 request failed 的情况）", () => {
  assert.strictEqual(err.classifyError("post_list: request failed (300334)"), "login");
});
t("errCode 300330 → 登录失效", () => {
  assert.strictEqual(err.classifyError("fans_trend: 300330"), "login");
});
t("纯 request failed（无失效码）仍是网络错误，不误伤", () => {
  assert.strictEqual(err.classifyError("post_list: request failed"), "network");
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
