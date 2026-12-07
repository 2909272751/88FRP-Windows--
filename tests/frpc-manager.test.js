const test = require("node:test");
const assert = require("node:assert/strict");

const { FrpcManager } = require("../src/core/gateway/frpc-manager");

function createStore(initialConfig = 'serverAddr = "203.0.113.10"\n') {
  let config = initialConfig;
  let logTail = "";
  const audits = [];
  return {
    readFrpcConfig: () => config,
    writeFrpcConfig: (text) => { config = text; },
    readFrpcLogTail: () => logTail,
    setLogTail: (text) => { logTail = text; },
    readRuntime: () => ({
      frpc: {
        status: "running",
        pid: process.pid,
        lastStartedAt: new Date().toISOString(),
        lastError: "",
      },
    }),
    saveRuntime: () => {},
    appendAudit: async (action, outcome, detail) => {
      audits.push({ action, outcome, detail });
    },
    appendFrpcLog: async () => {},
    audits,
  };
}

function createRunningProcess() {
  const calls = [];
  let status = {
    status: "running",
    pid: process.pid,
    lastStartedAt: new Date().toISOString(),
    lastExitCode: null,
    lastError: "",
  };
  return {
    calls,
    getStatus: () => ({ ...status }),
    async start() {
      calls.push("start");
      status = {
        ...status,
        status: "running",
        pid: process.pid,
        lastStartedAt: new Date().toISOString(),
        lastError: "",
      };
      return { ...status };
    },
    async stop() {
      calls.push("stop");
      status = { ...status, status: "stopped", pid: null, lastError: "" };
      return { ...status };
    },
  };
}

function createManager(store) {
  const manager = new FrpcManager({
    store,
    binaryPath: __filename,
    logger: { info() {}, warn() {}, error() {} },
  });
  manager.process = createRunningProcess();
  return manager;
}

test("frpc 登录连续超时后，下一次启动检查会重建进程", async () => {
  const store = createStore();
  const manager = createManager(store);
  manager.observeLog(
    "2026-12-07 09:00:00 [W] connect to server error: i/o deadline reached\n" +
    "2026-12-07 09:00:20 [W] connect to server error: i/o deadline reached\n"
  );

  const before = manager.getStatus();
  assert.equal(before.status, "reconnecting");
  assert.equal(before.restartSuggested, true);

  const after = await manager.start();
  assert.deepEqual(manager.process.calls, ["stop", "start"]);
  assert.equal(after.status, "running");
  assert.equal(store.audits.some((item) => item.action === "frpc.recover"), true);
});

test("frpc 配置变化时会停止旧进程并启动新配置", async () => {
  const store = createStore('serverAddr = "203.0.113.10"\n');
  const manager = createManager(store);
  const nextConfig = 'serverAddr = "198.51.100.20"\n';

  const result = await manager.applyConfig(nextConfig);

  assert.equal(result.changed, true);
  assert.equal(store.readFrpcConfig(), nextConfig);
  assert.deepEqual(manager.process.calls, ["stop", "start"]);
});

test("frpc 日志尾部已有失败记录时也能在首次状态检查中识别", () => {
  const store = createStore();
  store.setLogTail(
    "2026-12-07 09:00:00 [W] connect to server error: i/o deadline reached\n" +
    "2026-12-07 09:00:20 [W] connect to server error: i/o deadline reached\n"
  );
  const manager = createManager(store);

  const status = manager.getStatus();

  assert.equal(status.status, "reconnecting");
  assert.equal(status.consecutiveConnectFailures, 2);
  assert.match(status.lastError, /超时.*自动重建/);
});
