"use strict";

/**
 * 视频号登录保活开关（用户在「AI 设置」页切换）。
 *
 * 这里要区分两套机制，它们可以并存：
 *   - loginHealthCheck：巡检 + 探测，判断有没有掉线（30 分钟一轮，覆盖全部平台）
 *   - sphKeepAlive：主动打开视频号创作者中心后台页，让 sessionid 保持活跃
 *     （60 分钟一轮，仅视频号）
 *
 * 巡检是被动发现，保活是主动维持。默认只开巡检；保活需要用户显式开启，
 * 因为它会周期性开隐藏窗口，有资源成本。
 */

import fs from "fs";
import path from "path";
import { app } from "electron";

const FILE_NAME = "keepalive-settings.json";

export const DEFAULT_KEEPALIVE_SETTINGS = {
  // 默认关闭：开隐藏窗口有资源成本，不替用户默认决定
  enabled: false,
};

function filePath() {
  return path.join(app.getPath("userData"), FILE_NAME);
}

export function readKeepAliveSettings() {
  try {
    const data = JSON.parse(fs.readFileSync(filePath(), "utf8"));
    return {
      ...DEFAULT_KEEPALIVE_SETTINGS,
      enabled: Boolean(data && data.enabled),
    };
  } catch (_) {
    return { ...DEFAULT_KEEPALIVE_SETTINGS };
  }
}

export function writeKeepAliveSettings(patch) {
  const next = { ...readKeepAliveSettings(), ...(patch || {}) };
  const target = filePath();
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = target + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
    fs.renameSync(tmp, target);
  } catch (e) {
    return { ok: false, error: (e && e.message) || "写入配置失败" };
  }
  return { ok: true, data: next };
}
