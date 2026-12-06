<template>
  <div class="platform-share">
    <div class="ps-legend">
      <span v-for="p in platforms" :key="p.name" class="ps-leg">
        <i class="ps-dot" :style="{ background: p.color }"></i>{{ p.name }}
      </span>
    </div>

    <div v-for="m in metrics" :key="m.key" class="ps-row">
      <span class="ps-name">{{ m.label }}</span>
      <span class="ps-track" :title="titleOf(m)">
        <span
          v-for="seg in segsOf(m)"
          :key="seg.name"
          class="ps-seg"
          :style="{ width: seg.pct + '%', background: seg.color }"
        ></span>
        <span v-if="!segsOf(m).length" class="ps-empty">无数据</span>
      </span>
      <span class="ps-pct b-num">
        <span
          v-for="(seg, i) in segsOf(m)"
          :key="seg.name"
          :class="i === 0 ? 'is-main' : 'is-sub'"
        >{{ i ? " · " : "" }}{{ seg.pctText }}</span>
      </span>
    </div>
  </div>
</template>

<script>
import { STATS_METRICS } from "../statsUtils";

/**
 * 平台占比条（100% 堆叠）。
 *
 * 为什么不用分组柱状图：平台量级差 60 倍时（视频号 1.06 万 vs 抖音 130），
 * 小平台那根柱子在基线上就是一条线，等于看不见。改成 100% 堆叠后总量恒为 100%，
 * 小平台按真实比例占一小段——"1.2%" 这个事实能被读出来，而不是被量级吞掉。
 * 也不要给柱状图加对数轴：柱子用长度编码大小，对数轴会让"长一倍"变成 10 倍。
 */
const PALETTE = ["#E60013", "#1A1A1C", "#8C8C86", "#C9C6BE", "#D6D3CC"];

export default {
  name: "PlatformShareBar",
  props: {
    // [{ platform, fans, likes, comments, favorites }]
    rows: { type: Array, default: () => [] },
  },
  computed: {
    metrics() {
      return STATS_METRICS;
    },
    /** 平台按粉丝总量降序，颜色按顺序固定分配，保证图例与条段一致 */
    platforms() {
      const total = new Map();
      for (const r of this.rows) {
        const cur = total.get(r.platform) || 0;
        total.set(r.platform, cur + (Number(r.fans) || 0));
      }
      return [...total.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([name], i) => ({ name, color: PALETTE[i % PALETTE.length] }));
    },
    colorOf() {
      const map = new Map();
      this.platforms.forEach((p) => map.set(p.name, p.color));
      return map;
    },
  },
  methods: {
    segsOf(metric) {
      const total = this.rows.reduce((s, r) => s + (Number(r[metric.key]) || 0), 0);
      if (!total) return [];
      return this.platforms
        .map((p) => {
          const row = this.rows.find((r) => r.platform === p.name) || {};
          const v = Number(row[metric.key]) || 0;
          const pct = (v / total) * 100;
          return {
            name: p.name,
            color: p.color,
            pct,
            value: v,
            // 有值但小到 0.05% 以下时保留一个极窄可见段，同时文字照实写 <0.1%
            pctText: pct > 0 && pct < 0.05 ? "<0.1%" : pct.toFixed(1) + "%",
          };
        })
        .filter((s) => s.pct > 0);
    },
    titleOf(metric) {
      const segs = this.segsOf(metric);
      if (!segs.length) return "";
      return segs
        .map((s) => `${s.name} ${s.value.toLocaleString("zh-CN")}（${s.pct.toFixed(1)}%）`)
        .join(" ／ ");
    },
  },
};
</script>

<style lang="scss" scoped>
.platform-share {
  margin-top: 10px;
}

.ps-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-bottom: 10px;
}

.ps-leg {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--ink2);
}

.ps-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: 0 0 auto;
}

.ps-row {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 26px;

  & + .ps-row {
    border-top: 1px solid var(--line);
  }
}

.ps-name {
  flex: 0 0 96px;
  font-size: 11.5px;
  color: var(--ink3);
  white-space: nowrap;
}

.ps-track {
  flex: 1;
  min-width: 0;
  display: flex;
  /* 7px 而不是 10px：四条 98%+ 的红条并排时，10px 会连成一大片红面，
     把品牌红从"强调色"变成"底色"；7px 仍然读得出比例，但回到发丝线的调子 */
  height: 7px;
  border-radius: 2px;
  overflow: hidden;
  background: var(--line);
}

.ps-seg {
  height: 100%;
  display: block;
  /* 极小的份额也留一条可见的发丝线，否则会彻底消失；
     真实比例以右侧百分比文字为准 */
  min-width: 2px;
}

.ps-empty {
  font-size: 11px;
  color: var(--ink3);
  line-height: 1;
  padding-left: 6px;
}

.ps-pct {
  flex: 0 0 auto;
  min-width: 108px;
  text-align: right;
  font-size: 11.5px;
  white-space: nowrap;

  .is-main {
    color: var(--ink);
    font-weight: 600;
  }

  .is-sub {
    color: var(--ink3);
  }
}
</style>
