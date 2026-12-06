"use strict";
/**
 * 采集/登录错误分类（唯一入口）。
 *
 * 历史 bug：三处界面各写正则，把 `post_list: request failed`（网络层）误报成
 * "登录态失效，建议重新登录"，导致用户反复白扫码、诊断方向一次次跑偏。
 *
 * 分类依据（看错误前缀，不看模糊关键词）：
 *   - 登录失效：明确的 NOT_LOGGED_IN / 登录态已失效 / errCode 属未授权码
 *   - 网络失败：fetch 抛错留下的 "request failed"（采集端已重试 3 次）
 *   - 平台接口：fans_trend: / post_list: + 具体 errMsg（平台返回的业务错误）
 *   - 未知：原样展示，不误导
 */

/** @returns {'login'|'network'|'fans-trend'|'post-list'|'unknown'} */
export function classifyError(text) {
  const raw = String(text || "").trim();
  if (!raw) return "unknown";
  // 登录失效：只有明确声明才归类，绝不用 "request failed" 推断。
  // 300330/300334 是视频号「会话作废」错误码——平台 errMsg 常写成 "request failed"，
  // 必须靠 errCode 识别，否则会被下面的网络分支误判成「重试就好」。
  if (/NOT_LOGGED_IN|登录态已失效|会话已失效|登录已过期/i.test(raw)) return "login";
  if (/errCode\s*[:：]?\s*(300330|300334)\b/i.test(raw) || /\b(300330|300334)\b/.test(raw)) return "login";
  // 网络错误优先：无论前面挂哪个接口名，"request failed" 都是 fetch 层错误，
  // 不是平台返回的 errMsg，一律按网络问题处理（不引导扫码）
  if (/request failed/i.test(raw)) return "network";
  // 平台业务错误（有具体接口名 + errMsg）
  if (/fans_trend:/i.test(raw)) return "fans-trend";
  if (/post_list:/i.test(raw)) return "post-list";
  return "unknown";
}

/** 错误 → 用户可读提示（登录失效才引导扫码，其余一律不引导） */
export function friendlyErrorText(text) {
  const raw = String(text || "").trim();
  if (!raw) return "";
  switch (classifyError(raw)) {
    case "login":
      return "登录态已失效，请在「媒体平台管理」重新登录该账号";
    case "network":
      return "网络请求失败（已自动重试），请稍后重试同步；登录状态正常";
    case "fans-trend":
      return "粉丝趋势接口返回错误，作品数据不受影响；可稍后重试同步";
    case "post-list":
      return "作品列表接口返回错误（平台侧），请稍后重试同步；登录状态正常";
    default:
      return raw;
  }
}
