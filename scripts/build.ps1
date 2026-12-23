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

  打包是逐文件/逐类白名单（对齐 scripts/build-linux.sh）：先把白名单文件
  复制到临时暂存区、自检通过后才压缩。只有列出的文件进包；docs 内部文档、
  config/ 目录、data/、真配置/密码/密钥/存档、个人运维脚本一律不进包。
  新加文件要进包，先加进下面第 3 节的白名单。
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
# 压缩时要切到白名单暂存区，输出目录先转绝对路径，免得相对路径解析到暂存区里
$OutDir = (Resolve-Path $OutDir).Path

function Step($msg) { Write-Host "  [*] $msg" -ForegroundColor Cyan }
function Ok($msg) { Write-Host "  [+] $msg" -ForegroundColor Green }
function Warn($msg) { Write-Host "  [!] $msg" -ForegroundColor Yellow }
function Fail($msg) {
  Write-Host "  [x] $msg" -ForegroundColor Red
  # 失败也清掉白名单暂存区，不在临时目录留一份面板副本
  if ($stage -and (Test-Path $stage)) { Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue }
  exit 1
}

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
# 进包清单在第 3 节逐文件白名单里，这里只校验组件齐不齐。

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
Step "面板版本 $($pkgJson.version)"

# ---------- 3. 白名单暂存 ----------
# 逐文件/逐类白名单，对齐 scripts/build-linux.sh。只有下面列出的文件进包：
#   不打 docs 内部文档（design-review-checklist / password-storage-plan /
#        release-checklist / visual-brief / archive），只打公开文档与截图；
#   不打 config/ 目录（Linux 示例配置 Windows 包用不上），只打根目录
#        config.example.json（自检要求空密码/空密钥，见下）；
#   不打 data/（玩家数据/日志/备份）、真 config.json、密码、密钥、存档；
#   个人运维脚本（dup-guard.js / geo-welcome.js / world-name.js）不在名单里。
# 新加文件要进包，先加进白名单；漏加只会少文件，不会多带个人文件。
$stage = Join-Path ([System.IO.Path]::GetTempPath()) ('ServerConsole-stage-' + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage -Force | Out-Null

function Copy-Whitelisted($rel, [switch]$Optional) {
  $src = Join-Path $root $rel
  if (-not (Test-Path $src -PathType Leaf)) {
    if ($Optional) { return }
    Fail "打包失败：白名单文件不存在：$rel"
  }
  $dest = Join-Path $stage $rel
  $destDir = Split-Path -Parent $dest
  if (-not (Test-Path $destDir)) { New-Item -ItemType Directory -Path $destDir -Force | Out-Null }
  Copy-Item $src $dest -Force
}
function Copy-WhitelistedGlob($pattern) {
  $files = @(Get-ChildItem (Join-Path $root $pattern) -File -ErrorAction SilentlyContinue)
  foreach ($f in $files) {
    Copy-Whitelisted ($f.FullName.Substring($root.Length).TrimStart('\'))
  }
}

# 根目录：逐文件（含桌面壳 exe 与 WebView2 三个 dll）
foreach ($f in @('server.js', 'package.json', 'README.md', 'CHANGELOG.md', 'LICENSE',
    'config.example.json', 'start.bat', 'ServerConsole.exe',
    'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll')) {
  Copy-Whitelisted $f
}
# lib：只收 .js 源码（密钥/数据文件混不进来）
Copy-WhitelistedGlob 'lib\*.js'
# public：只收前端静态文件，data 只收 .js
Copy-WhitelistedGlob 'public\*.html'
Copy-WhitelistedGlob 'public\*.css'
Copy-WhitelistedGlob 'public\*.js'
Copy-Whitelisted 'public\robots.txt' -Optional
Copy-Whitelisted 'public\.well-known\security.txt' -Optional
Copy-WhitelistedGlob 'public\data\*.js'
# scripts：逐文件白名单（与 build-linux.sh 同一份，另加 Windows 的 build.ps1 / start-demo.bat）
foreach ($f in @('scripts\build.ps1', 'scripts\build-linux.sh', 'scripts\deploy-linux.sh',
    'scripts\start-linux.sh', 'scripts\start-demo.bat', 'scripts\smoke-test.js',
    'scripts\check-syntax.js', 'scripts\check-i18n.js', 'scripts\ssh-askpass.js',
    'scripts\tshock-panel-fw')) {
  Copy-Whitelisted $f
}
# launcher：只收桌面壳源码两件（没有源码、只有现成 exe 时跳过）
Copy-Whitelisted 'launcher\Program.cs' -Optional
Copy-Whitelisted 'launcher\app.manifest' -Optional
# docs：只收公开文档 + 截图，内部文档与 archive 不进包
foreach ($f in @('docs\BUILD.md', 'docs\CHANGELOG.md', 'docs\README-LINUX.md')) {
  Copy-Whitelisted $f -Optional
}
Copy-WhitelistedGlob 'docs\screenshots\*.png'
# bin\winpty：逐文件（两个 exe 必备，dll 是它的依赖，有才带）
Copy-Whitelisted 'bin\winpty\winpty.exe'
Copy-Whitelisted 'bin\winpty\winpty-agent.exe'
foreach ($f in @('bin\winpty\winpty.dll', 'bin\winpty\msys-2.0.dll',
    'bin\winpty\msys-iconv-2.dll', 'bin\winpty\msys-intl-8.dll')) {
  Copy-Whitelisted $f -Optional
}
# runtime：node.exe 逐文件；dotnet 是第三方运行时整树，按扩展名白名单收
# （.exe/.dll/.json/.txt 与 .version），混进去的配置/密钥/数据文件不进包
Copy-Whitelisted 'runtime\node.exe'
$dotnetSrc = Join-Path $root 'runtime\dotnet'
if (Test-Path $dotnetSrc) {
  Get-ChildItem $dotnetSrc -Recurse -File | Where-Object {
    $_.Name -eq '.version' -or $_.Extension -in @('.exe', '.dll', '.json', '.txt')
  } | ForEach-Object {
    Copy-Whitelisted ($_.FullName.Substring($root.Length).TrimStart('\'))
  }
}

# 兜底自检：暂存区若出现个人/敏感文件直接失败，不许带病出包（对齐 build-linux.sh）
$bad = @()
foreach ($f in (Get-ChildItem $stage -Recurse -File)) {
  $rel = $f.FullName.Substring($stage.Length).TrimStart('\')
  $name = $f.Name
  if ($name -in @('config.json', 'config.local.json', 'config.json.last-good', 'panel-password.txt',
        'world-name.js', 'dup-guard.js', 'geo-welcome.js',
        'design-review-checklist.md', 'password-storage-plan.md',
        'release-checklist.md', 'visual-brief.md') -or
      $name -like 'config.json.bak*' -or $name -like '*.pem' -or $name -like '*.key' -or
      $name -like '.env*' -or $name -like '*.credentials.*' -or $name -like '*.bak*' -or
      $name -like '*.log' -or $name -like '*.wld' -or $name -like '*.plr' -or
      $name -like '*.sqlite*') { $bad += $rel; continue }
  if ($rel -like 'data\*' -or $rel -like 'config\*' -or $rel -like 'docs\archive\*' -or
      $rel -like 'ServerPlugins\*' -or $rel -like '*\ServerPlugins\*' -or
      $rel -like '.claude\*' -or $rel -like '.vscode\*') { $bad += $rel; continue }
  # dll/exe 只许出现在桌面壳、winpty、运行时三处，插件 dll 混不进来
  if ($f.Extension -eq '.dll' -and
      $rel -notin @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll') -and
      $rel -notlike 'bin\winpty\*' -and $rel -notlike 'runtime\dotnet\*') { $bad += $rel; continue }
  if ($f.Extension -eq '.exe' -and $rel -ne 'ServerConsole.exe' -and
      $rel -ne 'runtime\node.exe' -and $rel -notlike 'bin\winpty\*' -and
      $rel -notlike 'runtime\dotnet\*') { $bad += $rel }
}
if ($bad.Count -gt 0) {
  Fail ("打包自检失败：包内有不该进包的文件：`n" + ($bad -join "`n"))
}
# 示例配置必须是未设置密码 + 空密钥，防真配置冒充示例随包分发
$example = Get-Content (Join-Path $stage 'config.example.json') -Raw | ConvertFrom-Json
if ($example.panelPasswordSet -ne $false -or $example.panelPasswordHash -or
    $example.ai.apiKey -or $example.tshock.token -or $example.sentryDsn) {
  Fail '打包自检失败：config.example.json 必须是 panelPasswordSet=false 且密码哈希/API Key/REST token/Sentry DSN 全为空'
}
$stagedCount = (Get-ChildItem $stage -Recurse -File).Count
Ok "白名单暂存完成：$stagedCount 个文件，自检通过"

# ---------- 4. 打 7z（只压暂存区，包内路径与旧版一致） ----------
$archive = Join-Path $OutDir 'ServerConsole.7z'
if (Test-Path $archive) { Remove-Item $archive -Force }
Step "压缩中（级别 $Level）..."
Push-Location $stage
try {
  $out = & $sevenZip a -t7z $archive '.\*' "-mx=$Level" '-mmt=on' '-bso0' '-bsp0' 2>&1
} finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { Fail ("7z 压缩失败：`n" + ($out -join "`n")) }
$archiveMb = [math]::Round((Get-Item $archive).Length / 1MB, 1)
Ok "压缩完成：$archiveMb MB"

# ---------- 5. 生成 SFX 配置并拼成 exe ----------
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

# ---------- 6. 绿色版 zip（同样只压白名单暂存区） ----------
if (-not $NoPortable) {
  $portable = Join-Path $OutDir 'ServerConsole-Portable.zip'
  if (Test-Path $portable) { Remove-Item $portable -Force }
  Step '生成绿色版 zip…'
  Push-Location $stage
  try {
    & $sevenZip a -tzip $portable '.\*' "-mx=$([Math]::Min($Level,5))" '-bso0' '-bsp0' | Out-Null
  } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { Fail '绿色版 zip 生成失败' }
  $zipMb = [math]::Round((Get-Item $portable).Length / 1MB, 1)
  Ok "绿色版：$portable（$zipMb MB）"
}

# ---------- 7. 清掉中间文件与暂存区 ----------
Remove-Item $archive -Force -ErrorAction SilentlyContinue
Remove-Item $cfgTxt -Force -ErrorAction SilentlyContinue
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue

Write-Host "`n完成。产物在 $OutDir`n" -ForegroundColor Green
Write-Host "  白名单打包：config.json、data/、config/、docs 内部文档和密钥都没打进去，装的人首次运行会自己生成配置。`n" -ForegroundColor DarkGray
