<template>
  <div class="account-matrix">
    <div class="b-label">
      <span class="b-mark9 is-mini">
        <i class="on"></i><i></i><i class="on"></i>
        <i></i><i class="on"></i><i></i>
        <i class="on"></i><i></i><i class="on"></i>
      </span>
      账号矩阵
      <span class="b-label-cnt">{{ countText }}</span>
    </div>
    <div class="tiles">
      <div
        v-for="t in tiles"
        :key="t.key"
        class="tile"
        :class="{ 'is-idle': t.status === 'idle', 'is-clickable': !!t.path }"
        @click="go(t)"
      >
        <div class="r1">
          <span class="st" :class="t.status"></span>
          <span class="nm" :title="t.name">{{ t.name }}</span>
        </div>
        <div class="r2">
          <span class="pt">{{ t.platform }}</span>
          <span v-if="t.delta === null" class="delta idle">—</span>
          <span v-else class="delta b-num" :class="t.delta < 0 ? 'down' : t.delta === 0 ? 'flat' : 'up'">
            {{ t.delta > 0 ? "+" : "" }}{{ fmt(t.delta) }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
/**
 * 账号矩阵：每个「分组 × 账号」一块，显示状态点 + 显示名 + 今日涨粉。
 *
 * 与下方「分组统计」表的分工：
 *   方块 —— 今日涨粉（表里没有这个指标）与登录状态，用来扫一眼哪个号在动
 *   表格 —— 累计粉丝/点赞/评论/收藏四项，用来核对与下钻
 * 两者信息不重复，所以都保留。
 */
export default {
  name: "AccountMatrix",
  props: {
    // readOverview().accounts：[{ group, platform, accountKey, meta, latest, prev }]
    accounts: { type: Array, default: () => [] },
  },
  computed: {
    tiles() {
      return (this.accounts || []).map((acc) => {
        const meta = acc.meta || {};
        const latest = acc.latest || null;
        const prev = acc.prev || null;
        const delta =
          latest && prev && latest.fans != null && prev.fans != null
            ? Number(latest.fans) - Number(prev.fans)
            : null;
        let status = "ok";
        if (meta.lastError) status = "warn";
        else if (!meta.lastCollectAt) status = "idle";
        return {
          key: `${acc.group}/${acc.platform}/${acc.accountKey || ""}`,
          name: meta.nickname || acc.group || "未命名",
          platform: acc.platform || "",
          group: acc.group,
          accountKey: acc.accountKey || "",
          delta,
          status,
          path: this.pathOf(acc),
        };
      });
    },
    countText() {
      const total = this.tiles.length;
      const bad = this.tiles.filter((t) => t.status === "warn").length;
      const idle = this.tiles.filter((t) => t.status === "idle").length;
      const parts = [`${total} 个`];
      if (total - bad - idle) parts.push(`${total - bad - idle} 正常`);
      if (bad) parts.push(`${bad} 异常`);
      if (idle) parts.push(`${idle} 未同步`);
      return parts.join(" · ");
    },
  },
  methods: {
    fmt(v) {
      return Number(v || 0).toLocaleString("zh-CN");
    },
    /**
     * 用路由表反查真实路径：同分组同平台多账号时，第一个账号是 /<pt>，
     * 后续是 /<pt>-<accountKey>，不能直接拼 `${platform}` 否则全都落到第一个号。
     */
    pathOf(acc) {
      const routes = this.$router.getRoutes ? this.$router.getRoutes() : [];
      const hit = routes.find(
        (r) =>
          r.meta &&
          r.meta.phone === acc.group &&
          r.meta.pt === acc.platform &&
          String(r.meta.accountKey || "") === String(acc.accountKey || "")
      );
      return (hit && hit.path) || "";
    },
    go(t) {
      if (!t.path || this.$route.path === t.path) return;
      this.$router.push(t.path).catch(() => {});
    },
  },
};
</script>

<style lang="scss" scoped>
.account-matrix {
  margin-top: 16px;
}

.tiles {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(216px, 1fr));
  gap: 10px;
  margin-top: 8px;
}

.tile {
  padding: 10px 13px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-left: 3px solid transparent;
  border-radius: 2px;
  min-width: 0;

  &.is-clickable {
    cursor: pointer;
  }

  &.is-clickable:hover {
    border-left-color: var(--brand);
    background: var(--brand-soft);
  }
}

.r1 {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.st {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: 0 0 auto;
  background: var(--up);

  &.warn {
    background: var(--down);
  }

  &.idle {
    background: var(--line2);
  }
}

.nm {
  font-size: 13px;
  font-weight: 500;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.r2 {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
}

.pt {
  font-size: 11px;
  color: var(--ink3);
}

.delta {
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;

  &.up {
    color: var(--up);
  }

  &.down {
    color: var(--down);
  }

  &.flat {
    font-weight: 500;
    color: var(--ink3);
  }

  &.idle {
    font-weight: 400;
    color: var(--ink3);
  }
}
</style>
