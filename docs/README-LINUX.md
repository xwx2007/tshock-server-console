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
- 防火墙按钮在 Linux 上只给提示（`sudo ufw allow 8791/tcp`），云服务器还要开安全组

## 一键部署（推荐，Ubuntu 22.04 / 24.04）

把整包传上服务器（例如 `/root/ServerConsole-Linux-1.1.0`），然后：

```bash
sudo bash scripts/deploy-linux.sh                    # 只装面板 + TShock
sudo bash scripts/deploy-linux.sh panel.example.com  # 顺便用 Caddy 自动申请 HTTPS 证书并反代
```

脚本会依次完成：

1. 安装 Node.js 22（npmmirror 国内镜像）
2. 安装 .NET 9 运行时到 `/usr/share/dotnet`（TShock 6.2.1 需要）
3. 下载并解包 TShock 6.2.1 Linux 服务端到 `/opt/tshock`
4. 复制面板到 `/opt/tshock-panel`，生成随机面板密码（`/opt/tshock-panel/panel-password.txt`）并注册 systemd 服务 `tshock-panel`
5. 顺手把 TShock 的 REST API（7878）打开
6. 传了域名的话装 Caddy，写 `/etc/caddy/Caddyfile` 并自动签 Let's Encrypt 证书

部署完，打开面板：先到「设置」用 TShock 管理员账号密码换一个 REST 令牌（`/api/token`），
或者在游戏里按控制台提示输入 `/setup <认证码>` 成为服主后再换令牌。
第一次启动服务器点「启动服务器 → 新建世界」，面板会自动替你回答菜单。

## 不想用一键脚本

```bash
tar -xzf ServerConsole-Linux-1.1.0.tar.gz
cd ServerConsole-Linux-1.1.0
./start.sh
```

`scripts/start-linux.sh` 会自动找 `node`（PATH 里没有就去 `/opt/nodejs/*`、`~/.nvm` 里翻），
第一次运行从 `config.example.json` 生成 `config.json`。

## 云服务器注意

- 安全组放行：`22`（SSH）、`80` / `443`（HTTPS）、`7777`（TShock 游戏端口）、`7778`（原版服端口，要开的话）
- 面板默认只监听 `127.0.0.1:8791`，靠 Caddy 反代出 HTTPS，不要把 8791 直接暴露公网
- 域名要解析到服务器公网 IP；在中国内地节点用 80/443 需要域名备案
- 服务器上归档/备份都在 `/opt/tshock` 内，重装面板不会动 TShock 目录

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
