#!/usr/bin/env node
"use strict";

/**
 * 上游版本监控（独立脚本，可脱离应用运行）
 *
 * 作用：查上游仓库（Gitee gzlingyi_0/pubtw）有没有新版本，有就推钉钉群提醒我们自己合并。
 * 与客户端的更新检查完全无关——客户端只关心「我们自己的版本」，这里只关心「上游走到哪了」。
 *
 * 本脚本刻意不 import src/ 下任何模块，钉钉签名与消息拼装都在文件内自实现。
 * 原因：将来把上游检查从客户端摘掉（见 AGENTS.md 第 7 条）时，这个脚本要能原样接手，
 * 不能因为客户端重构而失效。
 *
 * 用法：
 *   node scripts/check-upstream.js              检查一次，有新版推钉钉
 *   node scripts/check-upstream.js --dry-run    只检查并打印，不发钉钉
 *   node scripts/check-upstream.js --force      忽略「已通知过」，强制再发一次
 *   node scripts/check-upstream.js --json       输出 JSON（给 CI 消费）
 *   node scripts/check-upstream.js --quiet      只在有新版本时输出
 *   node scripts/check-upstream.js --webhook <url> --secret <SEC...>
 *
 * 钉钉凭据来源优先级：命令行参数 > 环境变量 > 应用配置文件
 *   - 环境变量：DINGTALK_WEBHOOK / DINGTALK_SECRET（CI 用这个）
 *   - 配置文件：<userData>/dingtalk-settings.json（桌面应用设置页写入的）
 *     注意：若 webhook 被 Electron safeStorage 加密，本脚本无法解密，会提示改用环境变量。
 *
 * 退出码：0 正常（有无更新都算正常）、1 出错（配置/网络/发送失败）
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");

// 上游仓库：只改这里就能换监控目标
const UPSTREAM = {
  host: "gitee.com",
  owner: "gzlingyi_0",
  repo: "pubtw",
  latestApi: "/api/v5/repos/gzlingyi_0/pubtw/releases/latest",
  listApi: "/api/v5/repos/gzlingyi_0/pubtw/releases?page=1&per_page=20&direction=desc",
  // Gitee v5 的 release 对象没有 html_url，发布页得自己拼
  tagUrlBase: "https://gitee.com/gzlingyi_0/pubtw/releases",
};

const STATE_FILE = path.join(ROOT, ".upstream-state.json");
const FETCH_TIMEOUT_MS = 12000;
const SEND_TIMEOUT_MS = 8000;

// ────────────────────────────── 参数解析 ──────────────────────────────

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    force: false,
    json: false,
    quiet: false,
    webhook: "",
    secret: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run" || a === "-n") opts.dryRun = true;
    else if (a === "--force" || a === "-f") opts.force = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--quiet" || a === "-q") opts.quiet = true;
    else if (a === "--webhook") opts.webhook = String(argv[++i] || "").trim();
    else if (a === "--secret") opts.secret = String(argv[++i] || "").trim();
    else if (a === "--baseline") opts.baseline = String(argv[++i] || "").trim();
    else if (a === "--test") opts.test = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else {
      console.error(`未知参数：${a}`);
      opts.help = true;
    }
  }
  return opts;
}

function printHelp() {
  console.log(`
上游版本监控

用法：
  node scripts/check-upstream.js [选项]

选项：
  -n, --dry-run        只检查并打印结果，不发钉钉
  -f, --force          忽略「已通知过」，强制再发一次
      --json           以 JSON 输出结果（适合 CI）
  -q, --quiet          只在有新版本时输出
      --webhook <url>  直接指定钉钉 webhook（覆盖环境变量与配置文件）
      --secret <SEC..> 直接指定钉钉加签密钥
      --baseline <ver> 仅调试用：临时指定比较基线，不改 package.json
      --test           发一条明确标记的连通性测试消息，不查上游
  -h, --help           显示本帮助

钉钉凭据来源优先级：命令行参数 > 环境变量 > 应用配置文件
  DINGTALK_WEBHOOK / DINGTALK_SECRET
`);
}

// ────────────────────────────── 版本比较 ──────────────────────────────

/** 按段比较版本号，避免 parseInt 拼接错误（0.9.10 vs 0.9.9） */
function compareSemver(remoteRaw, localRaw) {
  const norm = (s) =>
    String(s || "")
      .replace(/^v/i, "")
      .trim()
      .split(".")
      .map((x) => parseInt(x, 10) || 0);
  const a = norm(remoteRaw);
  const b = norm(localRaw);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const da = a[i] || 0;
    const db = b[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

// ────────────────────────────── 读取基线 ──────────────────────────────

function readPackageJson() {
  const file = path.join(ROOT, "package.json");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// ────────────────────────────── 钉钉凭据 ──────────────────────────────

/** 桌面应用的 userData 目录候选（不同平台 / 打包前后目录名不同） */
function userDataCandidates() {
  const home = os.homedir();
  const names = ["晓裂变·发布", "matrix-video", "MatrixMedia"];
  const bases = [];
  if (process.platform === "darwin") {
    bases.push(path.join(home, "Library", "Application Support"));
  } else if (process.platform === "win32") {
    if (process.env.APPDATA) bases.push(process.env.APPDATA);
    bases.push(path.join(home, "AppData", "Roaming"));
  } else {
    bases.push(process.env.XDG_CONFIG_HOME || path.join(home, ".config"));
  }
  const out = [];
  for (const b of bases) for (const n of names) out.push(path.join(b, n));
  return out;
}

/** 解码应用配置文件里的凭据；safeStorage 加密的返回 null（脚本解不了） */
function decodeStored(value) {
  if (!value || !value.data) return "";
  if (value.enc === "safeStorage") return null;
  try {
    return Buffer.from(String(value.data), "base64").toString("utf8");
  } catch (_) {
    return "";
  }
}

function loadDingConfigFromFile() {
  for (const dir of userDataCandidates()) {
    const file = path.join(dir, "dingtalk-settings.json");
    if (!fs.existsSync(file)) continue;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (_) {
      continue;
    }
    const webhook = decodeStored(data.webhook);
    const secret = decodeStored(data.secret);
    if (webhook === null || secret === null) {
      return {
        found: true,
        file,
        encrypted: true,
        enabled: false,
        webhook: "",
        secret: "",
        events: data.events || {},
      };
    }
    return {
      found: true,
      file,
      encrypted: false,
      enabled: Boolean(data.enabled),
      webhook: webhook || "",
      secret: secret || "",
      events: data.events || {},
    };
  }
  return { found: false };
}

function resolveDingConfig(opts) {
  const fromFile = loadDingConfigFromFile();

  // 1) 命令行参数
  if (opts.webhook) {
    return {
      webhook: opts.webhook,
      secret: opts.secret || "",
      source: "命令行参数",
      enabled: true,
      events: {},
    };
  }
  // 2) 环境变量
  const envWebhook = String(process.env.DINGTALK_WEBHOOK || "").trim();
  if (envWebhook) {
    return {
      webhook: envWebhook,
      secret: String(process.env.DINGTALK_SECRET || "").trim(),
      source: "环境变量",
      enabled: true,
      events: {},
    };
  }
  // 3) 应用配置文件
  if (fromFile.found && fromFile.encrypted) {
    return {
      webhook: "",
      secret: "",
      source: "配置文件（已加密）",
      enabled: false,
      events: {},
      error:
        "配置文件中的 webhook 被 Electron safeStorage 加密，独立脚本无法解密。\n" +
        "  请改用环境变量：\n" +
        "    export DINGTALK_WEBHOOK='https://oapi.dingtalk.com/robot/send?access_token=...'\n" +
        "    export DINGTALK_SECRET='SEC...'",
    };
  }
  if (fromFile.found) {
    return {
      webhook: fromFile.webhook,
      secret: fromFile.secret,
      source: `配置文件 ${fromFile.file}`,
      enabled: fromFile.enabled,
      events: fromFile.events,
    };
  }
  return {
    webhook: "",
    secret: "",
    source: "未找到",
    enabled: false,
    events: {},
    error: "未找到钉钉配置。请设置 DINGTALK_WEBHOOK 环境变量，或先在桌面应用的设置页配置钉钉通知。",
  };
}

/** 钉钉加签：timestamp + "\n" + secret 做 HMAC-SHA256，base64 后拼到 URL */
function signWebhookUrl(webhook, secret, timestampMs) {
  const url = String(webhook || "").trim();
  const sec = String(secret || "").trim();
  if (!url || !sec) return url;
  const timestamp = String(timestampMs == null ? Date.now() : timestampMs);
  const stringToSign = timestamp + "\n" + sec;
  const sign = crypto.createHmac("sha256", sec).update(stringToSign).digest("base64");
  const u = new URL(url);
  u.searchParams.set("timestamp", timestamp);
  u.searchParams.set("sign", sign);
  return u.toString();
}

function buildUpstreamMessage({ baseline, latest, releaseName, releaseBody, releaseUrl }) {
  const esc = (v) => String(v == null ? "" : v).replace(/[|`*_<>\[\]]/g, " ").slice(0, 200);
  const lines = [
    "### 🆕 上游有新版本",
    "",
    `- 当前基线：v${esc(baseline)}`,
    `- 上游最新：v${esc(latest)}`,
  ];
  if (releaseName) lines.push(`- 版本名：${esc(releaseName)}`);
  if (releaseBody) {
    const body = String(releaseBody).replace(/\r/g, "").trim().slice(0, 500);
    if (body) lines.push("", "**更新说明**", "", body);
  }
  if (releaseUrl) lines.push("", `[查看发布页](${releaseUrl})`);
  lines.push("", "> 客户端不再提示用户更新，需自行决定是否合并出包。");
  return {
    msgtype: "markdown",
    markdown: { title: "上游有新版本", text: lines.join("\n") },
  };
}

async function sendDing(webhook, secret, payload) {
  const url = signWebhookUrl(webhook, secret, Date.now());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    let body = null;
    try {
      body = await res.json();
    } catch (_) {}
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    if (!body || body.errcode !== 0) {
      return { ok: false, error: `钉钉返回 errcode=${body && body.errcode} ${(body && body.errmsg) || ""}`.trim() };
    }
    return { ok: true };
  } catch (e) {
    const msg = e && e.name === "AbortError" ? "请求超时" : (e && e.message) || String(e);
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

// ────────────────────────────── 拉取上游 ──────────────────────────────

async function fetchJson(pathname) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`https://${UPSTREAM.host}${pathname}`, {
      headers: { "User-Agent": "XiaoLiebian-Fabu-UpstreamWatch", Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, data: await res.json() };
  } catch (e) {
    const msg = e && e.name === "AbortError" ? "请求超时" : (e && e.message) || String(e);
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

async function getUpstreamLatest() {
  const latest = await fetchJson(UPSTREAM.latestApi);
  if (latest.ok && latest.data && latest.data.id) return { ok: true, data: latest.data };

  // /latest 取不到（例如全部标成预发布）时退回列表第一条
  const list = await fetchJson(UPSTREAM.listApi);
  if (list.ok && Array.isArray(list.data) && list.data.length) {
    return { ok: true, data: list.data[0] };
  }
  const reason =
    (!latest.ok && (latest.error || `HTTP ${latest.status}`)) ||
    (!list.ok && (list.error || `HTTP ${list.status}`)) ||
    "上游未返回任何 Release";
  return { ok: false, error: reason };
}

// ────────────────────────────── 通知去重 ──────────────────────────────

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch (_) {
    return {};
  }
}

function writeState(patch) {
  try {
    const next = { ...readState(), ...patch };
    fs.writeFileSync(STATE_FILE, JSON.stringify(next, null, 2) + "\n");
  } catch (e) {
    console.warn(`⚠️  写入状态文件失败（不影响结果）：${e.message}`);
  }
}

// ────────────────────────────── 主流程 ──────────────────────────────

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return 0;
  }

  const say = (s) => {
    // --json 时只允许 JSON 出现在 stdout，否则下游解析会失败
    if (!opts.quiet && !opts.json) console.log(s);
  };

  // --test：只验证钉钉连通性，不查上游、不写状态文件
  if (opts.test) {
    const ding = resolveDingConfig(opts);
    if (!ding.enabled || !ding.webhook) {
      console.error(`❌ 钉钉未就绪（来源：${ding.source}）`);
      if (ding.error) console.error(`   ${ding.error}`);
      return 1;
    }
    const payload = {
      msgtype: "markdown",
      markdown: {
        title: "上游监控连通性测试",
        text: [
          "### 🔧 上游监控 · 连通性测试",
          "",
          "这是一条测试消息，收到即表示 `scripts/check-upstream.js` 可以正常推送。",
          "",
          `- 触发时间：${new Date().toLocaleString("zh-CN")}`,
          `- 凭据来源：${ding.source}`,
        ].join("\n"),
      },
    };
    const sent = await sendDing(ding.webhook, ding.secret, payload);
    if (!sent.ok) {
      console.error(`❌ 测试消息发送失败：${sent.error}`);
      return 1;
    }
    say(`✅ 测试消息已发送（来源：${ding.source}）`);
    return 0;
  }

  const pkg = readPackageJson();
  // --baseline 仅供调试：模拟「上游比基线新」的通知路径，不改 package.json
  const baseline = String(opts.baseline || pkg.upstreamBase || "")
    .replace(/^v/i, "")
    .trim();
  if (!baseline) {
    console.error("❌ package.json 里没有 upstreamBase，无法判断上游是否有新版本。");
    return 1;
  }

  say(`上游监控 · 当前基线 v${baseline} · 对外版本 v${pkg.version || "?"}`);

  const latest = await getUpstreamLatest();
  if (!latest.ok) {
    console.error(`❌ 拉取上游 Release 失败：${latest.error}`);
    return 1;
  }

  const tag = String(latest.data.tag_name || latest.data.name || "").replace(/^v/i, "");
  const cmp = compareSemver(tag, baseline);
  const hasUpdate = cmp > 0;
  const releaseUrl = `${UPSTREAM.tagUrlBase}/tag/v${tag}`;

  const result = {
    baseline,
    upstreamVersion: tag,
    hasUpdate,
    releaseName: latest.data.name || latest.data.tag_name || "",
    releaseUrl,
    notified: false,
    message: "",
  };

  if (!hasUpdate) {
    result.message = `上游无新版本（最新 v${tag}，基线 v${baseline}）`;
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else say(`✅ 上游无新版本（最新 v${tag}，基线 v${baseline}）`);
    writeState({ lastCheckedAt: Date.now(), lastSeenVersion: tag });
    return 0;
  }

  // 有更新：先去重
  const state = readState();
  if (!opts.force && state.lastNotifiedVersion === tag) {
    result.message = `上游 v${tag} 已通知过，跳过（--force 可强制重发）`;
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else say(`⏭️  上游 v${tag} 已通知过，跳过（加 --force 可强制重发）`);
    writeState({ lastCheckedAt: Date.now(), lastSeenVersion: tag });
    return 0;
  }

  if (opts.dryRun) {
    result.message = "dry-run：未发送";
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else {
      say(`🆕 上游有新版本：v${tag}（基线 v${baseline}）`);
      say(`   发布页：${releaseUrl}`);
      say("   --dry-run 模式，未发送钉钉");
    }
    return 0;
  }

  const ding = resolveDingConfig(opts);
  if (!ding.enabled || !ding.webhook) {
    console.error(`❌ 钉钉未就绪（来源：${ding.source}）`);
    if (ding.error) console.error(`   ${ding.error}`);
    result.message = "钉钉未配置，未发送";
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    return 1;
  }
  if (ding.events && ding.events.update === false) {
    say("⏭️  钉钉配置里关闭了「上游版本更新」事件，跳过发送");
    result.message = "事件已关闭";
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  const payload = buildUpstreamMessage({
    baseline,
    latest: tag,
    releaseName: result.releaseName,
    releaseBody: latest.data.body || "",
    releaseUrl,
  });
  const sent = await sendDing(ding.webhook, ding.secret, payload);

  if (!sent.ok) {
    console.error(`❌ 钉钉发送失败：${sent.error}`);
    result.message = `发送失败：${sent.error}`;
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    return 1;
  }

  result.notified = true;
  result.message = `已推送钉钉（来源：${ding.source}）`;
  writeState({
    lastNotifiedVersion: tag,
    lastNotifiedAt: Date.now(),
    lastCheckedAt: Date.now(),
    lastSeenVersion: tag,
  });

  if (opts.json) console.log(JSON.stringify(result, null, 2));
  else {
    say(`🆕 上游有新版本：v${tag}（基线 v${baseline}）`);
    say(`   发布页：${releaseUrl}`);
    say(`   ✅ 已推送钉钉（来源：${ding.source}）`);
  }
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error("❌ 脚本异常：", (e && e.stack) || e);
    process.exit(1);
  });
