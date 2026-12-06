<template>
  <div class="data-stats-page brand-scope">
    <div class="page-head">
      <h2 class="page-title">所有账号</h2>
      <div class="head-actions">
        <span v-if="progressText" class="progress-text b-num">{{ progressText }}</span>
        <el-button size="small" icon="el-icon-document" @click="openLogs">
          拉取记录
        </el-button>
        <el-button
          type="primary"
          size="small"
          icon="el-icon-refresh"
          :loading="syncing"
          @click="syncAll"
        >
          {{ syncing ? "同步中…" : "同步全部数据" }}
        </el-button>
      </div>
      <collect-log-dialog :visible.sync="logVisible" :logs="logs" />
    </div>

    <!-- 语：衬线一句话，全页唯一用衬线的地方 -->
    <div v-if="accounts.length" class="b-lede">
      <h1>
        <template v-if="lede.delta > 0">
          {{ lede.when }} {{ accounts.length }} 个账号共涨 <em>{{ fmt(lede.delta) }}</em> 个粉丝<template v-if="lede.top">，粉丝最多的是 <em>{{ lede.top }}</em></template>。
        </template>
        <template v-else-if="lede.delta < 0">
          {{ lede.when }} {{ accounts.length }} 个账号共掉 <em>{{ fmt(-lede.delta) }}</em> 个粉丝<template v-if="lede.top">，粉丝最多的是 <em>{{ lede.top }}</em></template>。
        </template>
        <template v-else>
          {{ lede.when }} {{ accounts.length }} 个账号粉丝数持平<template v-if="lede.top">，粉丝最多的是 <em>{{ lede.top }}</em></template>。
        </template>
      </h1>
      <div class="b-lede-sub">{{ lede.sub }}</div>
    </div>

    <!-- 记：账号矩阵 -->
    <account-matrix v-if="accounts.length" :accounts="accounts" />

    <div class="b-sec">
      <stats-overview :rows="rows" />
    </div>

    <div class="b-sec">
      <div class="b-sec-h">
        <h2>平台数据分布</h2>
        <span class="b-sec-tip">番茄视频、掘金不参与统计</span>
      </div>
      <platform-share-bar v-if="platformRows.length" :rows="platformRows" />
      <div v-else class="card-empty">暂无数据，点击右上角「同步全部数据」</div>
    </div>

    <div class="b-sec">
      <div class="b-sec-h">
        <h2>分组统计</h2>
        <span class="b-sec-tip">点击行进入对应账号统计页</span>
      </div>
      <group-stats-table :accounts="accounts" />
    </div>
  </div>
</template>

<script>
import StatsOverview from "./components/StatsOverview.vue";
import PlatformShareBar from "./components/PlatformShareBar.vue";
import GroupStatsTable from "./components/GroupStatsTable.vue";
import AccountMatrix from "./components/AccountMatrix.vue";
import CollectLogDialog from "./components/CollectLogDialog.vue";
import { dailyToRows } from "./statsUtils";
import { syncDisplayNamesFromResults } from "@/utils/syncDisplayName";
import {
  buildCollectAccounts,
  collectAccounts,
  getCollectLogs,
  getOverviewStats,
  onStatsProgress,
} from "@/utils/statsApi";

const pad = (n) => String(n).padStart(2, "0");
const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export default {
  name: "DataStatsAll",
  components: {
    StatsOverview,
    PlatformShareBar,
    GroupStatsTable,
    AccountMatrix,
    CollectLogDialog,
  },
  data() {
    return {
      overview: { daily: {}, accounts: [] },
      syncing: false,
      progressText: "",
      logVisible: false,
      logs: [],
    };
  },
  computed: {
    rows() {
      return dailyToRows(this.overview.daily);
    },
    accounts() {
      return this.overview.accounts || [];
    },
    /** 最近两个"有数据"的日期，用来算顶部那句话的净增 */
    lede() {
      const dates = Object.keys(this.overview.daily || {}).sort();
      const last = dates.length ? dates[dates.length - 1] : "";
      const prev = dates.length > 1 ? dates[dates.length - 2] : "";
      const sum = (date, key) =>
        date ? Number((this.overview.daily[date] || {})[key]) || 0 : null;
      const lastFans = sum(last, "fans");
      const prevFans = sum(prev, "fans");
      const delta = lastFans != null && prevFans != null ? lastFans - prevFans : 0;

      // 日期可能不是今天（几天没同步），照实说，不硬写"今天"
      const today = dateKey(new Date());
      let when = "";
      if (last) {
        if (last === today) when = "今天";
        else {
          const [, m, d] = last.split("-");
          when = `${Number(m)} 月 ${Number(d)} 日`;
        }
      }

      // 粉丝最多的账号：取 latest.fans 最大者
      let top = "";
      let topFans = -1;
      for (const acc of this.accounts) {
        const f = acc.latest ? Number(acc.latest.fans) || 0 : -1;
        if (f > topFans) {
          topFans = f;
          top = (acc.meta && acc.meta.nickname) || acc.group || "";
        }
      }

      const stamps = this.accounts
        .map((a) => (a.meta && a.meta.lastCollectAt) || 0)
        .filter(Boolean);
      const latestAt = stamps.length ? Math.max(...stamps) : 0;
      const subParts = [];
      if (last) subParts.push(last);
      subParts.push(`共 ${this.accounts.length} 个账号`);
      if (latestAt) {
        const d = new Date(latestAt);
        subParts.push(
          `上次同步 ${pad(d.getHours())}:${pad(d.getMinutes())}`
        );
      }
      return { delta, when, top, sub: subParts.join(" · ") };
    },
    // 平台分布：各平台下所有分组账号的最新快照求和
    platformRows() {
      const byPt = new Map();
      for (const acc of this.accounts) {
        if (!acc.latest) continue;
        const cur =
          byPt.get(acc.platform) ||
          { platform: acc.platform, fans: 0, likes: 0, comments: 0, favorites: 0 };
        for (const k of ["fans", "likes", "comments", "favorites"]) {
          cur[k] += Number(acc.latest[k]) || 0;
        }
        byPt.set(acc.platform, cur);
      }
      return [...byPt.values()];
    },
  },
  created() {
    this.refresh();
    this._unsubProgress = onStatsProgress((p) => {
      this.progressText = `[${p.index + 1}/${p.total}] ${p.group} · ${p.platform} ${
        p.status === "running"
          ? "采集中…"
          : p.status === "success"
          ? "✓"
          : "✗ " + (p.error || "")
      }`;
    });
  },
  beforeDestroy() {
    if (this._unsubProgress) this._unsubProgress();
  },
  methods: {
    fmt(v) {
      return Number(v || 0).toLocaleString("zh-CN");
    },
    async refresh() {
      this.overview = await getOverviewStats();
    },
    async openLogs() {
      this.logs = await getCollectLogs();
      this.logVisible = true;
    },
    async syncAll() {
      if (this.syncing) return;
      const accounts = buildCollectAccounts();
      if (!accounts.length) {
        this.$message.warning("没有可统计的账号，请先在「媒体平台管理」添加并登录");
        return;
      }
      this.syncing = true;
      try {
        const res = await collectAccounts(accounts);
        // 平台真名写入账号记录的 displayName（只写展示字段，不动身份/登录态）
        await syncDisplayNamesFromResults(res.results);
        const failed = (res.results || []).filter((r) => !r.success);
        if (res.error) {
          this.$message.warning(res.error);
        } else if (failed.length) {
          this.$message.warning(
            `完成，${failed.length} 个账号失败：${failed
              .map((f) => `${f.group}·${f.platform}`)
              .join("、")}`
          );
        } else {
          this.$message.success("全部账号数据已同步");
        }
      } finally {
        this.syncing = false;
        this.progressText = "";
        await this.refresh();
      }
    },
  },
};
</script>

<style lang="scss" scoped>
.data-stats-page {
  padding: 18px 26px 40px;
  box-sizing: border-box;
}

.page-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.page-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.progress-text {
  font-size: 11.5px;
  color: var(--ink3);
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-empty {
  padding: 40px 0;
  text-align: center;
  font-size: 13px;
  color: var(--ink3);
}
</style>
