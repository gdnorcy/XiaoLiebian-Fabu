"use strict";

import crypto from "crypto";

/**
 * 钉钉群机器人通知的纯逻辑（主进程 / 测试共用，不依赖 Electron）。
 *
 * 设计原则：
 *   - webhook 含 token，属敏感信息：发送失败只记录，绝不把 webhook 回显到界面/日志
 *   - 失败静默：通知是附加功能，任何异常都不能影响主流程（发布/采集/登录）
 *   - markdown 消息：钉钉机器人 msgtype=markdown，纯文本兜底
 */

/** 系统显示名：钉钉消息里统一用它，避免各事件各写一份导致不一致 */
export const APP_NAME = "晓裂变 · 发布";

export const DING_EVENTS = ["publish", "login", "stats", "schedule", "update"];

export const DING_EVENT_LABELS = {
  publish: "发布成功/失败",
  login: "登录态失效",
  stats: "数据统计同步完成",
  schedule: "定时发布提醒",
  update: "上游版本更新",
};

export const DEFAULT_DING_CONFIG = {
  enabled: false,
  webhook: "",
  secret: "",
  events: { publish: true, login: true, stats: true, schedule: true, update: true },
};

/** 规范化配置（渲染层传入的可能缺字段） */
export function normalizeDingConfig(raw) {
  const c = raw && typeof raw === "object" ? raw : {};
  const webhook = String(c.webhook || "").trim();
  const events = {};
  for (const key of DING_EVENTS) {
    const v = c.events && c.events[key];
    events[key] = v === undefined ? true : Boolean(v);
  }
  return {
    enabled: Boolean(c.enabled) && Boolean(webhook),
    webhook,
    events,
  };
}

/** 校验 webhook 是否为合法钉钉机器人地址 */
export function validateWebhook(url) {
  const s = String(url || "").trim();
  if (!s) return "请填写 Webhook 地址";
  let parsed;
  try {
    parsed = new URL(s);
  } catch (_) {
    return "地址格式不正确，应以 https:// 开头";
  }
  if (parsed.protocol !== "https:" || !parsed.hostname.endsWith("dingtalk.com")) {
    return "钉钉机器人地址应为 https://oapi.dingtalk.com/... 或 https://dingtalk.com/...";
  }
  return "";
}

/**
 * 钉钉「签名加密」安全策略：生成签名 URL。
 * 算法（官方文档）：把 timestamp + "\n" + secret 用 HMAC-SHA256 加密，
 * base64 后 URL 编码，拼到 webhook 的 &timestamp= 与 &sign= 参数上。
 *
 * @param {string} webhook 原始 webhook（含 access_token）
 * @param {string} secret SEC 开头的加签密钥
 * @param {number} timestampMs 毫秒时间戳（默认当前；测试可传固定值）
 * @returns {string} 带签名的完整 URL；secret 为空时原样返回 webhook
 */
export function signWebhookUrl(webhook, secret, timestampMs) {
  const url = String(webhook || "").trim();
  const sec = String(secret || "").trim();
  if (!url || !sec) return url;
  const timestamp = String(timestampMs == null ? Date.now() : timestampMs);
  const stringToSign = timestamp + "\n" + sec;
  const sign = crypto
    .createHmac("sha256", sec)
    .update(stringToSign)
    .digest("base64");
  const u = new URL(url);
  u.searchParams.set("timestamp", timestamp);
  u.searchParams.set("sign", sign);
  return u.toString();
}

/**
 * 构造钉钉 markdown 消息体。
 * @param {string} event 事件类型
 * @param {object} data 事件数据（各事件自定义字段）
 */
export function buildDingMessage(event, data) {
  const d = data && typeof data === "object" ? data : {};
  const esc = (v) => String(v == null ? "" : v).replace(/[|`*_<>\[\]]/g, " ").slice(0, 200);
  const titleMap = {
    publish: "发布结果通知",
    login: "登录态失效提醒",
    stats: "数据同步完成",
    schedule: "定时发布提醒",
    update: "上游有新版本",
    // test 不在 DING_EVENTS 里：它只由「测试发送」强制触发，设置页不出现开关
    test: "钉钉通知测试",
  };
  const title = titleMap[event] || `${APP_NAME} 通知`;
  let lines = [];

  if (event === "publish") {
    const ok = Boolean(d.success);
    lines = [
      `### ${ok ? "✅ 发布成功" : "❌ 发布失败"}`,
      "",
      `- 平台：${esc(d.platform)}`,
      `- 账号：${esc(d.account)}`,
      `- 标题：${esc(d.title)}`,
      `- 模式：${esc(d.mode || "发布")}`,
    ];
    if (!ok && d.error) lines.push(`- 失败原因：${esc(d.error)}`);
  } else if (event === "login") {
    lines = [
      "### ⚠️ 登录态失效",
      "",
      `- 平台：${esc(d.platform)}`,
      `- 账号：${esc(d.account)}`,
      `- 原因：${esc(d.reason || "需要重新扫码登录")}`,
      "",
      "请到应用内「媒体平台管理」重新扫码。",
    ];
  } else if (event === "stats") {
    lines = [
      "### 📊 数据同步完成",
      "",
      `- 成功：${esc(d.successCount)} 个账号`,
      `- 失败：${esc(d.failedCount)} 个账号`,
    ];
    // 成功明细：账号多时只列前 10 个，避免消息过长
    if (Array.isArray(d.succeeded) && d.succeeded.length) {
      const list = d.succeeded.slice(0, 10).map(esc);
      const more = d.succeeded.length > 10 ? ` 等 ${d.succeeded.length} 个账号` : "";
      lines.push(`- 成功明细：${list.join("、")}${more}`);
    }
    if (d.failed && d.failed.length) {
      lines.push(`- 失败明细：${d.failed.map(esc).join("、")}`);
    }
  } else if (event === "schedule") {
    lines = [
      "### ⏰ 定时发布提醒",
      "",
      `- 平台：${esc(d.platform)}`,
      `- 账号：${esc(d.account)}`,
      `- 标题：${esc(d.title)}`,
      `- 状态：${esc(d.status)}`,
    ];
  } else if (event === "test") {
    // 连通性测试：必须一眼看出是测试。
    // 早期这里借用 login 事件发测试消息，结果群里的测试消息长得像真的「登录态失效」，
    // 还会附带「请重新扫码」的提示，容易让人误判有账号掉线。
    lines = [
      "### 🔧 钉钉通知测试",
      "",
      `- 系统：${esc(d.appName || APP_NAME)}`,
      `- 时间：${esc(d.time)}`,
      `- 说明：收到这条消息，说明钉钉通知已配置成功`,
    ];
  } else if (event === "update") {
    // 上游（原仓库）发了新版本：只通知运营，客户端不弹任何东西。
    // 是否合并、要不要出包由人决定，程序不自动下载安装包。
    const has = Boolean(d.hasUpdate);
    lines = [
      `### ${has ? "🆕 上游有新版本" : "✅ 上游无新版本"}`,
      "",
      `- 当前基线：v${esc(d.currentVersion)}`,
      `- 上游最新：v${esc(d.latestVersion || d.currentVersion)}`,
    ];
    if (has && d.releaseName) lines.push(`- 版本名：${esc(d.releaseName)}`);
    if (has && d.releaseBody) {
      const body = String(d.releaseBody).replace(/\r/g, "").trim().slice(0, 500);
      if (body) lines.push("", "**更新说明**", "", body);
    }
    if (has && d.url) lines.push("", `[查看发布页](${d.url})`);
    if (has) lines.push("", "> 客户端不再提示用户更新，需自行决定是否合并出包。");
  } else {
    lines = ["### " + title, "", ...Object.entries(d).map(([k, v]) => `- ${esc(k)}：${esc(v)}`)];
  }

  const text = lines.join("\n");
  return {
    msgtype: "markdown",
    markdown: { title, text },
  };
}

/** 是否应该发送该事件（总开关 + 事件开关 + webhook 非空） */
export function shouldNotify(config, event) {
  const c = normalizeDingConfig(config);
  return c.enabled && Boolean(c.webhook) && DING_EVENTS.includes(event) && c.events[event] !== false;
}
