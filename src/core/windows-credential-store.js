const { spawn } = require("node:child_process");
const path = require("node:path");

function isWindows() {
  return process.platform === "win32";
}

function powershellPath() {
  return path.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runPowerShell(script, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(powershellPath(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; [Console]::InputEncoding=New-Object Text.UTF8Encoding($false); [Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); " + script], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, PSModulePath: [path.join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/Modules"), path.join(process.env.ProgramFiles || "C:\\Program Files", "WindowsPowerShell/Modules")].join(";") },
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(value);
    };
    const timeout = setTimeout(() => {
      child.kill();
      finish(new Error("Windows 凭据处理超时，请稍后重试。"));
    }, 15000);
    child.stdin.on("error", () => {});
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", error => finish(error));
    child.once("close", (code) => {
      if (code === 0) finish(null, stdout.trim());
      else finish(new Error(stderr.trim() || `Windows 凭据处理失败（退出码 ${code}）。`));
    });
    child.stdin.end(String(input || ""));
  });
}

class WindowsCredentialStore {
  async protect(value) {
    if (!isWindows()) {
      throw new Error("88FRP 账号加密仅支持 Windows 桌面端。");
    }
    const encrypted = await runPowerShell(
      "Add-Type -AssemblyName System.Security; $b=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'LocalMachine'))", value);
    return `machine:${encrypted}`;
  }

  async unprotect(value, { rawDpapi = false } = {}) {
    if (!value) return "";
    if (!isWindows()) {
      throw new Error("88FRP 账号加密仅支持 Windows 桌面端。");
    }
    // Early Windows service builds saved raw DPAPI base64 without a prefix,
    // including account, access-center and console-auth credentials.
    const legacyRawDpapi = /^AQAAANCMnd8BFdERjHoAwE\/Cl\+s/.test(value);
    if (value.startsWith("machine:") || rawDpapi || legacyRawDpapi) {
      const preferredScope = value.startsWith("machine:") ? "LocalMachine" : "CurrentUser";
      const scopes = preferredScope === "LocalMachine"
        ? ["LocalMachine", "CurrentUser"]
        : ["CurrentUser", "LocalMachine"];
      let lastError = null;
      for (const scope of scopes) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            return await runPowerShell(
              "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $e=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($e,$null,'"
                + scope + "'))",
              value.replace(/^machine:/, "")
            );
          } catch (error) {
            lastError = error;
            await delay(120 * (attempt + 1));
          }
        }
      }
      throw new Error(`Windows 本机凭据读取失败：${lastError?.message || "未知错误"}`);
    }
    return runPowerShell(
      "$secure=ConvertTo-SecureString -String ([Console]::In.ReadToEnd()) ; $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure); try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }",
      value
    );
  }
}

module.exports = {
  WindowsCredentialStore,
};
