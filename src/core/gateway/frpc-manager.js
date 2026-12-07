"use strict";

const fs = require("node:fs");
const { ManagedProcess } = require("./managed-process");
const { isPidAlive } = require("../../shared/process-utils");
const {
  DEFAULT_FRPC_HEALTH_POLICY,
  consumeFrpcLog,
  createFrpcHealth,
  describeFrpcHealth,
} = require("./frpc-health");

class FrpcManager {
  constructor({ store, binaryPath, logger, spawnImpl }) {
    this.store = store;
    this.binaryPath = binaryPath;
    this.logger = logger;
    this.process = new ManagedProcess({
      name: "frpc",
      statusKey: "frpc",
      binaryPath,
      args: ["-c", store.frpcConfigPath],
      env: {},
      store,
      logAppender: (text) => store.appendFrpcLog(text),
      onLog: (text) => this.observeLog(text),
      spawnImpl,
      startupGraceMs: 900,
    });
    this.applyQueue = Promise.resolve();
    this.health = createFrpcHealth();
    this.healthInitialized = false;
    this.lastHealthRestartAt = 0;
  }

  observeLog(text) {
    consumeFrpcLog(this.health, text);
  }

  ensureHealthInitialized() {
    if (this.healthInitialized) return;
    this.healthInitialized = true;
    if (typeof this.store.readFrpcLogTail !== "function") return;
    const tail = this.store.readFrpcLogTail();
    if (tail) consumeFrpcLog(this.health, tail);
  }

  resetHealth(initialized = true) {
    this.health = createFrpcHealth();
    this.healthInitialized = initialized;
  }

  getHealth(processStatus = this.process.getStatus()) {
    this.ensureHealthInitialized();
    return describeFrpcHealth(this.health, {
      processStatus: processStatus.status,
      lastStartedAt: processStatus.lastStartedAt,
    });
  }

  getBinaryStatus() {
    return {
      path: this.binaryPath || "",
      exists: Boolean(this.binaryPath && fs.existsSync(this.binaryPath)),
    };
  }

  getStatus() {
    const processStatus = this.process.getStatus();
    const health = this.getHealth(processStatus);
    const status = processStatus.status === "running" && health.state === "reconnecting"
      ? "reconnecting"
      : processStatus.status;
    const connectError = String(health.lastConnectError || "").trim();
    const reconnectError = /deadline|timeout|timed out|i\/o/i.test(connectError)
      ? "连接 88FRP 节点超时，后台会自动重建备用通道。"
      : connectError
        ? `无法登录 88FRP 节点：${connectError}。后台会自动恢复。`
        : "frpc 暂时无法登录 88FRP 节点，后台会自动恢复。";
    return {
      ...processStatus,
      status,
      healthy: status === "running" && health.healthy,
      connectionState: health.state,
      restartSuggested: health.restartSuggested,
      lastLoginSuccessAt: health.lastLoginSuccessAt || null,
      consecutiveConnectFailures: health.consecutiveConnectFailures,
      lastConnectError: health.lastConnectError,
      lastError: status === "reconnecting" ? reconnectError : processStatus.lastError,
      binary: this.getBinaryStatus(),
    };
  }

  canRecoverUnhealthy() {
    return Date.now() - this.lastHealthRestartAt >= DEFAULT_FRPC_HEALTH_POLICY.restartCooldownMs;
  }

  async recoverUnhealthy(reason = "login-timeout") {
    if (!this.canRecoverUnhealthy()) return this.getStatus();
    this.lastHealthRestartAt = Date.now();
    await this.process.stop();
    this.resetHealth(true);
    const status = await this.process.start();
    await this.store.appendAudit("frpc.recover", "success", {
      reason,
      pid: status.pid,
    });
    return this.getStatus();
  }

  async applyConfig(configText, { startIfChanged = true } = {}) {
    const task = this.applyQueue.catch(() => {}).then(async () => {
      if (!this.getBinaryStatus().exists) {
        throw new Error(`未找到 frpc 可执行文件：${this.binaryPath || "未配置"}`);
      }
      const currentText = this.store.readFrpcConfig();
      if (currentText === configText) {
        if (!startIfChanged) return { changed: false };
        const current = this.getStatus();
        if (current.restartSuggested) {
          return {
            changed: false,
            restarted: true,
            status: await this.recoverUnhealthy("login-timeout"),
          };
        }
        if (current.status === "stopped" || current.status === "error") {
          this.resetHealth(true);
          const status = await this.process.start();
          return { changed: false, restarted: true, status };
        }
        return { changed: false };
      }
      const wasRunning = this.process.getStatus().status === "running";
      if (wasRunning) await this.process.stop();
      this.resetHealth(true);
      try {
        this.store.writeFrpcConfig(configText);
        if (startIfChanged) await this.process.start();
        await this.store.appendAudit("frpc.apply", "success", {
          changed: true,
          wasRunning,
        });
        return { changed: true };
      } catch (error) {
        if (currentText) {
          this.store.writeFrpcConfig(currentText);
          try {
            await this.process.start();
            await this.store.appendAudit("frpc.rollback", "success", {
              reason: error.message,
            });
          } catch (rollbackError) {
            await this.store.appendAudit("frpc.rollback", "failed", {
              reason: error.message,
              rollbackError: rollbackError.message,
            });
          }
        }
        await this.store.appendAudit("frpc.apply", "failed", { error: error.message });
        throw error;
      }
    });
    this.applyQueue = task.catch(() => {});
    return task;
  }

  async start() {
    if (!this.store.readFrpcConfig()) throw new Error("统一 frpc 配置尚未生成。");
    const current = this.getStatus();
    if (current.status === "running" && current.pid && isPidAlive(current.pid)) {
      if (current.restartSuggested) return this.recoverUnhealthy("login-timeout");
      return current;
    }
    if (current.status === "reconnecting" && current.pid && isPidAlive(current.pid)) {
      if (current.restartSuggested) return this.recoverUnhealthy("login-timeout");
      return current;
    }
    this.resetHealth(true);
    await this.process.start();
    await this.store.appendAudit("frpc.start", "success", {
      pid: this.process.getStatus().pid,
    });
    return this.getStatus();
  }

  async stop() {
    const status = await this.process.stop();
    this.resetHealth(false);
    await this.store.appendAudit("frpc.stop", "success", {});
    return status;
  }

  async restart() {
    await this.stop();
    this.resetHealth(false);
    const status = await this.start();
    await this.store.appendAudit("frpc.restart", "success", { pid: status.pid });
    return status;
  }
}

module.exports = {
  FrpcManager,
};
