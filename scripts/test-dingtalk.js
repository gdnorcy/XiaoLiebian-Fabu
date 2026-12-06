"use strict";
/**
 * 钉钉通知核心逻辑测试：配置存储（加密/打码）、事件开关、消息构造、失败静默。
 */
import assert from "assert";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

const shared = await import("../src/shared/dingTalk.js");
const { createDingNotifier, maskWebhook } = await import("../src/main/services/dingTalkNotifier.js");

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

const WEBHOOK = "https://oapi.dingtalk.com/robot/send?access_token=abcdef1234567890xyz";

console.log("=== 1. 配置校验与事件开关 ===");
await t("合法钉钉 webhook 通过校验", () => {
  assert.strictEqual(shared.validateWebhook(WEBHOOK), "");
});
await t("非钉钉域名被拒", () => {
  assert.ok(shared.validateWebhook("https://evil.com/send?access_token=x"));
});
await t("事件开关：关闭 publish 后不该发", () => {
  const cfg = { enabled: true, webhook: WEBHOOK, events: { publish: false } };
  assert.strictEqual(shared.shouldNotify(cfg, "publish"), false);
  assert.strictEqual(shared.shouldNotify(cfg, "login"), true);
});
await t("总开关关闭时不发", () => {
  assert.strictEqual(shared.shouldNotify({ enabled: false, webhook: WEBHOOK, events: {} }, "login"), false);
});

console.log("\n=== 2. webhook 打码（不泄露 token）===");
await t("打码后 token 只留首尾", () => {
  const masked = maskWebhook(WEBHOOK);
  assert.ok(masked.includes("abcd***"), masked);
  assert.ok(!masked.includes("1234567890xyz"), masked);
});

console.log("\n=== 3. 消息构造 ===");
await t("发布成功消息含平台/账号/标题", () => {
  const m = shared.buildDingMessage("publish", { success: true, platform: "视频号", account: "测试号", title: "测试视频" });
  assert.strictEqual(m.msgtype, "markdown");
  assert.ok(m.markdown.text.includes("视频号"));
  assert.ok(m.markdown.text.includes("测试号"));
});
await t("登录失效消息含提醒文案", () => {
  const m = shared.buildDingMessage("login", { platform: "抖音", account: "A" });
  assert.ok(m.markdown.text.includes("重新扫码"));
});
await t("特殊字符被转义（防 markdown 注入）", () => {
  const m = shared.buildDingMessage("publish", { success: false, platform: "视频号", account: "A", title: "<script>alert(1)</script>" });
  assert.ok(!m.markdown.text.includes("<script>"));
});

console.log("\n=== 4. 存储与发送 ===");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ding-test-"));
const file = path.join(tmpDir, "dingtalk-settings.json");
const noCrypto = { isEncryptionAvailable: () => false };

await t("保存配置后读取，webhook 打码返回", () => {
  const n = createDingNotifier({ filePath: file, safeStorage: noCrypto });
  n.saveConfig({ enabled: true, webhook: WEBHOOK, events: { login: false } });
  const cfg = n.getConfig();
  assert.strictEqual(cfg.enabled, true);
  assert.strictEqual(cfg.hasWebhook, true);
  assert.ok(cfg.webhook.includes("***"));
  assert.strictEqual(cfg.events.login, false);
  assert.strictEqual(n.getWebhook(), WEBHOOK);
});
await t("打码值回传不覆盖原 webhook", () => {
  const n = createDingNotifier({ filePath: file, safeStorage: noCrypto });
  const cfg = n.getConfig();
  n.saveConfig({ enabled: true, webhook: cfg.webhook, events: cfg.events });
  assert.strictEqual(n.getWebhook(), WEBHOOK);
});
await t("发送成功（mock fetch）", async () => {
  const n = createDingNotifier({ filePath: file, safeStorage: noCrypto });
  const fakeFetch = async (url, opts) => {
    assert.strictEqual(url, WEBHOOK);
    const body = JSON.parse(opts.body);
    assert.strictEqual(body.msgtype, "markdown");
    return { ok: true, json: async () => ({ errcode: 0, errmsg: "ok" }) };
  };
  createDingNotifier;
  const n2 = createDingNotifier({ filePath: file, safeStorage: noCrypto, fetchImpl: fakeFetch });
  const r = await n2.notify("publish", { success: true, platform: "视频号", account: "A", title: "T" });
  assert.strictEqual(r.ok, true);
});
await t("发送失败静默（fetch 抛错 → 返回 ok:false 不抛异常）", async () => {
  const n = createDingNotifier({
    filePath: file,
    safeStorage: noCrypto,
    fetchImpl: async () => { throw new Error("网络断开"); },
  });
  const r = await n.notify("login", { platform: "视频号" }, { force: true });
  assert.strictEqual(r.ok, false);
  assert.ok(r.error.includes("网络断开"));
});
await t("未启用时不发送", async () => {
  const other = path.join(tmpDir, "other.json");
  const n = createDingNotifier({ filePath: other, safeStorage: noCrypto, fetchImpl: async () => { throw new Error("不该被调用"); } });
  const r = await n.notify("login", {});
  assert.strictEqual(r.ok, false);
});

fs.rmSync(tmpDir, { recursive: true, force: true });

console.log("\n=== 5. 签名加密（钉钉官方算法）===");
await t("签名 URL 含 timestamp 与 sign 参数", () => {
  const secret = "SECtestsecret123456";
  const signed = shared.signWebhookUrl(WEBHOOK, secret, 1700000000000);
  const u = new URL(signed);
  assert.strictEqual(u.searchParams.get("access_token"), "abcdef1234567890xyz", "原 token 保留");
  assert.strictEqual(u.searchParams.get("timestamp"), "1700000000000");
  assert.ok(u.searchParams.get("sign"), "应有 sign 参数");
});
await t("签名值符合官方 HMAC-SHA256 算法（固定向量）", () => {
  // 用官方算法独立算一遍对比
  const secret = "SECabcdef";
  const ts = 1700000000000;
  const expected = crypto.createHmac("sha256", secret).update(ts + "\n" + secret).digest("base64");
  const signed = shared.signWebhookUrl(WEBHOOK, secret, ts);
  const actual = new URL(signed).searchParams.get("sign");
  assert.strictEqual(actual, expected);
});
await t("无 secret 时原样返回 webhook（兼容关键词策略）", () => {
  assert.strictEqual(shared.signWebhookUrl(WEBHOOK, "", 1700000000000), WEBHOOK);
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
