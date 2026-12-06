"use strict";
/**
 * 防止「账号数据页」与「媒体平台管理页」侧边栏显示名不一致的回归。
 *
 * 历史 bug：数据页路由 meta 只有 {title, phone, pt, accountKey}，
 * 缺 displayName/accountName，导致 SidebarItem 的 recordAccountNameOf(meta)
 * 拿不到真名，只显示平台名；而媒体平台管理页 meta 展开了完整记录。
 */
import assert from "assert";
import fs from "fs";
import path from "path";

const file = path.resolve("src/renderer/store/permission.js");
const src = fs.readFileSync(file, "utf-8");

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
};

console.log("=== 数据页路由 meta 必须携带显示字段 ===");
t("meta 里透传 displayName", () => {
  const m = src.match(/meta:\s*\{\s*title:\s*pt,[\s\S]{0,300}?displayName:\s*childMeta\.displayName/s);
  assert.ok(m, "数据页 statsChildren 的 meta 应包含 displayName: childMeta.displayName");
});
t("meta 里透传 accountName", () => {
  assert.ok(/accountName:\s*childMeta\.accountName/.test(src));
});
t("从 childMeta 而非空对象取值", () => {
  assert.ok(/const childMeta\s*=\s*child\.meta/.test(src));
  assert.ok(/recordAccountKeyOf\(childMeta\)/.test(src));
});


console.log("\n=== 添加账号后跳转到新账号（而非第一条）===");
const nav = fs.readFileSync(path.resolve("src/renderer/layout/components/Navbar.vue"), "utf-8");
t("跳转用 accountKey 精确匹配，不硬编码 [0]", () => {
  assert.ok(!/targetPath\s*=\s*accountRoutes\[0\]\.path/.test(nav), "不能再硬编码第一条");
  assert.ok(nav.includes('String(m.accountKey || "") === accountKey'), "应按 accountKey 精确匹配新账号");
});

console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
