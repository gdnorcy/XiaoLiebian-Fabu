<template>
  <el-table
    :data="rows"
    class="group-stats-table"
    :span-method="spanMethod"
    :row-class-name="rowClassName"
    @row-click="onRowClick"
  >
    <el-table-column label="分组" width="140">
      <template #default="{ row }">
        <span class="group-name">{{ row.group }}</span>
      </template>
    </el-table-column>
    <el-table-column label="平台" width="150">
      <template #default="{ row }">
        <span v-if="row.isGroupTotal" class="total-label">分组总计</span>
        <span v-else class="platform-cell" :title="platformTitle(row)">
          <img v-if="ptIcon(row.platform)" class="pt-icon" :src="ptIcon(row.platform)" alt="" />
          <span class="platform-link">{{ row.platform }}</span>
          <span v-if="(row.accountNames || []).length > 1" class="acct-count"> ×{{ row.accountNames.length }}</span>
        </span>
      </template>
    </el-table-column>
    <el-table-column label="粉丝总数" align="right" min-width="110">
      <template #default="{ row }">
        <span class="num b-num">{{ showNum(row.fans) }}</span>
      </template>
    </el-table-column>
    <el-table-column label="点赞总数" align="right" min-width="110">
      <template #default="{ row }">
        <span class="num b-num">{{ showNum(row.likes) }}</span>
      </template>
    </el-table-column>
    <el-table-column label="评论总数" align="right" min-width="110">
      <template #default="{ row }">
        <span class="num b-num">{{ showNum(row.comments) }}</span>
      </template>
    </el-table-column>
    <el-table-column label="收藏总数" align="right" min-width="110">
      <template #default="{ row }">
        <span class="num b-num">{{ showNum(row.favorites) }}</span>
      </template>
    </el-table-column>
    <template #empty>
      <span class="empty-text">暂无数据，点击右上角「同步全部数据」从平台拉取</span>
    </template>
  </el-table>
</template>

<script>
import { PT_ICONS } from "../ptIcons";
import { compareGroups } from "../../../../shared/accountGroupOrder.js";
import { recordAccountNameOf } from "../../../../shared/accountIdentity.js";

/** 不参与统计的平台 */
const EXCLUDED = new Set(["番茄视频", "掘金"]);

export default {
  name: "GroupStatsTable",
  props: {
    // [{ group, platform, meta, latest }] —— latest 为该账号最新日快照（可能为 null）
    accounts: { type: Array, default: () => [] },
  },
  computed: {
    rows() {
      // 账号树分组顺序（与侧边栏一致）
      let tree = {};
      try {
        tree = JSON.parse(localStorage.getItem("accountTree") || "{}");
      } catch (e) {
        tree = {};
      }
      const orderOf = (phone) => tree[phone] && tree[phone].meta && tree[phone].meta.groupOrder;

      // 平台 → 账号显示名列表（同平台多账号时行内体现「×N」+ 悬停名单）
      // 账号树 accountName 优先；同步抓回的昵称（accounts[].meta.nickname）兜底合并，
      // 平台侧改名后随同步自动跟进
      const nickByKey = new Map();
      for (const a of this.accounts) {
        const n = String((a.meta && a.meta.nickname) || "").trim();
        if (n) nickByKey.set(`${a.group}/${a.platform}/${a.accountKey || ""}`, n);
      }
      const accountsByPt = new Map();
      for (const [phone, node] of Object.entries(tree)) {
        for (const c of (node && node.children) || []) {
          const pt = (c.meta && c.meta.pt) || c.path;
          if (!pt || EXCLUDED.has(pt)) continue;
          const key = `${phone}/${pt}`;
          if (!accountsByPt.has(key)) accountsByPt.set(key, []);
          const rec = c.meta || c;
          const name = recordAccountNameOf(rec);
          const fresh = nickByKey.get(
            `${rec.group || phone}/${pt}/${String(rec.accountKey || "").trim()}`
          );
          // 去重：昵称与 accountName 相同只留一个
          const label = fresh && fresh !== name ? `${name}（${fresh}）` : name || fresh || "";
          if (label) accountsByPt.get(key).push(label);
        }
      }

      // 以账号树为骨架（未采集的平台也显示，值为 -），再按分组排序
      const groups = [];
      for (const [phone, node] of Object.entries(tree)) {
        const pts = Array.from(
          new Set(
            ((node && node.children) || [])
              .map((c) => (c.meta && c.meta.pt) || c.path)
              .filter((pt) => pt && !EXCLUDED.has(pt))
          )
        );
        if (pts.length) {
          groups.push({ phone, groupOrder: orderOf(phone), pts });
        }
      }
      groups.sort((a, b) => compareGroups(a.phone, a.groupOrder, b.phone, b.groupOrder));

      // 同分组同平台可能挂多个账号（各自独立存储）：按 (group/platform) 聚合各账号最新快照求和，
      // 避免 latestOf Map 键冲突只留最后一个、或一行多账号重复计数；
      // 全部账号都无数据时不落键，页面保持「-」
      const latestOf = new Map();
      for (const a of this.accounts) {
        if (!a.latest) continue;
        const key = `${a.group}/${a.platform}`;
        const cur = latestOf.get(key) || { fans: 0, likes: 0, comments: 0, favorites: 0 };
        for (const k of Object.keys(cur)) cur[k] += Number(a.latest[k]) || 0;
        latestOf.set(key, cur);
      }
      const rows = [];
      for (const g of groups) {
        const total = { fans: 0, likes: 0, comments: 0, favorites: 0 };
        let hasData = false;
        g.pts.forEach((pt, idx) => {
          const snap = latestOf.get(`${g.phone}/${pt}`);
          if (snap && (snap.fans || snap.likes || snap.comments || snap.favorites)) {
            hasData = true;
            for (const k of Object.keys(total)) total[k] += Number(snap[k]) || 0;
          }
          rows.push({
            key: `${g.phone}/${pt}`,
            group: g.phone,
            platform: pt,
            accountNames: accountsByPt.get(`${g.phone}/${pt}`) || [],
            // 分组列合并范围 = 平台明细行 + 末尾分组总计行
            groupRowspan: idx === 0 ? g.pts.length + 1 : 0,
            ...(snap || {}),
          });
        });
        rows.push({
          key: `${g.phone}/__total__`,
          group: g.phone,
          platform: "",
          isGroupTotal: true,
          groupRowspan: 0,
          ...(hasData ? total : {}),
        });
      }
      return rows;
    },
  },
  methods: {
    // 第一列（分组名）按分组纵向合并：组内首行撑满，其余行隐藏
    spanMethod({ row, columnIndex }) {
      if (columnIndex !== 0) return undefined;
      if (row.groupRowspan > 0) return { rowspan: row.groupRowspan, colspan: 1 };
      return { rowspan: 0, colspan: 0 };
    },
    rowClassName({ row }) {
      return row.isGroupTotal ? "group-total-row" : "clickable-row";
    },
    // 点击明细行跳转到对应「分组 × 平台」统计页；总计行不跳转
    onRowClick(row) {
      if (row.isGroupTotal) return;
      const path = `/data-stats/group/${row.group}/${row.platform}`;
      if (this.$route.path !== path) {
        this.$router.push(path).catch(() => {});
      }
    },
    // 同平台多账号：悬停查看账号显示名名单
    platformTitle(row) {
      const names = (row && row.accountNames) || [];
      return names.length > 1 ? `该平台 ${names.length} 个账号：${names.join("、")}` : "";
    },
    ptIcon(platform) {
      return PT_ICONS[platform] || "";
    },
    showNum(v) {
      return v == null ? "-" : Number(v).toLocaleString("zh-CN");
    },
  },
};
</script>

<style lang="scss" scoped>
.group-stats-table {
  width: 100%;
}

.group-name {
  font-weight: 600;
  color: var(--ink);
}

.platform-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.pt-icon {
  width: 16px;
  height: 16px;
  object-fit: contain;
}

.total-label {
  font-weight: 600;
  color: var(--ink2);
}

::v-deep .clickable-row {
  cursor: pointer;
}

.platform-link {
  color: var(--ink);
}

.acct-count {
  font-size: 11px;
  color: var(--ink3);
  background: transparent;
  border: 1px solid var(--line2);
  border-radius: 2px;
  padding: 0 5px;
  line-height: 16px;
}

/* 分组总计行：底色压平，靠上边细线分隔，不再用蓝灰块 */
::v-deep .group-total-row {
  font-weight: 600;

  & > td {
    background-color: var(--bg) !important;
    border-top: 1px solid var(--line2);
  }

  .num {
    color: var(--ink);
  }
}

.empty-text {
  font-size: 13px;
  color: var(--ink3);
}
</style>
