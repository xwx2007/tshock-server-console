# 泰拉瑞亚服务器控制台 · Linux 版

Windows 和 Linux 用的是同一份代码，差异只在进程控制层：面板会按平台自己切换启动方式，
不用维护两份源码。

- TShock 服务端识别 `TShock.Server`（官方 Linux 包，framework-dependent apphost），只有 `TShock.Server.dll` 时自动套 `dotnet`
- 原版服默认找 `TerrariaServer.bin.x86_64`
- 进程用 `pgrep` / `kill` 代替 `tasklist` / `taskkill`
- 启动 TShock 时补 UTF-8 locale（`LANG=C` 会让 .NET 控制台吐英文或乱码），菜单自动应答中英文都认
- 自动识别 .NET 运行时（`/usr/share/dotnet`、`~/.dotnet`、`dotnet --list-runtimes`）
- Linux 没有能弹的命令行窗口，用面板的「启动服务器」按钮，输出实时打到控制台
- 原版服在 Linux 上走「FIFO 管 stdin + 日志文件 + 独立会话」，面板重启/升级不会带走服务端；状态写到 `data/vanilla-state.json`，面板回来后按 PID 自动认领继续显示运行中。
- 选文件夹走 `zenity` / `kdialog`，都没有就返回「手粘路径」
- 自动放行端口三档在设置页选；非 root 跑面板时装受限助手 `scripts/tshock-panel-fw` + sudoers（步骤见 README「自动放行端口（Linux 助手安装）」），云安全组还要自己开

## 一键部署（推荐，Ubuntu 22.04 / 24.04）

把整包传上服务器（例如 `/root/ServerConsole-Linux-<版本>`），然后：

```bash
sudo bash scripts/deploy-linux.sh                    # 只装面板 + TShock
sudo bash scripts/deploy-linux.sh panel.example.com  # 顺便用 Caddy 自动申请 HTTPS 证书并反代
```

脚本会依次完成：

1. 安装 Node.js 22（默认先官方 nodejs.org，失败切 npmmirror 国内镜像；`NODE_MIRROR=npmmirror` 可优先国内源。下载后用官方 SHASUMS256 强制校验）
2. 安装 .NET 9 运行时到 `/usr/share/dotnet`（TShock 需要）
3. 下载并解包 TShock Linux 服务端到 `/opt/tshock`（默认官方 6.2.1 / Terraria 1.4.5.8 协议；有更新的服务端用 `TSHOCK_URL`/`TSHOCK_SHA256` 环境变量指定，客户端协议版本要和服务端一致）
4. 复制面板到 `/opt/tshock-panel`，生成 24 字符随机面板密码（`/opt/tshock-panel/panel-password.txt`，权限 600），建专用系统用户 `tshock-panel` 并注册 systemd 服务（面板非 root 运行）
5. 顺手把 TShock 的 REST API（7878）打开
6. 传了域名的话装 Caddy，写 `/etc/caddy/Caddyfile` 并自动签 Let's Encrypt 证书

**重跑脚本安全**：只更新程序文件，`config.json`、`data/`（远程机器私钥、备份、会话、审计）和密码文件全部保留。

部署完，打开面板：先到「设置」用 TShock 管理员账号密码换一个 REST 令牌（`/api/token`），
或者在游戏里按控制台提示输入 `/setup <认证码>` 成为服主后再换令牌。
第一次启动服务器点「启动服务器 → 新建世界」，面板会自动替你回答菜单。

## 不想用一键脚本

```bash
tar -xzf ServerConsole-Linux-<版本>.tar.gz
cd ServerConsole-Linux-<版本>
./start.sh
```

`scripts/start-linux.sh` 会自动找 `node`（PATH 里没有就去 `/opt/nodejs/*`、`~/.nvm` 里翻），
第一次运行从 `config.example.json` 生成 `config.json`。

## 云服务器注意

- 安全组放行：`22`（SSH）、`80` / `443`（HTTPS）、`7777`（TShock 游戏端口）、`7778`（原版服端口，要开的话）；**8791 不要放行**，面板只监听 127.0.0.1 靠 Caddy 反代
- 面板默认只监听 `127.0.0.1:8791`，靠 Caddy 反代出 HTTPS，不要把 8791 直接暴露公网
- 域名要解析到服务器公网 IP；在中国内地节点用 80/443 需要域名备案
- 面板以专用用户 `tshock-panel` 运行（非 root）；重跑部署脚本保留 `config.json` 与 `data/`，不会动 TShock 目录和世界存档

## 没有 systemd 的环境（WSL / 容器）

```bash
node /opt/tshock-panel/server.js --port 8791 > /tmp/panel.log 2>&1 &
```

## 原版 1.4.6.2 服务端（可选）

`config.json` 的 `vanilla.dir` 默认 `/opt/terraria-vanilla`，`exe` 为 `TerrariaServer.bin.x86_64`。
把原版 Linux 服务端解压到该目录，并在配置里把 `vanilla.enabled` 改成 `true` 即可在面板里双服切换。
原版服要求的是 1.4.6.2 客户端；TShock 6.2.1 是 1.4.5.8 协议。

## 文件对照

- `lib/proc.js` — TShock 进程启停（Linux 分支：`pgrep`/`kill`、`findDotnetRoot` 查系统 dotnet、UTF-8 locale、中英文菜单应答）
- `lib/vanilla.js` — 原版服进程启停（Linux 分支：`TerrariaServer.bin.x86_64`、`kill` 代替 `taskkill`）
- `lib/detect.js` — 扫描服务端目录时同时认 `TShock.Server` 和 `TShock.Server.dll`
- `lib/dialog.js` — 选路径在 Linux 下走 `zenity` / `kdialog`
- `lib/diag.js` — 体检里的服务端文件名按平台选
- `server.js` — 默认服务端文件名、防火墙接口按平台分支
- `config/config.linux.example.json` — Linux 默认配置模板
- `scripts/deploy-linux.sh` — 一键部署脚本
- `scripts/start-linux.sh` — 直接跑面板（包根 `./start.sh` 是它的薄壳）
- `config/Caddyfile.example` — 反代配置示例
