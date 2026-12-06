"use strict";
/**
 * 视频号保活的状态机（纯逻辑，不依赖 Electron，便于单测）。
 *
 * 规则：
 *   - ok：从非 ok 变为 ok 时记 since（本次在线起始）；一直 ok 只刷新 checkedAt
 *   - out：仅在「刚掉线」（上一次不是 out）时要求通知，并带保持时长
 *   - unknown：只刷新 checkedAt，不改 status（网络抖动不误报掉线）
 */

/**
 * 应用一次保活结果到状态表（纯函数，便于单测）。
 * 规则：
 *   - ok：从非 ok 变为 ok 时记 since；一直 ok 只刷新 checkedAt
 *   - out：仅在「刚掉线」（上一次不是 out）时要求通知；带保持时长
 *   - unknown：只刷新 checkedAt，不改 status（网络抖动不误报）
 * @returns {{ next: object, shouldNotify: boolean, keptHours: string }}
 */
export function applyKeepAliveResult(prev, result, nowMs) {
  const prevState = prev || {};
  const base = { name: result.name || prevState.name || "" };

  if (result.status === "ok") {
    const since = prevState.status === "ok" ? prevState.since : nowMs;
    return {
      next: { ...base, status: "ok", since, checkedAt: nowMs },
      shouldNotify: false,
      keptHours: "",
    };
  }

  if (result.status === "out") {
    const since = prevState.status === "ok" ? prevState.since : 0;
    const keptHours = since ? ((nowMs - since) / 3600e3).toFixed(1) : "";
    return {
      next: {
        ...base,
        status: "out",
        since: 0,
        lastOutAt: nowMs,
        checkedAt: nowMs,
        reason: result.reason || "",
      },
      shouldNotify: prevState.status !== "out",
      keptHours,
    };
  }

  // unknown
  return {
    next: { ...prevState, ...base, checkedAt: nowMs, lastUnknown: result.reason || "" },
    shouldNotify: false,
    keptHours: "",
  };
}
