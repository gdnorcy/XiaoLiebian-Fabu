"use strict";

import fs from "fs";
import path from "path";
import {
  DEFAULT_DING_CONFIG,
  normalizeDingConfig,
  buildDingMessage,
  shouldNotify,
  signWebhookUrl,
} from "../../shared/dingTalk.js";

/**
 * 钉钉群机器人通知服务（仅主进程）。
 *
 * - 配置：<userData>/dingtalk-settings.json，权限 0600，原子写入
 * - webhook 含 token：用 Electron safeStorage 加密（不可用时 base64 兜底）
 * - 对渲染层只返回打码后的 webhook，明文只在发送时解密
 * - 发送失败静默：通知是附加功能，绝不抛错影响主流程
 * - 网络超时 8 秒，避免拖慢发布/采集
 */
const FILE_VERSION = 1;
const SEND_TIMEOUT_MS = 8000;

function emptyData() {
  return { version: FILE_VERSION, enabled: false, webhook: null, secret: null, events: DEFAULT_DING_CONFIG.events };
}

export function maskWebhook(url) {
  const s = String(url || "");
  if (!s) return "";
  try {
    const u = new URL(s);
    const token = u.searchParams.get("access_token") || "";
    if (token) {
      u.searchParams.set("access_token", token.slice(0, 4) + "***" + token.slice(-4));
      return u.toString();
    }
  } catch (_) {}
  if (s.length <= 16) return "***";
  return s.slice(0, 12) + "***" + s.slice(-8);
}

export function createDingNotifier({
  filePath,
  safeStorage = null,
  fileSystem = fs,
  fetchImpl = null,
  now = () => Date.now(),
} = {}) {
  if (!filePath) throw new Error("缺少钉钉配置文件路径");

  function canEncrypt() {
    try {
      return Boolean(safeStorage && safeStorage.isEncryptionAvailable());
    } catch (_) {
      return false;
    }
  }

  function encodeSecret(plain) {
    if (!plain) return null;
    if (canEncrypt()) {
      return { enc: "safeStorage", data: safeStorage.encryptString(plain).toString("base64") };
    }
    return { enc: "plain", data: Buffer.from(plain, "utf8").toString("base64") };
  }

  function decodeSecret(stored) {
    if (!stored || !stored.data) return "";
    const buf = Buffer.from(String(stored.data), "base64");
    if (stored.enc === "safeStorage") {
      if (!canEncrypt()) return "";
      try {
        return safeStorage.decryptString(buf);
      } catch (_) {
        return "";
      }
    }
    return buf.toString("utf8");
  }

  function read() {
    let raw;
    try {
      raw = fileSystem.readFileSync(filePath, "utf8");
    } catch (error) {
      if (error && error.code === "ENOENT") return emptyData();
      return emptyData();
    }
    try {
      const data = JSON.parse(raw);
      return {
        version: FILE_VERSION,
        enabled: Boolean(data.enabled),
        webhook: data.webhook || null,
        secret: data.secret || null,
        events: { ...DEFAULT_DING_CONFIG.events, ...(data.events || {}) },
      };
    } catch (_) {
      return emptyData();
    }
  }

  function write(data) {
    const dir = path.dirname(filePath);
    if (!fileSystem.existsSync(dir)) fileSystem.mkdirSync(dir, { recursive: true });
    const tmp = filePath + ".tmp";
    fileSystem.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fileSystem.renameSync(tmp, filePath);
    try {
      fileSystem.chmodSync(filePath, 0o600);
    } catch (_) {}
  }

  /** 渲染层读取：webhook 打码，不泄露 token */
  function getConfig() {
    const data = read();
    const plain = decodeSecret(data.webhook);
    return {
      enabled: data.enabled,
      webhook: maskWebhook(plain),
      hasWebhook: Boolean(plain),
      hasSecret: Boolean(decodeSecret(data.secret)),
      secretSet: Boolean(data.secret),
      events: data.events,
      encrypted: Boolean(data.webhook && data.webhook.enc === "safeStorage"),
    };
  }

  /** 渲染层保存：webhook 为空字符串表示"保持原值"（打码值回传时不覆盖） */
  function saveConfig(input) {
    const c = normalizeDingConfig(input);
    const data = read();
    let webhook = data.webhook;
    const rawWebhook = String(input && input.webhook != null ? input.webhook : "").trim();
    if (rawWebhook && !rawWebhook.includes("***")) {
      webhook = encodeSecret(rawWebhook);
    } else if (input && input.webhook === "") {
      webhook = null;
    }
    // secret：非空且非打码值才更新；空串表示清空；未传则保留
    let secret = data.secret;
    const rawSecret = String(input && input.secret != null ? input.secret : "").trim();
    if (rawSecret && !rawSecret.includes("***")) {
      secret = encodeSecret(rawSecret);
    } else if (input && input.secret === "") {
      secret = null;
    }
    write({
      version: FILE_VERSION,
      enabled: c.enabled && Boolean(webhook),
      webhook,
      secret,
      events: input && input.events ? { ...data.events, ...c.events } : data.events,
    });
    return getConfig();
  }

  function getWebhook() {
    return decodeSecret(read().webhook);
  }

  function getSecret() {
    return decodeSecret(read().secret);
  }

  /**
   * 发送通知。失败静默，返回 {ok, error?}。
   * @param {string} event 事件类型
   * @param {object} data 事件数据
   * @param {boolean} force 忽略事件开关（用于"测试发送"）
   */
  async function notify(event, data, { force = false } = {}) {
    const config = read();
    if (!config.enabled) return { ok: false, error: "通知未启用" };
    if (!force && !shouldNotify(config, event)) return { ok: false, error: "该事件未开启通知" };
    const webhook = decodeSecret(config.webhook);
    if (!webhook) return { ok: false, error: "未配置 Webhook" };
    // 签名加密策略：拼 timestamp + sign；无 secret 时原样使用
    const signedUrl = signWebhookUrl(webhook, decodeSecret(config.secret), now());

    const body = buildDingMessage(event, data || {});
    const doFetch = fetchImpl || globalThis.fetch;
    if (typeof doFetch !== "function") return { ok: false, error: "运行环境不支持网络请求" };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
    try {
      const res = await doFetch(signedUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      let payload = null;
      try {
        payload = await res.json();
      } catch (_) {}
      const ok = Boolean(res.ok && payload && payload.errcode === 0);
      if (!ok) {
        return { ok: false, error: `钉钉返回错误 ${payload && payload.errcode != null ? payload.errcode : res.status}` };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e && e.message ? e.message : String(e)).slice(0, 100) };
    } finally {
      clearTimeout(timer);
    }
  }

  return { getConfig, saveConfig, getWebhook, getSecret, notify };
}
