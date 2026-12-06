<template>
  <div class="stats-overview">
    <!-- 骨：KPI 内联一行，竖线分隔，不做卡片 -->
    <div class="kpis">
      <div v-for="card in cards" :key="card.key" class="kpi">
        <div class="lab">{{ card.label }}</div>
        <div class="val b-num">{{ formatNumber(card.value) }}</div>
        <div v-if="card.delta === null" class="d none">无对比</div>
        <div v-else class="d" :class="{ down: card.delta < 0 }">
          {{ card.delta >= 0 ? "+" : "" }}{{ formatNumber(card.delta) }} 较前一次
        </div>
      </div>
    </div>

    <div class="trend">
      <div class="b-sec-h">
        <h2>数据趋势</h2>
        <div class="trend-tools">
          <span class="b-sec-tip">{{ rangeHint }}</span>
          <el-radio-group v-model="granularity" size="small">
            <el-radio-button label="day">日</el-radio-button>
            <el-radio-button label="week">周</el-radio-button>
            <el-radio-button label="month">月</el-radio-button>
          </el-radio-group>
        </div>
      </div>
      <template v-if="rows.length">
        <stats-trend-rows :labels="chartLabels" :datasets="chartDatasets" />
      </template>
      <div v-else class="chart-empty">
        暂无数据，点击右上角「同步数据」从平台拉取
      </div>
    </div>
  </div>
</template>

<script>
import StatsTrendRows from "./StatsTrendRows.vue";
import {
  pickDaily,
  pickWeekly,
  pickMonthly,
  isCollected,
  KPI_METRICS,
  STATS_METRICS,
} from "../statsUtils";

const RANGE_HINT = {
  day: "最近 30 天",
  week: "最近一个季度（按周）",
  month: "最近一年（按月）",
};

export default {
  name: "StatsOverview",
  components: { StatsTrendRows },
  props: {
    // 日升序数据行：[{ date, label, fans, likes, comments, favorites, ... }]
    rows: { type: Array, default: () => [] },
  },
  data() {
    return {
      granularity: "day",
    };
  },
  computed: {
    /**
     * KPI 卡片（5 格：粉丝 / 播放 / 点赞 / 评论 / 收藏）。
     *
     * 粉丝与其余指标的可比日期不是同一批：daily.json 里大多数日期只有 fans
     * （粉丝历史回填），播放/点赞/评论/收藏只在真正采集那天才有完整快照。
     * 所以粉丝用"有 fans 的最近两天"算增量，其余用"完整采集过的最近两天"，
     * 凑不出两天就给 null（界面显示「无对比」），不要用 0 冒充"没变化"。
     */
    cards() {
      const collected = this.rows.filter(isCollected);
      const withFans = this.rows.filter((r) => r && r.fans != null);
      return KPI_METRICS.map((m) => {
        const list = m.key === "fans" ? withFans : collected;
        const latest = list[list.length - 1];
        const prev = list[list.length - 2];
        const value = latest ? Number(latest[m.key]) || 0 : 0;
        return {
          key: m.key,
          label: m.label,
          value,
          delta: prev ? value - (Number(prev[m.key]) || 0) : null,
        };
      });
    },
    viewRows() {
      if (this.granularity === "week") return pickWeekly(this.rows, 13);
      if (this.granularity === "month") return pickMonthly(this.rows, 12);
      return pickDaily(this.rows, 30);
    },
    chartLabels() {
      return this.viewRows.map((r) => r.label);
    },
    chartDatasets() {
      // 粉丝走原始日快照：只填 fans 的日期也是真实粉丝数，不能因为缺其它指标就断线；
      // 其余三项仍用"完整采集过"的行，缺日留 null 断开（不画成 0）
      const byDate = new Map(this.rows.map((r) => [r.date, r]));
      return STATS_METRICS.map((m) => ({
        key: m.key,
        name: m.label,
        color: m.color,
        values: this.viewRows.map((r) => {
          if (m.key === "fans") {
            const raw = byDate.get(r.date);
            return raw && raw.fans != null ? Number(raw.fans) || 0 : null;
          }
          if (r.__missing || !isCollected(r)) return null;
          return r[m.key] || 0;
        }),
        filled: this.viewRows.map((r) => (m.key === "fans" ? false : !!r.__filled)),
      }));
    },
    rangeHint() {
      return RANGE_HINT[this.granularity] || "";
    },
  },
  methods: {
    formatNumber(v) {
      return Number(v || 0).toLocaleString("zh-CN");
    },
  },
};
</script>

<style lang="scss" scoped>
.stats-overview {
  display: flex;
  flex-direction: column;
}

.kpis {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  margin-top: 14px;
  padding: 14px 0;
  border-top: 1px solid var(--line2);
  border-bottom: 1px solid var(--line2);
}

.kpi {
  padding: 0 16px;
  border-right: 1px solid var(--line2);
  min-width: 0;

  &:first-child {
    padding-left: 0;
  }

  &:last-child {
    padding-right: 0;
    border-right: 0;
  }
}

.lab {
  font-size: 11.5px;
  letter-spacing: 0.04em;
  color: var(--ink3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 五格之后每格更窄，播放是七位数，字号跟着窗口收缩，避免顶破格线 */
.val {
  margin-top: 5px;
  font-size: clamp(17px, 1.5vw, 25px);
  font-weight: 600;
  line-height: 1.1;
  letter-spacing: -0.6px;
  color: var(--ink);
  white-space: nowrap;
}

.d {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--up);

  &.down {
    color: var(--down);
  }

  &.none {
    color: var(--ink3);
  }
}

.trend {
  margin-top: 16px;
}

.chart-foot {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--ink3);
  text-align: right;
}

.trend-tools {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.chart-empty {
  padding: 60px 0;
  text-align: center;
  font-size: 13px;
  color: var(--ink3);
}
</style>
