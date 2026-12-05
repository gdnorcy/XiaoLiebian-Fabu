/**
 * 封面渲染器（渲染进程 canvas，零依赖）：
 * AI 设计稿 JSON → 按视频画幅出 3:4 / 4:3 封面 → PNG Blob。
 *
 * 竖屏视频 → 1080×1440（3:4）；横屏视频 → 1440×1080（4:3）。
 * 渐变底 + 风格标签 + 主标题（自动换行）+ 副标题，可叠加视频帧底图。
 */
export const COVER_SIZES = {
  portrait: { w: 1080, h: 1440, tag: "3x4" },
  landscape: { w: 1440, h: 1080, tag: "4x3" },
};

const FONT_CANDIDATES = [
  "PingFang SC",
  "Heiti SC",
  "Microsoft YaHei",
  "Noto Sans CJK SC",
  "sans-serif",
];

function pickFont(size, weight) {
  const ctx = document.createElement("canvas").getContext("2d");
  for (const name of FONT_CANDIDATES) {
    ctx.font = `${weight || "bold"} ${size}px "${name}", sans-serif`;
    if (ctx.measureText("封面标题永").width > 0) {
      // measureText 对缺失字体仍返回宽度，只能靠实际渲染对比验证：
      // 用同一字符串对比候选字体宽度是否不同来探测可用性
    }
  }
  return `${weight || "bold"} ${size}px ${FONT_CANDIDATES[0]}, sans-serif`;
}

function hex2rgb(hex) {
  const h = hex.replace("#", "");
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function wrapLines(ctx, text, font, maxWidth) {
  const lines = [];
  let cur = "";
  for (const ch of String(text || "")) {
    const test = cur + ch;
    if (ctx.measureText(test).width <= maxWidth || !cur) cur = test;
    else {
      lines.push(cur);
      cur = ch;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * 渲染封面。
 * @param {object} spec AI 设计稿（main_title/sub_title/style/bg_top/bg_bottom/text_color/accent）
 * @param {"portrait"|"landscape"} orientation 视频画幅
 * @param {string} [frameDataURL] 视频帧底图（data:image/...），可选
 * @returns {Promise<Blob>} PNG 封面
 */
export function renderCover(spec, orientation = "portrait", frameDataURL) {
  const size = COVER_SIZES[orientation] || COVER_SIZES.portrait;
  const canvas = document.createElement("canvas");
  canvas.width = size.w;
  canvas.height = size.h;
  const ctx = canvas.getContext("2d");
  const isPortrait = orientation === "portrait";

  // 1) 渐变背景
  const top = hex2rgb(spec.bg_top || "#1a1a2e");
  const bottom = hex2rgb(spec.bg_bottom || "#16213e");
  const grad = ctx.createLinearGradient(0, 0, 0, size.h);
  grad.addColorStop(0, `rgb(${top.join(",")})`);
  grad.addColorStop(1, `rgb(${bottom.join(",")})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size.w, size.h);

  // 2) 可选视频帧底图（压暗保证文字对比度）
  if (frameDataURL) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        ctx.save();
        ctx.globalAlpha = 0.35;
        // 居中覆盖铺满
        const scale = Math.max(size.w / img.width, size.h / img.height);
        const dw = img.width * scale;
        const dh = img.height * scale;
        ctx.drawImage(img, (size.w - dw) / 2, (size.h - dh) / 2, dw, dh);
        ctx.restore();
        // 深色罩：压暗后与渐变叠加
        ctx.fillStyle = `rgba(${top[0]},${top[1]},${top[2]},0.45)`;
        ctx.fillRect(0, 0, size.w, size.h);
        finishCover(ctx, canvas, spec, size, isPortrait, resolve, reject);
      };
      img.onerror = () => {
        // 底图失败不阻塞封面生成
        finishCover(ctx, canvas, spec, size, isPortrait, resolve, reject);
      };
      img.src = frameDataURL;
    });
  }
  return new Promise((resolve) =>
    finishCover(ctx, canvas, spec, size, isPortrait, resolve)
  );
}

function finishCover(ctx, canvas, spec, size, isPortrait, resolve, reject) {
  try {
    const textColor = spec.text_color || "#ffffff";
    const accent = spec.accent || "#e94560";

    // 3) 风格标签（顶部强调色圆角条）
    const label = (spec.style || [""])[0] || "";
    if (label) {
      const labelSize = Math.round(size.h * (isPortrait ? 0.032 : 0.038));
      ctx.font = pickFont(labelSize, "600");
      const tw = ctx.measureText(label).width;
      const pad = Math.round(labelSize * 0.35);
      const lx = isPortrait ? (size.w - tw) / 2 : size.w * 0.06;
      const ly = isPortrait ? size.h * 0.075 : size.h * 0.1;
      ctx.fillStyle = accent;
      roundRect(ctx, lx - pad, ly - pad / 2, tw + pad * 2, labelSize + pad, pad / 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(label, lx, ly + labelSize * 0.35);
    }

    // 4) 主标题（自动换行 + 强调下划线）
    const titleSize = Math.round(size.h * (isPortrait ? 0.115 : 0.135));
    ctx.font = pickFont(titleSize, "bold");
    const maxWidth = size.w * (isPortrait ? 0.78 : 0.58);
    const lines = wrapLines(ctx, spec.main_title, ctx.font, maxWidth);
    const lineH = Math.round(titleSize * 1.18);
    const totalH = lineH * lines.length;
    const startY = (isPortrait ? size.h * 0.32 : size.h * 0.42) - totalH / 2 + titleSize;
    ctx.fillStyle = textColor;
    ctx.textBaseline = "alphabetic";
    lines.forEach((ln, i) => {
      const tw = ctx.measureText(ln).width;
      const x = isPortrait ? (size.w - tw) / 2 : size.w * 0.06;
      const y = startY + i * lineH;
      ctx.fillText(ln, x, y);
      // 下划线（强调色）
      const uw = Math.min(tw, size.w * 0.3);
      ctx.fillStyle = accent;
      ctx.fillRect(x, y + titleSize * 0.12, uw, Math.max(3, titleSize * 0.05));
      ctx.fillStyle = textColor;
    });

    // 5) 副标题
    if (spec.sub_title) {
      const subSize = Math.round(titleSize * 0.42);
      ctx.font = pickFont(subSize, "400");
      const sw = ctx.measureText(spec.sub_title).width;
      const sx = isPortrait ? (size.w - sw) / 2 : size.w * 0.06;
      ctx.fillStyle = textColor;
      ctx.fillText(spec.sub_title, sx, startY + lineH * lines.length + subSize);
    }

    canvas.toBlob((blob) => resolve(blob), "image/png");
  } catch (e) {
    reject(e);
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 画幅判定：视频宽高比（0..∞），≥1 横屏 → 4:3，否则 3:4 */
export function orientationOf(aspectRatio) {
  const r = Number(aspectRatio);
  if (!Number.isFinite(r) || r <= 0) return "portrait";
  return r >= 1 ? "landscape" : "portrait";
}
