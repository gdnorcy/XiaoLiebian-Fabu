"use strict";
/**
 * 视频号短标题 AI 生成：提示词规范 + 输出清洗（6~16 字、无标点）。
 * 真实 import 调用，不靠字符串检查。
 */
import assert from "assert";
const ai = await import("../src/shared/aiContent.js");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log("=== 提示词规范 ===");
await t("shortTitle 是受支持的生成类型", () => {
  assert.ok(ai.AI_GENERATE_KINDS.includes("shortTitle"));
});
await t("提示词明确 6~16 字且禁标点", () => {
  const msgs = ai.buildGenerateMessages("shortTitle", { name: "测试", title: "商会年会" });
  const user = msgs.find((m) => m.role === "user").content;
  assert.ok(/6~16/.test(user), "应写明 6~16 字");
  assert.ok(/标点/.test(user), "应禁止标点");
  assert.ok(/视频号/.test(user), "应说明用于视频号");
});
await t("生成短标题时会参考已有标题作素材", () => {
  const msgs = ai.buildGenerateMessages("shortTitle", { title: "潮汕商会2026年会精彩回顾" });
  const user = msgs.find((m) => m.role === "user").content;
  assert.ok(user.includes("潮汕商会2026年会精彩回顾"), "素材里应带当前标题");
});

console.log("\n=== 输出清洗（与后台填写规则一致）===");
await t("正常 9 字短标题原样通过", () => {
  assert.strictEqual(ai.parseGeneration("shortTitle", "潮汕商会年会精彩回顾"), "潮汕商会年会精彩回顾");
});
await t("去掉中文标点", () => {
  assert.strictEqual(ai.parseGeneration("shortTitle", "潮汕商会，年会！精彩回顾。"), "潮汕商会年会精彩回顾");
});
await t("去掉引号与井号前缀", () => {
  assert.strictEqual(ai.parseGeneration("shortTitle", '“潮汕商会年会回顾”'), "潮汕商会年会回顾");
  assert.strictEqual(ai.parseGeneration("shortTitle", "#潮汕商会年会回顾"), "潮汕商会年会回顾");
});
await t("去掉空格与 emoji", () => {
  const out = ai.parseGeneration("shortTitle", "潮汕 商会 年会 🎉 回顾");
  assert.ok(!/\s/.test(out), "不应有空格");
  assert.ok(out.includes("潮汕商会"), out);
});
await t("超过 16 字截断到 16", () => {
  const long = "潮汕商会二零二六年年会精彩回顾全程记录视频";
  const out = ai.parseGeneration("shortTitle", long);
  assert.strictEqual(out.length, 16);
});
await t("不足 6 字报错（平台硬性要求）", () => {
  assert.throws(() => ai.parseGeneration("shortTitle", "好看"), /6~16/);
});
await t("清洗后为空报错", () => {
  assert.throws(() => ai.parseGeneration("shortTitle", "，。！？"), /为空|6~16/);
});

console.log("\n=== 不影响原有类型 ===");
await t("title 仍是 30 字内的普通标题（可带 emoji）", () => {
  const out = ai.parseGeneration("title", "这AI也太会整活了✨");
  assert.ok(out.length <= 30);
});
await t("body 正常解析", () => {
  const out = ai.parseGeneration("body", "第一段内容。\n\n第二段内容。");
  assert.ok(out.includes("第一段"));
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
