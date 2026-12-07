param(
  [string]$PublishDir = "",
  [string]$ZipPath = ""
)

$ErrorActionPreference = "Stop"

# Never trust the process CWD for relative paths: PowerShell's own cmdlets use
# $PWD, but .NET APIs and native tools use the process working directory, which
# stays where the shell started. Anchor everything to the script location.
$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$Source = Join-Path $ProjectRoot "src\windows-launcher\WpfClient.cs"
$GatewaySource = Join-Path $ProjectRoot "src\windows-launcher\GatewayWorkspace.cs"
$DomainSource = Join-Path $ProjectRoot "src\windows-launcher\DomainTab.cs"
$ConsoleSecuritySource = Join-Path $ProjectRoot "src\windows-launcher\ConsoleSecurityWindow.cs"
$ThemeSource = Join-Path $ProjectRoot "src\windows-launcher\ClientThemePalette.cs"
$UiStylesSource = Join-Path $ProjectRoot "src\windows-launcher\ClientUiStyles.cs"
$DistDir = Join-Path $ProjectRoot "dist"
$DefaultPublishDir = Join-Path $DistDir "88FRP-Windows"
$BackendExe = Join-Path $DistDir "88frp-web.exe"
$CaddyExe = Join-Path $ProjectRoot "bin\amd64\caddy.exe"
$CaddyBuildScript = Join-Path $ProjectRoot "scripts\build-caddy.ps1"
$Csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$WpfDir = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\WPF"
$IconPath = Join-Path $ProjectRoot "assets\88frp-logo.ico"
$ManifestPath = Join-Path $ProjectRoot "src\windows-launcher\app.manifest"

if (-not $PublishDir) { $PublishDir = $DefaultPublishDir }
if (-not $ZipPath) { $ZipPath = Join-Path $DistDir "88FRP-Windows.zip" }
$OutputExe = Join-Path $PublishDir "88FRP.exe"

if (-not (Test-Path $Csc)) { throw "Cannot find .NET Framework C# compiler: $Csc" }
if (-not (Test-Path $IconPath)) { throw "Cannot find app icon: $IconPath" }
if (-not (Test-Path $ManifestPath)) { throw "Cannot find app manifest: $ManifestPath" }
if (-not (Test-Path $DomainSource)) { throw "Cannot find DomainTab.cs: $DomainSource" }

if (-not (Test-Path $BackendExe)) {
  Push-Location $ProjectRoot
  try { npm run build:web:single } finally { Pop-Location }
}
if (-not (Test-Path $CaddyExe)) {
  & powershell -ExecutionPolicy Bypass -File $CaddyBuildScript
  if ($LASTEXITCODE -ne 0) { throw "Caddy build failed." }
}

New-Item -ItemType Directory -Force -Path $PublishDir | Out-Null

# Build the reference list explicitly. Passing "/reference:(expr)" does not work:
# csc receives the literal parentheses and fails with CS2005.
$refs = @(
  "System.dll",
  "System.Core.dll",
  "Microsoft.CSharp.dll",
  "System.Drawing.dll",
  "System.Windows.Forms.dll",
  "System.Web.Extensions.dll",
  (Join-Path $WpfDir "WindowsBase.dll"),
  (Join-Path $WpfDir "PresentationCore.dll"),
  (Join-Path $WpfDir "PresentationFramework.dll"),
  "System.Xaml.dll"
)

$argList = New-Object System.Collections.Generic.List[string]
$argList.Add("/nologo")
$argList.Add("/target:winexe")
$argList.Add("/platform:x64")
$argList.Add("/codepage:65001")
$argList.Add("/win32icon:$IconPath")
$argList.Add("/win32manifest:$ManifestPath")
$argList.Add("/out:$OutputExe")
foreach ($r in $refs) { $argList.Add("/reference:$r") }
$argList.Add($Source)
$argList.Add($GatewaySource)
$argList.Add($DomainSource)
$argList.Add($ConsoleSecuritySource)
$argList.Add($ThemeSource)
$argList.Add($UiStylesSource)

Write-Host "Compiling native client..."
& $Csc $argList.ToArray()
if ($LASTEXITCODE -ne 0) { throw "Native client compilation failed." }

Copy-Item -Force (Join-Path $ProjectRoot "scripts\windows-upgrade.ps1") (Join-Path $PublishDir "windows-upgrade.ps1")
Copy-Item -Force (Join-Path $ProjectRoot "scripts\configure-startup.ps1") (Join-Path $PublishDir "configure-startup.ps1")
Copy-Item -Force $BackendExe (Join-Path $PublishDir "88frp-web.exe")
Copy-Item -Force $CaddyExe (Join-Path $PublishDir "caddy.exe")
Copy-Item -Force (Join-Path $ProjectRoot "assets\88frp-logo.png") (Join-Path $PublishDir "88frp-logo.png")
Copy-Item -Force $IconPath (Join-Path $PublishDir "88frp-logo.ico")

$Readme = @(
  "88FRP Windows 3.8.2",
  "",
  "使用方法：",
  "1. 双击 88FRP.exe 打开原生桌面客户端。",
  "2. 首次启动可设置开机自动运行，之后可在全局设置中调整。",
  "3. 关闭窗口后保持托盘后台运行；右键托盘可打开、重启后台或退出。",
  "4. 修改隧道选择与手动分组后，点击保存更改。",
  "5. 3.8.2 修复 frpc 进程仍在但节点登录超时后不自动恢复的问题；",
  "6. 3.8.0 起每个网页服务都提供自动双栈、IPv6 专用和 IPv4 专用三条地址；",
  "   统一入口每 5 秒在后台检查 88FRP 节点地址，平台更换节点后无需手动同步；",
  "   远程桌面和 SSH 同样提供自动、IPv6 专用、IPv4 专用线路；",
  "   IPv6 直连设备，IPv4 通过 88FRP 兜底，公开门户和管理后台分开。",
  "",
  "安装与升级：",
  "推荐安装包，按向导选择安装目录、快捷方式和自启动选项。",
  "升级请直接覆盖安装，不要先卸载；安装前会备份，保留账号、实例与历史配置。",
  "便携版解压后运行 88FRP.exe，不要单独运行隐藏后台核心 88frp-web.exe。",
  "",
  "数据与文件：",
  "默认数据目录为 %LOCALAPPDATA%\88frp-node；已安装时以 machine-config.json 记录的原目录为准。",
  "迁移到其他电脑前请先备份数据，Windows 加密凭据需要重新授权。",
  "统一入口审计与日志位于数据目录的 gateway 子目录；frpc.toml 含鉴权信息，禁止外传。"
) -join [Environment]::NewLine
Set-Content -Path (Join-Path $PublishDir "README.txt") -Value $Readme -Encoding UTF8

if (Test-Path $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
Compress-Archive -Path (Join-Path $PublishDir "*") -DestinationPath $ZipPath

Write-Host "Native Windows client built:"
Write-Host "  $OutputExe"
Write-Host "Package:"
Write-Host "  $ZipPath"
