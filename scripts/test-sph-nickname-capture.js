"use strict";
/**
 * 扫码后昵称抓取的失败面测试：
 * 验证"抓不到/超时/页面无效"时一律返回空串、不抛错、不影响登录。
 */
import assert from "assert";

const mod = await import("../src/main/services/cliLogin/sphNicknameCapture.js");

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log("=== 失败面隔离（最坏情况 = 没做这功能）===");
await t("page 为 null → 返回空串，不抛错", async () => {
  assert.strictEqual(await mod.grabNicknameFromPage(null), "");
});
await t("page 无 evaluate → 返回空串", async () => {
  assert.strictEqual(await mod.grabNicknameFromPage({}), "");
});
await t("evaluate 抛错 → 返回空串（不影响登录）", async () => {
  const bad = { evaluate: () => { throw new Error("页面已销毁"); } };
  assert.strictEqual(await mod.grabNicknameFromPage(bad), "");
});
await t("evaluate 返回非字符串 → 返回空串", async () => {
  const bad = { evaluate: () => Promise.resolve(null) };
  assert.strictEqual(await mod.grabNicknameFromPage(bad), "");
});
await t("evaluate 超时 → 3 秒内返回空串，不挂起", async () => {
  const slow = { evaluate: () => new Promise((r) => setTimeout(() => r("太晚了"), 10000)) };
  const start = Date.now();
  const name = await mod.grabNicknameFromPage(slow);
  const elapsed = Date.now() - start;
  assert.strictEqual(name, "");
  assert.ok(elapsed < 4000, `应在 3 秒内放弃，实际 ${elapsed}ms`);
});
await t("正常返回昵称 → 原样返回", async () => {
  const good = { evaluate: (sels, arg) => Promise.resolve("东莞市潮州商会") };
  assert.strictEqual(await mod.grabNicknameFromPage(good), "东莞市潮州商会");
});
await t("fire-and-forget 调用不抛错、不阻塞", async () => {
  const bad = { evaluate: () => Promise.reject(new Error("boom")) };
  assert.doesNotThrow(() => mod.captureNicknameAfterLogin(bad, "persist:test视频号"));
});


console.log("\n=== Electron webContents 版（内置登录窗路径）===");
await t("webContents 为 null → 空串不抛错", async () => {
  assert.strictEqual(await mod.grabNicknameFromWebContents(null), "");
});
await t("webContents 无 executeJavaScript → 空串", async () => {
  assert.strictEqual(await mod.grabNicknameFromWebContents({}), "");
});
await t("executeJavaScript 抛错（窗口已关）→ 空串", async () => {
  const bad = { executeJavaScript: () => { throw new Error("destroyed"); } };
  assert.strictEqual(await mod.grabNicknameFromWebContents(bad), "");
});
await t("executeJavaScript 返回真名 → 原样返回", async () => {
  const good = { executeJavaScript: () => Promise.resolve("四海同歌潮语歌曲大赛") };
  assert.strictEqual(await mod.grabNicknameFromWebContents(good), "四海同歌潮语歌曲大赛");
});
await t("executeJavaScript 超时 → 3 秒内放弃", async () => {
  const slow = { executeJavaScript: () => new Promise(r => setTimeout(() => r("太晚"), 10000)) };
  const start = Date.now();
  assert.strictEqual(await mod.grabNicknameFromWebContents(slow), "");
  assert.ok(Date.now() - start < 4000);
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
