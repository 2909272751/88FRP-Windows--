const test = require("node:test");
const assert = require("node:assert/strict");

const {
  consumeFrpcLog,
  createFrpcHealth,
  describeFrpcHealth,
} = require("../src/core/gateway/frpc-health");

const BASE_TIME = Date.parse("2026-12-07T09:00:00.000Z");

test("frpc 连续连接超时后会标记为需要恢复", () => {
  const health = createFrpcHealth();
  consumeFrpcLog(
    health,
    [
      "2026-12-07 09:00:00 [I] login to server success, get run id [abc]",
      "2026-12-07 09:01:00 [I] try to connect to server...",
      "2026-12-07 09:01:10 [W] connect to server error: i/o deadline reached",
      "2026-12-07 09:01:30 [I] try to connect to server...",
      "2026-12-07 09:01:40 [W] connect to server error: i/o deadline reached",
      "",
    ].join("\n"),
    BASE_TIME
  );

  const status = describeFrpcHealth(health, {
    processStatus: "running",
    lastStartedAt: new Date(BASE_TIME - 60_000).toISOString(),
    now: BASE_TIME,
  });
  assert.equal(status.state, "reconnecting");
  assert.equal(status.healthy, false);
  assert.equal(status.restartSuggested, true);
  assert.equal(status.consecutiveConnectFailures, 2);
  assert.equal(status.lastConnectError, "i/o deadline reached");
});

test("frpc 重新登录成功后清除连接失败状态", () => {
  const health = createFrpcHealth();
  consumeFrpcLog(
    health,
    [
      "2026-12-07 09:00:00 [W] connect to server error: EOF",
      "2026-12-07 09:00:01 [W] connect to server error: i/o deadline reached",
      "2026-12-07 09:00:02 [I] login to server success, get run id [def]",
      "",
    ].join("\n"),
    BASE_TIME
  );

  const status = describeFrpcHealth(health, {
    processStatus: "running",
    lastStartedAt: new Date(BASE_TIME - 60_000).toISOString(),
    now: BASE_TIME,
  });
  assert.equal(status.state, "connected");
  assert.equal(status.healthy, true);
  assert.equal(status.restartSuggested, false);
  assert.equal(status.consecutiveConnectFailures, 0);
  assert.equal(status.lastConnectError, "");
});

test("frpc 日志分块到达时仍能识别登录成功", () => {
  const health = createFrpcHealth();
  consumeFrpcLog(health, "2026-12-07 09:00:00 [I] login to server suc", BASE_TIME);
  assert.equal(health.lastLoginSuccessAt, 0);
  consumeFrpcLog(health, "cess, get run id [abc]\n", BASE_TIME + 1);
  assert.equal(health.lastLoginSuccessAt, BASE_TIME + 1);
  assert.equal(health.consecutiveConnectFailures, 0);
});

test("frpc 长时间没有登录证据时会建议重建进程", () => {
  const health = createFrpcHealth();
  const status = describeFrpcHealth(health, {
    processStatus: "running",
    lastStartedAt: new Date(BASE_TIME - 60_000).toISOString(),
    now: BASE_TIME,
  });
  assert.equal(status.state, "reconnecting");
  assert.equal(status.restartSuggested, true);
  assert.equal(status.healthy, false);
});

test("frpc 刚启动且尚未输出登录结果时保留启动宽限", () => {
  const health = createFrpcHealth();
  const status = describeFrpcHealth(health, {
    processStatus: "running",
    lastStartedAt: new Date(BASE_TIME - 1_000).toISOString(),
    now: BASE_TIME,
  });
  assert.equal(status.state, "starting");
  assert.equal(status.restartSuggested, false);
  assert.equal(status.healthy, true);
});
