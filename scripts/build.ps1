<#
  服务器控制台 —— 一键打包脚本
  ------------------------------------------------------------------
  只出一种包（dsh 引擎已经拿掉，不再分轻量版/完整版）：
    面板 + 内置 Node + winpty 终端 + .NET 运行时 + 桌面壳 + 面板插件层

  产出（dist 目录）：
    ServerConsole-Setup.exe      双击安装（解压到 %LOCALAPPDATA%\ServerConsole 并启动）
    ServerConsole-Portable.zip   绿色版，解压即用

  用法：
    powershell -ExecutionPolicy Bypass -File scripts/build.ps1
    powershell -ExecutionPolicy Bypass -File scripts/build.ps1 -Level 7 -NoPortable
#>
[CmdletBinding()]
param(
  # 压缩级别 1-9，越大越小越慢
  [ValidateRange(1, 9)]
  [int]$Level = 5,
  [string]$OutDir = '',
  [switch]$NoPortable
)

$ErrorActionPreference = 'Stop'
# 脚本住在 scripts\ 里，工程根是它的上一级
$root = Split-Path -Parent $PSScriptRoot
# 7z 按相对路径取文件，必须站在根目录
Set-Location $root
if (-not $OutDir) { $OutDir = Join-Path $root 'dist' }
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }

function Step($msg) { Write-Host "  [*] $msg" -ForegroundColor Cyan }
function Ok($msg) { Write-Host "  [+] $msg" -ForegroundColor Green }
function Warn($msg) { Write-Host "  [!] $msg" -ForegroundColor Yellow }
function Fail($msg) { Write-Host "  [x] $msg" -ForegroundColor Red; exit 1 }

Write-Host "`n=== 服务器控制台 打包 ===`n" -ForegroundColor White

# ---------- 1. 找 7-Zip ----------
function Find-7z {
  $cands = @(
    'C:\Program Files\7-Zip\7z.exe',
    'C:\Program Files (x86)\7-Zip\7z.exe',
    (Join-Path $env:LOCALAPPDATA 'Programs\7-Zip\7z.exe')
  )
  foreach ($c in $cands) { if (Test-Path $c) { return $c } }
  $cmd = Get-Command 7z -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return ''
}
$sevenZip = Find-7z
if (-not $sevenZip) { Fail '没找到 7z.exe。先装 7-Zip：https://www.7-zip.org/' }
Ok "7-Zip: $sevenZip"

$sfx = Join-Path (Split-Path $sevenZip) '7z.sfx'
if (-not (Test-Path $sfx)) { Fail "找不到 $sfx（7-Zip 完整版才有）" }

# ---------- 2. 校验随包组件 ----------
# 故意不含：config.json（含密钥）、data/（玩家数据与日志）、.claude/、dist/
$items = @('server.js', 'lib', 'public', 'runtime', 'bin', 'start.bat', 'README.md', 'docs', 'scripts', 'config', 'config.example.json', 'package.json', 'LICENSE',
  'ServerConsole.exe', 'launcher', 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll')

# 终端：没有 winpty，干净电脑上服务端不读 stdin，建世界和发命令全废
$wp = Join-Path $root 'bin\winpty\winpty.exe'
$wpa = Join-Path $root 'bin\winpty\winpty-agent.exe'
if (-not (Test-Path $wp) -or -not (Test-Path $wpa)) {
  Fail 'bin\winpty 里缺文件。至少要 winpty.exe 和 winpty-agent.exe 两个，少了就不能替用户应答服务器菜单。'
}
Ok '内置终端 winpty 齐全'

# 桌面壳：放在根目录，就是「双击就进软件」的那个 exe
$launcherExe = Join-Path $root 'ServerConsole.exe'
$launcherSrc = Join-Path $root 'launcher\Program.cs'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$webviewDlls = @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll')
$launcherManifest = Join-Path $root 'launcher\app.manifest'
$needBuild = $true
if ((Test-Path $launcherExe) -and (Test-Path $launcherSrc)) {
  $needBuild = (Get-Item $launcherSrc).LastWriteTime -gt (Get-Item $launcherExe).LastWriteTime
  if (Test-Path $launcherManifest) {
    $needBuild = $needBuild -or ((Get-Item $launcherManifest).LastWriteTime -gt (Get-Item $launcherExe).LastWriteTime)
  }
}
if ($needBuild -and (Test-Path $csc) -and (Test-Path $launcherSrc)) {
  Step '编译桌面壳…'
  $ico = Join-Path $root 'app.ico'
  $icoArg = if (Test-Path $ico) { "/win32icon:$ico" } else { '' }
  # 清单必须打进去：里面声明了 PerMonitorV2，不然 150% 缩放的机器上窗口是糊的
  $manArg = if (Test-Path $launcherManifest) { "/win32manifest:$launcherManifest" } else { '' }
  & $csc /nologo /target:winexe /platform:x64 /codepage:65001 /optimize+ $icoArg $manArg `
    "/out:$launcherExe" `
    "/r:$(Join-Path $root 'Microsoft.Web.WebView2.Core.dll')" `
    "/r:$(Join-Path $root 'Microsoft.Web.WebView2.WinForms.dll')" `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Core.dll `
    $launcherSrc | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail 'csc 编译桌面壳失败（看上面的报错）' }
}
if (-not (Test-Path $launcherExe)) {
  Fail '根目录没有 ServerConsole.exe，桌面壳没编译出来（有 csc.exe 和 launcher\Program.cs 的话脚本会自动编译）'
}
foreach ($d in $webviewDlls) {
  if (-not (Test-Path (Join-Path $root $d))) { Fail "根目录缺 $d，桌面窗口起不来" }
}
Ok '桌面壳齐全（根目录 ServerConsole.exe）'

# Node
$nodeExe = Join-Path $root 'runtime\node.exe'
if (-not (Test-Path $nodeExe)) { Fail 'runtime\node.exe 不在，面板起不来' }
Ok '内置 Node 齐全'

# .NET：TShock 是 framework-dependent，没有运行时在干净电脑上起不来
$dotnetExe = Join-Path $root 'runtime\dotnet\dotnet.exe'
if (-not (Test-Path $dotnetExe)) {
  Warn 'runtime\dotnet 里没有 .NET 运行时 —— TShock 会去用系统装的 .NET，干净电脑上会起不来'
} else {
  Ok '内置 .NET 运行时齐全'
}

$pkgJson = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
Step "面板版本 $($pkgJson.version)，打包内容 $($items.Count) 项"

# ---------- 3. 打 7z ----------
$archive = Join-Path $OutDir 'ServerConsole.7z'
if (Test-Path $archive) { Remove-Item $archive -Force }
Step "压缩中（级别 $Level）..."

# 个人文件一律排除：真配置/数据/密钥/备份/日志/个人运维脚本/归档文档
# 注意：根目录 WebView2 的 dll 是桌面壳组件要进包，所以只排除 ServerPlugins 里的插件 dll，
# 不能用 -x!*.dll 一刀切。个人运维脚本逐个排除，新增个人脚本记得加进来（或改白名单暂存）。
$excludes = @('-x!config.json', '-x!config.local.json', '-x!config.json.bak*', '-x!panel-password.txt',
  '-x!data\*', '-x!docs\archive\*', '-x!ServerPlugins\*', '-x!*\ServerPlugins\*',
  '-x!scripts\dup-guard.js', '-x!scripts\geo-welcome.js', '-x!scripts\world-name.js',
  '-x!*.pem', '-x!*.key', '-x!.env*', '-x!*.bak*', '-x!*.log', '-x!*.credentials.*',
  '-x!*.wld', '-x!*.plr', '-x!*.sqlite*', '-x!.claude\*', '-x!.vscode\*')
$out = & $sevenZip a -t7z $archive @items @excludes "-mx=$Level" '-mmt=on' '-bso0' '-bsp0' 2>&1
if ($LASTEXITCODE -ne 0) { Fail ("7z 压缩失败：`n" + ($out -join "`n")) }
$archiveMb = [math]::Round((Get-Item $archive).Length / 1MB, 1)
Ok "压缩完成：$archiveMb MB"

# ---------- 4. 生成 SFX 配置并拼成 exe ----------
$cfgTxt = Join-Path $OutDir 'sfx.txt'
$cfgBody = @"
;!@Install@!UTF-8!
Title="服务器控制台"
BeginPrompt="安装并启动服务器控制台？`n`n会解压到 %LOCALAPPDATA%\ServerConsole，占用空间约 $archiveMb MB。"
Progress="解压中，请稍候…"
RunProgram="ServerConsole.exe"
Directory="%LOCALAPPDATA%\ServerConsole"
GUIMode="2"
;!@InstallEnd@!
"@
# 必须 UTF-8 无 BOM，否则 7z SFX 读不出配置
[System.IO.File]::WriteAllText($cfgTxt, $cfgBody, (New-Object System.Text.UTF8Encoding($false)))

$setupExe = Join-Path $OutDir 'ServerConsole-Setup.exe'
if (Test-Path $setupExe) { Remove-Item $setupExe -Force }

# copy /b 二进制拼接：SFX 头 + 配置 + 压缩包
$concat = "copy /b `"$sfx`" + `"$cfgTxt`" + `"$archive`" `"$setupExe`""
cmd /c "chcp 65001 >nul & $concat" | Out-Null
if (-not (Test-Path $setupExe)) { Fail 'exe 拼接失败' }
$exeMb = [math]::Round((Get-Item $setupExe).Length / 1MB, 1)
Ok "安装包：$setupExe（$exeMb MB）"

# ---------- 5. 绿色版 zip ----------
if (-not $NoPortable) {
  $portable = Join-Path $OutDir 'ServerConsole-Portable.zip'
  if (Test-Path $portable) { Remove-Item $portable -Force }
  Step '生成绿色版 zip…'
  & $sevenZip a -tzip $portable @items @excludes "-mx=$([Math]::Min($Level,5))" '-bso0' '-bsp0' | Out-Null
  $zipMb = [math]::Round((Get-Item $portable).Length / 1MB, 1)
  Ok "绿色版：$portable（$zipMb MB）"
}

# ---------- 6. 清掉中间文件 ----------
Remove-Item $archive -Force -ErrorAction SilentlyContinue
Remove-Item $cfgTxt -Force -ErrorAction SilentlyContinue

Write-Host "`n完成。产物在 $OutDir`n" -ForegroundColor Green
Write-Host "  分发前记得：config.json 和 data/ 都没打进去，装的人首次运行会自己生成配置。`n" -ForegroundColor DarkGray
