<template>
  <el-card class="section-card ding-settings" shadow="never">
    <div slot="header" class="card-header">
      <span>钉钉通知（群机器人）</span>
    </div>
    <p class="section-tip">
      在钉钉群添加「自定义机器人」，复制 Webhook 地址填到下面。发布结果、登录失效、数据同步、定时发布等事件会自动推送到群里。Webhook
      只保存在本机并加密，不会上传。
    </p>

    <el-form label-width="120px" size="small" v-loading="loading">
      <el-form-item label="启用通知">
        <el-switch v-model="config.enabled" :disabled="!config.hasWebhook && !draftWebhook" />
        <span class="form-hint">{{ config.hasWebhook || draftWebhook ? '' : '请先填写 Webhook 地址' }}</span>
      </el-form-item>

      <el-form-item label="Webhook 地址">
        <el-input
          v-model="draftWebhook"
          type="password"
          show-password
          :placeholder="config.webhook || 'https://oapi.dingtalk.com/robot/send?access_token=...'"
        />
        <span class="form-hint" v-if="config.hasWebhook">已配置：{{ config.webhook }}（留空表示不修改）</span>
      </el-form-item>

      <el-form-item label="加签密钥（可选）">
        <el-input
          v-model="draftSecret"
          type="password"
          show-password
          placeholder="SEC 开头；机器人开启「签名加密」时必填"
        />
        <span class="form-hint" v-if="config.hasSecret">已配置加签密钥（留空表示不修改）</span>
        <span class="form-hint" v-else>若机器人安全策略是「自定义关键词」，此项留空即可</span>
      </el-form-item>

      <el-form-item label="通知事件">
        <el-checkbox-group v-model="selectedEvents">
          <el-checkbox v-for="ev in eventList" :key="ev.key" :label="ev.key">{{ ev.label }}</el-checkbox>
        </el-checkbox-group>
      </el-form-item>

      <el-form-item>
        <el-button type="primary" size="small" :loading="saving" @click="save">保存配置</el-button>
        <el-button size="small" :loading="testing" @click="test">发送测试消息</el-button>
      </el-form-item>
    </el-form>

    <el-alert v-if="message" :title="message" :type="messageType" :closable="false" show-icon class="ding-alert" />
  </el-card>
</template>

<script>
import { getDingConfig, saveDingConfig, testDingNotify } from "@/utils/dingTalkApi";

const EVENT_LIST = [
  { key: "publish", label: "发布成功/失败" },
  { key: "login", label: "登录态失效" },
  { key: "stats", label: "数据同步完成" },
  { key: "schedule", label: "定时发布提醒" },
];

export default {
  name: "DingSettingsCard",
  data() {
    return {
      loading: false,
      saving: false,
      testing: false,
      config: { enabled: false, webhook: "", hasWebhook: false, events: {} },
      draftWebhook: "",
      selectedEvents: EVENT_LIST.map((e) => e.key),
      message: "",
      messageType: "success",
      eventList: EVENT_LIST,
    };
  },
  mounted() {
    this.load();
  },
  methods: {
    async load() {
      this.loading = true;
      try {
        const res = await getDingConfig();
        if (res && res.ok && res.data) {
          this.config = res.data;
          this.selectedEvents = EVENT_LIST.filter((e) => res.data.events && res.data.events[e.key]).map((e) => e.key);
        }
      } finally {
        this.loading = false;
      }
    },
    buildPayload() {
      const events = {};
      for (const ev of EVENT_LIST) events[ev.key] = this.selectedEvents.includes(ev.key);
      return {
        enabled: this.config.enabled,
        webhook: this.draftWebhook,
        secret: this.draftSecret,
        events,
      };
    },
    async save() {
      this.saving = true;
      this.message = "";
      try {
        const res = await saveDingConfig(this.buildPayload());
        if (!res || !res.ok) {
          this.messageType = "error";
          this.message = (res && res.error) || "保存失败";
          return;
        }
        if (res.data && res.data.error) {
          this.messageType = "error";
          this.message = res.data.error;
          return;
        }
        this.config = res.data || this.config;
        this.draftWebhook = "";
        this.messageType = "success";
        this.message = "配置已保存";
      } finally {
        this.saving = false;
      }
    },
    async test() {
      this.testing = true;
      this.message = "";
      try {
        const res = await testDingNotify(this.buildPayload());
        if (res && res.ok && res.data && res.data.ok) {
          this.messageType = "success";
          this.message = "测试消息已发送，请到钉钉群确认";
          this.load();
        } else {
          this.messageType = "error";
          this.message = (res && res.data && res.data.error) || (res && res.error) || "发送失败";
        }
      } finally {
        this.testing = false;
      }
    },
  },
};
</script>

<style lang="scss" scoped>
.ding-settings {
  margin-top: 16px;
}
.form-hint {
  margin-left: 10px;
  font-size: 12px;
  color: #909399;
}
.ding-alert {
  margin-top: 12px;
}
</style>
