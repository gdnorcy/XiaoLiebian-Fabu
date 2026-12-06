"use strict";
/**
 * 一键生成：覆盖字段正确、不含封面、顺序合理、失败不中断、版面结构。
 * 组件编排逻辑用静态断言（Vue 组件无法在纯 Node 渲染）。
 */
import assert from "assert";
import fs from "fs";

const f = fs.readFileSync("src/renderer/components/LocalVideoPublish.vue", "utf-8");
const body = f.slice(f.indexOf("async aiGenerateAll"), f.indexOf("async aiGenerateAll") + 3000);

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log("=== 覆盖的字段 ===");
await t("包含标题 / 简介 / 标签 / 短标题四项", () => {
  for (const k of ['kind: "title"', 'kind: "body"', 'kind: "tags"', 'kind: "shortTitle"']) {
    assert.ok(body.includes(k), `缺少 ${k}`);
  }
});
await t("不包含封面（封面需弹保存框，走独立按钮）", () => {
  assert.ok(!/kind:\s*"cover"/.test(body), "一键生成不能含 cover");
});
await t("顺序：标题在简介前，简介在短标题前", () => {
  const iTitle = body.indexOf('kind: "title"');
  const iBody = body.indexOf('kind: "body"');
  const iShort = body.indexOf('kind: "shortTitle"');
  assert.ok(iTitle < iBody, "标题应先于简介（简介可呼应标题）");
  assert.ok(iBody < iShort, "短标题应最后（可参考前文）");
});

console.log("\n=== 健壮性 ===");
await t("单字段失败不中断，收集到 failed", () => {
  assert.ok(/failed\.push/.test(body), "应收集失败项");
  assert.ok(/for \(let i = 0; i < tasks\.length; i\+\+\)/.test(body), "应逐项循环");
});
await t("防重复点击", () => {
  assert.ok(/if \(this\.aiAllLoading\) return;/.test(body));
});
await t("有进度反馈（done/total）", () => {
  assert.ok(/aiAllProgress = \{ done: i \+ 1, total: tasks\.length \}/.test(body));
});
await t("弹窗关闭/重发时中止后续", () => {
  assert.ok(/aiAllRequestId !== runId/.test(body));
});
await t("每项都用最新 context（后项能参考前项结果）", () => {
  assert.ok(/const context = \(\) => this\.getAiContext\(\)/.test(body), "context 应为函数延迟求值");
  assert.ok(/generateAiContent\(t\.kind, context\(\)/.test(body), "调用时应实时取值");
});

console.log("\n=== 界面与版面 ===");
await t("有「一键生成所有」按钮并绑定方法", () => {
  assert.ok(f.includes("一键生成所有"));
  assert.ok(f.includes('@click="aiGenerateAll"'));
});
await t("按钮文案提示封面需单独生成", () => {
  assert.ok(/封面需单独生成/.test(f), "应说明封面不在批量内");
});
await t("标签宽度够放「视频号短标题」", () => {
  assert.ok(/label-width="96px"/.test(f), "88px 对 6 字标签偏挤");
});
await t("名称/内容主题右边缘与带按钮输入框对齐", () => {
  assert.ok(f.includes('class="field-align-ai"'));
  assert.ok(/\.field-align-ai \.el-form-item__content\s*\{[\s\S]{0,60}padding-right: 94px/.test(f));
});
await t("AI 按钮固定宽度（纵向对齐）", () => {
  assert.ok(/\.ai-generate-btn\s*\{[\s\S]{0,80}min-width: 84px/.test(f));
});
await t("简介改用自适应高度（不再固定 4 行留白）", () => {
  assert.ok(/autosize/.test(f));
});
await t("字段间距统一 18px", () => {
  assert.ok(/\.el-form-item\s*\{[\s\S]{0,60}margin-bottom: 18px/.test(f));
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
