const PREFIX = "accountLogin:";

export function setAccountLoginFlag(flagName, expiresAtMs) {
  if (!flagName) return;
  const exp = expiresAtMs || Date.now() + 10 * 365 * 864e5;
  localStorage.setItem(PREFIX + flagName, JSON.stringify({ ok: true, exp }));
}

export function clearAccountLoginFlag(flagName) {
  if (!flagName) return;
  localStorage.removeItem(PREFIX + flagName);
}

export function isAccountLoginFlagSet(flagName) {
  if (!flagName) return false;
  try {
    const raw = localStorage.getItem(PREFIX + flagName);
    if (!raw) return false;
    const { ok, exp } = JSON.parse(raw);
    if (!ok) return false;
    if (exp && Date.now() > exp) {
      localStorage.removeItem(PREFIX + flagName);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 统一处理 getCookie 探测结果（登录态判定的唯一入口）。
 *
 * 三态语义（对应 getCookie.js buildReply / 进程内判定 / catch 分支）：
 *   - success=false            → 探测本身失败（网络/窗口/超时），不是未登录：保留原标记
 *   - success=true, result 非空 → 已登录：写入标记
 *   - success=true, result 空   → 明确未登录：清除标记
 *
 * 历史 bug：三处调用方（permission.js / LocalVideoPublish / LocalArticlePublish）
 * 各自把 success=false 当未登录清标记，网络一抖就误报「❌重新登录」逼用户白扫码。
 * 统一到这里后，任何调用方都不会再判错。
 *
 * @param {object} data getCookie-done 的 payload
 * @param {string} fallbackFlagName data.flagName 缺失时的兜底
 * @returns {'logged-in'|'logged-out'|'probe-failed'} 处理结果，便于调用方记日志
 */
export function applyLoginProbeResult(data, fallbackFlagName) {
  const flagName = String((data && data.flagName) || fallbackFlagName || "");
  if (!data || data.success === false) {
    // 探测失败：保留原标记，绝不误判为未登录
    return "probe-failed";
  }
  const result = String(data.result || "");
  if (result) {
    setAccountLoginFlag(flagName, data.loginExpiresAtMs);
    return "logged-in";
  }
  clearAccountLoginFlag(flagName);
  return "logged-out";
}
