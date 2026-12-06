<template>
  <el-card class="section-card keepalive-settings" shadow="never">
    <div slot="header" class="card-header">
      <span>视频号登录保活</span>
    </div>
    <p class="section-tip">
      视频号的 sessionid 不按时间过期，但服务端可以随时作废，「长期未用」是常见诱因。
      开启后，应用会每 60 分钟在后台打开一次视频号创作者中心（隐藏窗口，不打扰操作），
      让会话保持活跃；掉线时会推送到钉钉。
    </p>
    <p class="section-tip">
      默认关闭。关闭时仍有「登录态巡检」在跑——它每 30 分钟检查一次全部账号的登录态，
      掉线会发系统通知，只是不会主动去维持会话。
    </p>

    <el-form label-width="120px" size="small" v-loading="loading">
      <el-form-item label="启用主动保活">
        <el-switch v-model="enabled" :disabled="saving" @change="save" />
        <span class="form-hint">{{ enabled ? '已开启，每 60 分钟一轮' : '已关闭，仅保留登录态巡检' }}</span>
      </el-form-item>
    </el-form>

    <el-alert
      v-if="message"
      :title="message"
      :type="messageType"
      :closable="false"
      show-icon
      class="keepalive-alert"
    />
  </el-card>
</template>

<script>
import { getKeepAliveConfig, saveKeepAliveConfig } from "@/utils/keepAliveApi";

export default {
  name: "KeepAliveSettingsCard",
  data() {
    return {
      loading: false,
      saving: false,
      enabled: false,
      message: "",
      messageType: "success",
    };
  },
  mounted() {
    this.load();
  },
  methods: {
    async load() {
      this.loading = true;
      try {
        const res = await getKeepAliveConfig();
        if (res && res.ok && res.data) {
          this.enabled = Boolean(res.data.enabled);
        }
      } finally {
        this.loading = false;
      }
    },
    async save() {
      this.saving = true;
      this.message = "";
      const target = this.enabled;
      try {
        const res = await saveKeepAliveConfig({ enabled: target });
        if (!res || !res.ok) {
          // 保存失败要把开关拨回去，否则界面和实际状态不一致
          this.enabled = !target;
          this.messageType = "error";
          this.message = (res && res.error) || "保存失败";
          return;
        }
        this.messageType = "success";
        this.message = target
          ? "已开启，2 分钟后跑第一轮，之后每 60 分钟一轮"
          : "已关闭，保活定时器已停止";
      } finally {
        this.saving = false;
      }
    },
  },
};
</script>

<style lang="scss" scoped>
.keepalive-settings {
  margin-top: 16px;
}
.form-hint {
  margin-left: 10px;
  font-size: 12px;
  color: #909399;
}
.keepalive-alert {
  margin-top: 12px;
}
</style>
