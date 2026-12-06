"use strict";
/**
 * 「内容主题」作为 AI 生成依据：链路完整性 + 不污染发布数据。
 * shared 层真实调用；组件层用静态断言（Vue 组件无法在纯 Node 渲染）。
 */
import assert from "assert";
import fs from "fs";
const ai = await import("../src/shared/aiContent.js");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

const publish = fs.readFileSync("src/renderer/components/LocalVideoPublish.vue", "utf-8");
const settings = fs.readFileSync("src/renderer/components/ai/AiSettingsCard.vue", "utf-8");

console.log("=== 提示词层：hint 真的进了素材 ===");
await t("传 hint 后提示词含「补充要求」", () => {
  const msgs = ai.buildGenerateMessages("title", { hint: "潮汕商会2026年会回顾" });
  const user = msgs.find((m) => m.role === "user").content;
  assert.ok(user.includes("补充要求"), "应有补充要求行");
  assert.ok(user.includes("潮汕商会2026年会回顾"), "应带上主题原文");
});
await t("hint 对短标题同样生效", () => {
  const msgs = ai.buildGenerateMessages("shortTitle", { hint: "揭阳商会换届大会" });
  const user = msgs.find((m) => m.role === "user").content;
  assert.ok(user.includes("揭阳商会换届大会"));
});
await t("hint 为空时不产生空行噪音", () => {
  const msgs = ai.buildGenerateMessages("title", { title: "测试标题" });
  const user = msgs.find((m) => m.role === "user").content;
  assert.ok(!user.includes("补充要求：\n"), "不该出现空的补充要求");
});
await t("hint 过长被截断（防超长）", () => {
  const long = "长".repeat(2000);
  const msgs = ai.buildGenerateMessages("title", { hint: long });
  const user = msgs.find((m) => m.role === "user").content;
  assert.ok(user.length < 1500, "素材不应超过字段上限太多");
});

console.log("\n=== 组件层：入口与取值 ===");
await t("表单有「内容主题」输入框并绑定 aiHint", () => {
  assert.ok(publish.includes('v-model="aiHint"'), "模板应绑定 aiHint");
  assert.ok(publish.includes("内容主题"), "应有中文标签");
});
await t("aiHint 在 data 中声明（Vue2 响应式必需）", () => {
  assert.ok(/aiHint:\s*""/.test(publish), "data 里必须声明 aiHint");
});
await t("getAiContext 把 aiHint 作为 hint 传出", () => {
  const ctx = publish.slice(publish.indexOf("getAiContext()"), publish.indexOf("getAiContext()") + 400);
  assert.ok(ctx.includes("hint: this.aiHint"), "应传 hint");
});
await t("切换视频时清空 aiHint（不同视频主题不能串）", () => {
  const openBlock = publish.slice(publish.indexOf("open(filePath)"), publish.indexOf("open(filePath)") + 600);
  assert.ok(openBlock.includes('this.aiHint = ""'), "open 时应重置");
});
await t("aiHint 不进 form（不会被当发布内容提交）", () => {
  // 提交时显式挑字段：确认 aiHint 没有被写进 form 或 submit 载荷
  const formBlock = publish.slice(publish.indexOf("form: {"), publish.indexOf("form: {") + 500);
  assert.ok(!formBlock.includes("aiHint"), "aiHint 不应在 form 对象里");
});

console.log("\n=== C 预留：设置里灰置 ===");
await t("AI 设置含「视频内容理解」占位", () => {
  assert.ok(settings.includes("视频内容理解"));
  assert.ok(settings.includes("即将支持"));
});
await t("占位明确不可用（aria-disabled + 灰样式）", () => {
  assert.ok(settings.includes('aria-disabled="true"'));
  assert.ok(/\.ai-coming[\s\S]{0,200}cursor:\s*not-allowed/.test(settings));
});
await t("占位文案指引当前替代方案", () => {
  assert.ok(settings.includes("内容主题"), "应告诉用户现在填内容主题");
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
