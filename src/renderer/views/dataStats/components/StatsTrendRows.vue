<template>
  <div class="trend-rows">
    <div
      class="t-body"
      @mousemove="onMove"
      @mouseleave="hoverIndex = -1"
    >
      <div v-for="r in rows" :key="r.key" class="t-row">
        <div class="t-meta">
          <div class="t-head">
            <i class="t-dot" :style="{ background: r.color }"></i>
            <span class="t-name">{{ r.name }}</span>
            <span class="t-val b-num">{{ fmt(r.last) }}</span>
          </div>
          <div class="t-range b-num">{{ r.rangeText }}</div>
        </div>
        <div class="t-plot">
          <svg :width="plotW" :height="ROW_H">
            <line
              v-if="r.flat"
              x1="0"
              :x2="plotW"
              :y1="ROW_H / 2"
              :y2="ROW_H / 2"
              :stroke="r.color"
              stroke-width="1.5"
              stroke-dasharray="3 3"
              opacity="0.5"
            />
            <path
              v-else
              :d="linePath(r)"
              fill="none"
              :stroke="r.color"
              stroke-width="1.5"
              stroke-linejoin="round"
              stroke-linecap="round"
            />
            <circle
              v-if="r.lastIdx >= 0"
              :cx="xPos(r.lastIdx)"
              :cy="yPos(r, r.last)"
              r="2.5"
              :fill="r.color"
            />
          </svg>
        </div>
      </div>

      <!-- 共享十字线：一条线贯穿所有指标行，避免四条线各闪各的 -->
      <div
        v-if="hoverIndex >= 0"
        class="t-cross"
        :style="{ left: META_W + xPos(hoverIndex) + 'px' }"
      ></div>
      <div v-if="hoverIndex >= 0" class="t-tip" :style="tipStyle">
        <div class="tip-title">{{ labels[hoverIndex] }}</div>
        <div v-for="r in rows" :key="'tip-' + r.key" class="tip-row">
          <i class="t-dot" :style="{ background: r.color }"></i>
          <span class="tip-name">{{ r.name }}</span>
          <span class="tip-value b-num">{{ r.values[hoverIndex] == null ? "—" : fmt(r.values[hoverIndex]) }}</span>
        </div>
      </div>
    </div>

    <div v-if="rows.length" class="t-xaxis">
      <div class="t-xaxis-inner">
        <span
          v-for="lb in xLabels"
          :key="'x' + lb.index"
          :style="{ left: xPos(lb.index) + 'px' }"
          >{{ lb.text }}</span
        >
      </div>
    </div>

    <!-- 只有 1 次采集的指标不画线：一条水平直线会被读成"没变化"，
         而真实情况是"还没有第二个点"。这里照实说明。 -->
    <div v-if="insufficient.length" class="t-note">
      {{ insufficient.join("、") }} 仅 1 次采集，同步一次后出现趋势
    </div>
    <div v-if="!rows.length && !insufficient.length" class="t-note">
      暂无数据，点击右上角「同步数据」从平台拉取
    </div>
  </div>
</template>

<script>
const ROW_H = 46;
const ROW_PAD = 6;
const META_W = 168;
const MAX_X_LABELS = 6;

export default {
  name: "StatsTrendRows",
  props: {
    labels: { type: Array, required: true },
    // [{ key, name, color, values: (Number|null)[] }]
    datasets: { type: Array, required: true },
  },
  data() {
    return {
      ROW_H,
      META_W,
      plotW: 320,
      hoverIndex: -1,
    };
  },
  computed: {
    /** 至少两个非空点的指标才画线；其余进"数据不足"说明 */
    rows() {
      return (this.datasets || [])
        .map((ds) => {
          const idxs = [];
          ds.values.forEach((v, i) => {
            if (v != null && Number.isFinite(Number(v))) idxs.push(i);
          });
          if (idxs.length < 2) return null;
          const nums = idxs.map((i) => Number(ds.values[i]));
          const dataMin = Math.min(...nums);
          const dataMax = Math.max(...nums);
          // 上下各留 6% 余量，否则极值会贴边被裁
          const span = dataMax - dataMin;
          const pad = span > 0 ? span * 0.06 : Math.max(1, Math.abs(dataMax) * 0.01);
          const lastIdx = idxs[idxs.length - 1];
          return {
            key: ds.key,
            name: ds.name,
            color: ds.color,
            values: ds.values,
            dataMin,
            dataMax,
            min: dataMin - pad,
            max: dataMax + pad,
            flat: span === 0,
            lastIdx,
            last: Number(ds.values[lastIdx]),
            rangeText: `${this.fmt(dataMin)} – ${this.fmt(dataMax)}`,
          };
        })
        .filter(Boolean);
    },
    insufficient() {
      return (this.datasets || [])
        .filter((ds) => {
          const n = ds.values.filter((v) => v != null && Number.isFinite(Number(v))).length;
          return n === 1;
        })
        .map((ds) => ds.name);
    },
    xLabels() {
      const n = this.labels.length;
      if (!n) return [];
      const step = Math.max(1, Math.ceil(n / MAX_X_LABELS));
      const out = [];
      for (let i = 0; i < n; i += step) out.push({ index: i, text: this.labels[i] });
      const last = n - 1;
      if (last % step !== 0) out.push({ index: last, text: this.labels[last] });
      return out;
    },
    tipStyle() {
      const x = META_W + this.xPos(this.hoverIndex);
      const flip = x > this.plotW + META_W - 180;
      return {
        left: x + "px",
        transform: flip ? "translateX(calc(-100% - 12px))" : "translateX(12px)",
      };
    },
  },
  watch: {
    labels() {
      this.hoverIndex = -1;
    },
  },
  mounted() {
    this.measure();
    if (typeof ResizeObserver !== "undefined" && this.$el) {
      this._ro = new ResizeObserver(() => this.measure());
      this._ro.observe(this.$el);
    } else {
      window.addEventListener("resize", this.measure);
    }
  },
  beforeDestroy() {
    if (this._ro) this._ro.disconnect();
    window.removeEventListener("resize", this.measure);
  },
  methods: {
    measure() {
      const el = this.$el && this.$el.querySelector(".t-plot");
      if (el) this.plotW = Math.max(120, el.clientWidth);
    },
    xPos(i) {
      const n = this.labels.length;
      if (n <= 1) return this.plotW / 2;
      return (i / (n - 1)) * this.plotW;
    },
    /** 每行自己的 Y 轴：按该指标自身区间映射，互不压缩 */
    yPos(r, v) {
      const usable = ROW_H - ROW_PAD * 2;
      if (r.max === r.min) return ROW_H / 2;
      const t = (Number(v) - r.min) / (r.max - r.min);
      return ROW_H - ROW_PAD - t * usable;
    },
    linePath(r) {
      const segs = [];
      let cur = [];
      r.values.forEach((v, i) => {
        if (v == null || !Number.isFinite(Number(v))) {
          if (cur.length > 1) segs.push(cur);
          cur = [];
        } else {
          cur.push(`${this.xPos(i).toFixed(1)},${this.yPos(r, v).toFixed(1)}`);
        }
      });
      if (cur.length > 1) segs.push(cur);
      return segs.map((s) => `M${s.join(" L")}`).join(" ");
    },
    onMove(e) {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left - META_W;
      const n = this.labels.length;
      if (!n || x < 0) {
        this.hoverIndex = -1;
        return;
      }
      const stepX = n <= 1 ? this.plotW : this.plotW / (n - 1);
      let idx = Math.round(x / stepX);
      idx = Math.max(0, Math.min(n - 1, idx));
      this.hoverIndex = idx;
    },
    fmt(v) {
      return Number(v || 0).toLocaleString("zh-CN");
    },
  },
};
</script>

<style lang="scss" scoped>
.trend-rows {
  margin-top: 10px;
}

.t-body {
  position: relative;
}

.t-row {
  display: flex;
  align-items: center;
  height: 46px;

  & + .t-row {
    border-top: 1px solid var(--line);
  }
}

.t-meta {
  width: 168px;
  flex: 0 0 168px;
  min-width: 0;
  padding-right: 12px;
}

.t-head {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.t-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: 0 0 auto;
  display: inline-block;
  transform: translateY(-1px);
}

.t-name {
  font-size: 11.5px;
  color: var(--ink3);
  white-space: nowrap;
}

.t-val {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
  margin-left: auto;
  white-space: nowrap;
}

.t-range {
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--ink3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.t-plot {
  flex: 1;
  min-width: 0;
  height: 46px;
  overflow: hidden;

  svg {
    display: block;
  }
}

.t-cross {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--line2);
  pointer-events: none;
}

.t-tip {
  position: absolute;
  top: 6px;
  min-width: 156px;
  padding: 8px 12px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 2px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.08);
  font-size: 12px;
  pointer-events: none;
  z-index: 10;
}

.tip-title {
  margin-bottom: 6px;
  font-weight: 600;
  color: var(--ink);
}

.tip-row {
  display: flex;
  align-items: center;
  gap: 6px;
  line-height: 20px;
  color: var(--ink2);
}

.tip-name {
  flex: 1;
  white-space: nowrap;
}

.tip-value {
  margin-left: 12px;
  font-weight: 600;
  color: var(--ink);
}

.t-xaxis {
  position: relative;
  height: 16px;
  margin-top: 2px;
}

.t-xaxis-inner {
  position: relative;
  height: 100%;
  margin-left: 168px;
}

.t-xaxis-inner span {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--ink3);
  white-space: nowrap;
}

.t-note {
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--ink3);
}
</style>
