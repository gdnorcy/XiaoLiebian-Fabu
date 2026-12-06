"use strict";

// 必须在首次 console.* 之前安装，防止输出管道被外部关闭时异步 EPIPE 崩溃主进程
import { installStdioEpipeGuard } from "./services/stdioEpipeGuard";
installStdioEpipeGuard();

const electron = require("electron");
if (typeof electron !== "object" || !electron.app) {
  const runAsNode = process.env.ELECTRON_RUN_AS_NODE;
  if (runAsNode && String(runAsNode).trim() !== "") {
    console.error(
      "MatrixMedia: 检测到环境变量 ELECTRON_RUN_AS_NODE 已开启，主进程会得到 npm 的 electron 路径字符串而非 API。",
      "请先取消该变量后再启动，例如：ELECTRON_RUN_AS_NODE= electron . cli publish --help"
    );
  } else {
    console.error(
      "MatrixMedia: require('electron') 异常，请使用「electron .」从项目根启动（勿直接 electron path/to/main.js）。",
      typeof electron
    );
  }
  process.exit(1);
}
const app = electron.app;

/**
 * 显示名已改为「晓裂变 · 发布」，但已有安装的用户数据目录必须继续沿用旧名，
 * 否则 Electron 会按新的 productName 另建一个空目录，导致：
 *   - 所有账号的登录态（partition / cookie）丢失
 *   - AI 设置、钉钉配置、视频号保活状态、评论缓存全部重置
 *
 * 只在旧目录确实存在时才接管：全新安装的机器走 Electron 默认逻辑，
 * 不会因为 setPath 指向一个不存在的目录而抛错。
 * 将来要做目录迁移，改这里即可。
 */
try {
  const legacyUserData = path.join(app.getPath("appData"), "matrix-video");
  if (fs.existsSync(legacyUserData)) {
    app.setPath("userData", legacyUserData);
  }
} catch (e) {
  console.error("MatrixMedia: 固定用户数据目录失败，回退到默认路径", e && e.message);
}

const { Tray, nativeImage, Menu, dialog, screen, shell } = electron;

import initWindow from "./services/windowManager";
import DisableButton from "./config/DisableButton";
import fs from "fs";
import path from "path";
import pie from "puppeteer-in-electron";
import { isCliMode, runCliMain } from "./cli";
import { startScheduledPublishScheduler } from "./services/scheduledPublish";
import { startLoginHealthCheck } from "./services/loginHealthCheck";
import {
  installMainProcessLogFile,
  getMainProcessLogDir,
  getMainProcessLogFilePath,
  clearMainProcessLogFile,
} from "./services/mainProcessLogFile";
import {
  hasActivePublishTasks,
  cancelPuppeteerTasks,
} from "./services/puppeteerFile";
import { destroyAccountLoginWindows } from "./services/accountLoginWindowManager";
import { closeAllSocksBridges } from "./services/socksBridge";
import { ensureAccountRecordsMigrated } from "./services/accountMigration";
import { initializeElectronRuntime } from "./services/electronStartup";
import { checkUpstreamUpdate } from "./services/updateChecker";
import { sendDingNotify } from "./services/dingTalkService";
import { readKeepAliveSettings } from "./services/keepAliveSettings";
import { startSphKeepAlive } from "./services/sphKeepAlive.js";

const cliMode = isCliMode(process.argv);

// 确保 dev / cli / 打包后 userData 路径一致（都用 matrix-video）
// 否则 persist: partition 的 cookie 会存在不同目录，登录状态不共享
if (app.name !== "matrix-video") {
  app.name = "matrix-video";
}
installMainProcessLogFile(app);

if (process.platform === "win32") {
  app.setAppUserModelId("com.matrix.video");
}

if (!cliMode) {
  const gotTheLock = app.requestSingleInstanceLock();
  if (!gotTheLock) {
    app.quit();
  }
}

app.commandLine.appendSwitch("disable-features", "OutOfBlinkCors");

if (!cliMode) {
  app.on("window-all-closed", () => {
    app.quit();
  });
}

let tray;
let mainWin = null;
let allowQuit = false;

function notifyQuitWarning() {
  const win = mainWin && !mainWin.isDestroyed() ? mainWin : null;
  if (win && win.webContents && !win.webContents.isDestroyed()) {
    win.webContents.send("app-quit-toast");
  }
}

function performQuit() {
  if (hasActivePublishTasks()) {
    cancelPuppeteerTasks("应用退出，已中断发布");
  }
  destroyAccountLoginWindows();
  allowQuit = true;
  app.quit();
}

function requestQuit() {
  if (allowQuit) {
    app.quit();
    return;
  }
  notifyQuitWarning();
  const parent = mainWin && !mainWin.isDestroyed() ? mainWin : undefined;
  const choice = dialog.showMessageBoxSync(parent, {
    type: "warning",
    title: "退出程序",
    message: "退出会停止正在发布的视频，确定要退出吗？",
    buttons: ["退出", "取消"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (choice === 0) performQuit();
}

/**
 * 检查上游新版本 → 只发钉钉，不弹任何窗口。
 *
 * 这里查的是**原仓库**的 Release，拿到的安装包会把「晓裂变 · 发布」整个覆盖掉，
 * 所以既不能自动下载，也不能让终端用户看到「发现新版本」的提示。
 * 结果只推给运营（钉钉群），要不要合并、要不要出包由人决定。
 *
 * @param {object} options
 * @param {boolean} options.manual 托盘菜单手动触发：没有新版本时也回一条，否则点了没反馈
 * @param {boolean} options.onlyIfNew 自动检查用：已经通知过的版本不重复推，避免每次启动都刷屏
 */
const UPDATE_NOTIFY_STATE = "update-notify-state.json";

function readUpdateNotifyState() {
  try {
    return (
      JSON.parse(
        fs.readFileSync(
          path.join(app.getPath("userData"), UPDATE_NOTIFY_STATE),
          "utf8"
        )
      ) || {}
    );
  } catch (_) {
    return {};
  }
}

function writeUpdateNotifyState(state) {
  try {
    fs.writeFileSync(
      path.join(app.getPath("userData"), UPDATE_NOTIFY_STATE),
      JSON.stringify(state)
    );
  } catch (e) {
    console.warn("[update] 写入通知状态失败:", e && e.message);
  }
}

async function checkUpdateAndNotify({ manual = false, onlyIfNew = false } = {}) {
  try {
    // 这里查的是「上游仓库」，只用来提醒我们自己合并，不进客户端界面。
    // 客户端自己的版本检查走 ipcMain 的 check-for-updates（查自有仓库）。
    // TODO(对外发版前必须做)：整段搬到 scripts/check-upstream.js，从客户端移除。
    const result = await checkUpstreamUpdate();
    if (!result || !result.latestVersion) {
      console.warn("[update] 未能获取上游版本信息");
      if (manual) {
        await sendDingNotify("update", {
          hasUpdate: false,
          currentVersion: result ? result.currentVersion : "",
          latestVersion: "",
        });
      }
      return;
    }

    if (!result.hasUpdate) {
      if (manual) {
        await sendDingNotify("update", {
          hasUpdate: false,
          currentVersion: result.currentVersion,
          latestVersion: result.latestVersion,
        });
      }
      return;
    }

    const state = readUpdateNotifyState();
    if (onlyIfNew && state.lastNotifiedVersion === result.latestVersion) {
      console.log(`[update] 上游 v${result.latestVersion} 已通知过，跳过`);
      return;
    }

    const sent = await sendDingNotify("update", {
      hasUpdate: true,
      currentVersion: result.currentVersion,
      latestVersion: result.latestVersion,
      upstreamBase: result.upstreamBase,
      releaseName: result.releaseName,
      releaseBody: result.releaseBody,
      url: result.releaseUrl,
    });
    // 只有真的发出去了才记版本号；没配钉钉时下次启动还会再试
    if (sent && sent.ok) {
      writeUpdateNotifyState({
        ...state,
        lastNotifiedVersion: result.latestVersion,
        lastNotifiedAt: Date.now(),
      });
    } else {
      console.warn("[update] 钉钉通知未发出:", (sent && sent.error) || "未知原因");
    }
  } catch (e) {
    console.error("[update] 检查更新失败:", e && (e.stack || e.message));
  }
}

// 启动后延迟检查一次：不阻塞启动，也不打扰用户
function scheduleStartupUpdateCheck() {
  setTimeout(() => {
    checkUpdateAndNotify({ onlyIfNew: true });
  }, 15000);
}

if (!cliMode) {
  app.on("before-quit", (event) => {
    if (allowQuit) return;
    // ponytail: 本地开发热重启会被 kill，跳过退出二次确认，避免卡死
    if (process.env.NODE_ENV === "development") {
      allowQuit = true;
      return;
    }
    event.preventDefault();
    setImmediate(() => {
      requestQuit();
    });
  });
}

// Electron 24 的 net 模块（SimpleURLLoader）遇到代理隧道类网络错误时，即使
// 请求上挂了 error 监听，仍会把错误以 uncaughtException 形式抛出（如
// net::ERR_TUNNEL_CONNECTION_FAILED），默认行为是弹「主进程错误」对话框。
// 这里兜底记录日志、不弹框不退出；真正的请求失败仍由各调用方的
// error/reject 路径处理。注意：handler 内不能再 throw（会递归触发本事件）。
process.on("uncaughtException", (err) => {
  const message = err && err.message ? String(err.message) : String(err);
  if (/^net::ERR_/.test(message)) {
    console.error("[main] net 网络错误已兜底（不弹框不退出）:", message);
    return;
  }
  console.error("[main] uncaughtException（已记录，不弹框不退出）:", err && (err.stack || message));
});

async function startApplication() {
  try {
    await initializeElectronRuntime({ app, pie });
    // 账号记录「分组新模型」一次性迁移（幂等，失败自动回退历史规则）
    ensureAccountRecordsMigrated();
    if (cliMode) {
      console.log("[startup] CLI 参数已识别，开始执行命令");
      const code = await runCliMain(process.argv);
      const exitCode = typeof code === "number" ? code : 0;
      console.log(`[startup] CLI 执行结束，退出码=${exitCode}`);
      app.exit(exitCode);
      return;
    }
    onAppReady();
  } catch (err) {
    const message = err && err.stack ? err.stack : String(err);
    console.error("[startup] Electron/Puppeteer 启动失败:", message);
    app.exit(1);
  }
}

startApplication();

function onAppReady() {
  startScheduledPublishScheduler();
  // 上游有新版本只推钉钉，不在客户端弹窗（见 checkUpdateAndNotify）
  scheduleStartupUpdateCheck();
  // 登录态定时巡检（仅 GUI；CLI 模式在 startApplication 提前 return，不会走到这里）
  // 覆盖全部账号，负责「发现掉线」。
  startLoginHealthCheck({
    focusMainWindow: () => {
      if (mainWin && !mainWin.isDestroyed()) {
        if (!mainWin.isVisible()) mainWin.show();
        mainWin.focus();
      }
    },
  });
  // 视频号主动保活：默认关闭，用户在设置里开启后才跑。
  // 与上面的巡检并存——巡检负责发现掉线，保活负责维持会话活跃。
  // 见 src/main/services/keepAliveSettings.js 顶部的说明。
  if (readKeepAliveSettings().enabled) {
    startSphKeepAlive();
  }
  initWindow((win) => {
    mainWin = win;

    // 拦截窗口关闭：未确认退出时隐藏窗口而非销毁，避免 "Object has been destroyed"
    win.on("close", (event) => {
      if (!allowQuit) {
        event.preventDefault();
        win.hide();
      }
    });

    const iconPath = path.join(__static, "logo.png");
    console.log(iconPath);
    let icon = nativeImage.createFromPath(iconPath);
    if (process.platform === "darwin" && !icon.isEmpty()) {
      const scale = screen.getPrimaryDisplay().scaleFactor || 1;
      const target = Math.round(10 * scale);
      const { width, height } = icon.getSize();
      if (width > target || height > target) {
        icon = icon.resize({ width: target, height: target });
      }
    }
    tray = new Tray(icon);
    const contextMenu = Menu.buildFromTemplate([
      {
        label: "显示主界面",
        click: () => {
          win.show();
        },
      },
      {
        label: "设置",
        click: function () {
          console.log("setting");
          win.webContents.send("goSetting");
        },
      },
      {
        label: "检查上游更新（推送到钉钉）",
        click: () => {
          checkUpdateAndNotify({ manual: true });
        },
      },
      {
        label: "重启应用",
        click: function () {
          dialog
            .showMessageBox(win, {
              type: "question",
              title: "重启应用",
              message: "是否重启应用？",
              buttons: ["是", "否"],
            })
            .then((result) => {
              if (result.response === 0) {
                win.reload();
              }
            });
        },
      },
      {
        label: "打开日志目录",
        click: () => {
          const logDir = getMainProcessLogDir(app);
          shell.openPath(logDir).then((errMsg) => {
            if (errMsg) {
              dialog.showErrorBox("无法打开日志目录", errMsg);
            }
          });
        },
      },
      {
        label: "导出今日日志",
        click: async () => {
          const logPath = getMainProcessLogFilePath(app);
          const result = await dialog.showSaveDialog(win, {
            title: "导出今日日志",
            defaultPath: path.basename(logPath),
            filters: [
              { name: "日志文件", extensions: ["log"] },
              { name: "所有文件", extensions: ["*"] },
            ],
          });
          if (result.canceled || !result.filePath) return;
          try {
            fs.mkdirSync(path.dirname(logPath), { recursive: true });
            fs.closeSync(fs.openSync(logPath, "a"));
            fs.copyFileSync(logPath, result.filePath);
            await dialog.showMessageBox(win, {
              type: "info",
              title: "导出今日日志",
              message: "今日日志已导出。",
              buttons: ["确定"],
            });
          } catch (e) {
            dialog.showErrorBox(
              "导出失败",
              e && e.message ? e.message : String(e)
            );
          }
        },
      },
      {
        label: "清除日志",
        click: async () => {
          const first = await dialog.showMessageBox(win, {
            type: "warning",
            title: "清除日志",
            message:
              "将清除日志目录下所有按天保存的日志，且不可恢复。是否继续？",
            buttons: ["继续", "取消"],
            defaultId: 1,
            cancelId: 1,
          });
          if (first.response !== 0) return;
          const second = await dialog.showMessageBox(win, {
            type: "warning",
            title: "再次确认",
            message: "请再次确认：确定要清除所有日志吗？",
            buttons: ["清除", "取消"],
            defaultId: 1,
            cancelId: 1,
          });
          if (second.response !== 0) return;
          try {
            clearMainProcessLogFile(app);
            await dialog.showMessageBox(win, {
              type: "info",
              title: "清除日志",
              message: "日志已清除。",
              buttons: ["确定"],
            });
          } catch (e) {
            dialog.showErrorBox(
              "清除失败",
              e && e.message ? e.message : String(e)
            );
          }
        },
      },
      {
        label: "退出程序",
        click: () => {
          app.quit();
        },
      },
    ]);

    tray.setContextMenu(contextMenu);
    tray.setToolTip("晓裂变 · 发布");
    tray.on("click", () => {
      win.isVisible() ? win.hide() : win.show();
    });
    app.on("will-quit", () => {
      destroyAccountLoginWindows();
      closeAllSocksBridges();
      tray.destroy();
    });
  });
  DisableButton.Disablef12();
  if (process.env.NODE_ENV === "development") {
    try {
      const {
        default: installExtension,
        VUEJS_DEVTOOLS,
      } = require("electron-devtools-installer");
      installExtension(VUEJS_DEVTOOLS)
        .then((name) => console.log(`installed: ${name}`))
        .catch((err) =>
          console.log("Unable to install `vue-devtools`: \n", err)
        );
    } catch (err) {
      console.log("electron-devtools-installer 加载失败:", err);
    }
  }
}

app.on("browser-window-created", () => {
  if (!cliMode) {
    console.log("window-created");
  }
});
