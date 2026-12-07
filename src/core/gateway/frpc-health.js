"use strict";

const DEFAULT_FRPC_HEALTH_POLICY = Object.freeze({
  failureThreshold: 2,
  startupGraceMs: 15_000,
  restartCooldownMs: 60_000,
});

function createFrpcHealth() {
  return {
    buffer: "",
    lastAttemptAt: 0,
    lastLoginSuccessAt: 0,
    lastProxySuccessAt: 0,
    lastConnectErrorAt: 0,
    lastConnectError: "",
    consecutiveConnectFailures: 0,
  };
}

function consumeFrpcLogLine(health, line, now = Date.now()) {
  const text = String(line || "").trim();
  if (!text) return;

  if (/login to server success/i.test(text)) {
    health.lastLoginSuccessAt = now;
    health.consecutiveConnectFailures = 0;
    health.lastConnectError = "";
    health.lastConnectErrorAt = 0;
    return;
  }

  const connectError = text.match(/connect to server error:\s*(.+)$/i);
  if (connectError) {
    health.lastConnectError = connectError[1].trim();
    health.lastConnectErrorAt = now;
    health.consecutiveConnectFailures += 1;
    return;
  }

  if (/try to connect to server/i.test(text)) {
    health.lastAttemptAt = now;
    return;
  }

  if (/start proxy success/i.test(text)) {
    health.lastProxySuccessAt = now;
  }
}

function consumeFrpcLog(health, chunk, now = Date.now()) {
  if (!health || !chunk) return health;
  health.buffer = `${health.buffer || ""}${String(chunk)}`;
  const lines = health.buffer.split(/\r?\n/);
  health.buffer = lines.pop() || "";
  for (const line of lines) consumeFrpcLogLine(health, line, now);
  return health;
}

function describeFrpcHealth(health, {
  processStatus = "stopped",
  lastStartedAt = "",
  now = Date.now(),
  policy = DEFAULT_FRPC_HEALTH_POLICY,
} = {}) {
  const value = health || createFrpcHealth();
  const alive = processStatus === "running";
  const failures = Number(value.consecutiveConnectFailures) || 0;
  const hasLogin = Boolean(value.lastLoginSuccessAt);
  const startedAt = Date.parse(lastStartedAt || "");
  const withinStartupGrace = Number.isFinite(startedAt)
    && now - startedAt < policy.startupGraceMs;
  const noLoginStale = alive && !hasLogin && !withinStartupGrace;

  let state = "connected";
  if (!alive) state = "offline";
  else if (failures > 0 || noLoginStale) state = "reconnecting";
  else if (!hasLogin && withinStartupGrace) state = "starting";
  else if (!hasLogin) state = "reconnecting";

  const restartSuggested = alive
    && (noLoginStale || (failures >= policy.failureThreshold && value.lastConnectErrorAt > 0));
  const healthy = alive && failures === 0 && !noLoginStale;

  return {
    state,
    healthy,
    restartSuggested,
    lastAttemptAt: value.lastAttemptAt || 0,
    lastLoginSuccessAt: value.lastLoginSuccessAt || 0,
    lastProxySuccessAt: value.lastProxySuccessAt || 0,
    lastConnectErrorAt: value.lastConnectErrorAt || 0,
    lastConnectError: value.lastConnectError || "",
    consecutiveConnectFailures: failures,
  };
}

module.exports = {
  DEFAULT_FRPC_HEALTH_POLICY,
  consumeFrpcLog,
  consumeFrpcLogLine,
  createFrpcHealth,
  describeFrpcHealth,
};
