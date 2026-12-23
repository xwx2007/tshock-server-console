<div align="center">

# 服务器控制台

### 泰拉瑞亚 TShock / 原版服务器 · 网页管理面板

**开服、管世界、管玩家、装插件、备份存档、排查联机问题——打开浏览器，一个页面全搞定。**

[![version](https://img.shields.io/badge/version-1.2.11-f59e0b?style=flat-square)](https://github.com/xwx2007/tshock-server-console/releases)
[![license](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)](LICENSE)
[![node](https://img.shields.io/badge/Node.js-%E2%89%A518-3c873a?style=flat-square)](https://nodejs.org/)
[![platform](https://img.shields.io/badge/Windows%20%7C%20Linux-10b981?style=flat-square)](#下载)

**🌐 支持 10 种界面语言：简体中文、繁體中文、English、Русский、Español、Français、Deutsch、Português、한국어、Tiếng Việt，物品名随界面语言切换。**

[下载安装包](#下载) · [界面预览](#界面预览) · [核心功能](#核心功能) · [快速开始](#快速开始) · [联机排错](#联机朋友进不来先看这里)

</div>

![总控制台预览](docs/screenshots/console.png)

<p align="center"><sub>总控制台：运行状态、联机地址、常用操作和在线趋势一眼看清（演示模式截图；没密码也可点登录页「参观模式」先看界面，实际使用时显示你的服务器数据）</sub></p>

---

## 这是什么？

**服务器控制台（tshock-server-console）** 是给泰拉瑞亚服务器用的网页管理面板。

不用再守着黑窗口敲命令：开服、建世界、管玩家、调权限、装 TShock 插件、备份存档、查端口和防火墙，都在一个浏览器页面里完成。TShock 服和原版服可以同时管，Windows 双击即用，Linux 云服务器也能一行部署。

- 🧩 **纯 Node.js，零第三方依赖**：Node 18+ 即可运行；Windows 安装包已内置 Node 和 .NET 9 运行时，不用另外装环境
- 🖥️ **三层模型，一个面板管全部**：云服务器 → 它上面装的 TShock 版本 → 世界服。一个 TShock 能同时跑多个世界；你有很多台云服务器，也只用这一个面板控制全部
- ⚡ **开服流程全自动**：面板代答服务器启动菜单，人数上限/端口/密码直接自动填；开服自动放行本机端口，停服自动 `/exit` 存档并收回端口
- 👑 **服主账号自动就位**：每个实例、每张新世界自动带同一个服主账号，不用再手动 `user add`；面板只存 BCrypt 哈希，全新目录也能直接开服
- 🧭 **世界目录互相隔离**：每个实例独立 `worldsDir`，不会把两张地图写串；其他实例的世界可一键移入或复制到当前服
- 🎒 **背包带图标、角色看得见**：物品图标由面板代理取图并缓存，物品名跟随界面语言；角色面板直读 `tshock.sqlite`，血量魔法背包一览，共用同一套服务端目录的多实例装备跨世界通用
- 🛒 **TShock 插件广场**：中文插件库 / 官方精选 / GitHub 社区三源聚合，搜索、看详情、一键下载 `.dll`、启停已装插件
- 🛡️ **排错有依据**：联机体检条一次检查面板口 / 游戏口 / REST 口 / 防火墙 / 云安全组，90+ 条命令手册随查随用
- 🌐 **10 种界面语言 + 深/浅主题 + 手机可用**：中文、繁體中文、English、Русский、Español、Français、Deutsch、Português、한국어、Tiếng Việt
- 🔒 **本地优先 + 全量审计**：只代理 TShock 官方 REST 端点，不做任意内网代理；写操作记入 `data/audit.log`
- 🌍 **全部世界 + 远程机器**：「全部世界」按云服务器分组看所有世界（状态、在线人数、点卡片展开操作）；远程机器只需填 IP + 私钥/密码二选一，连接后自动扫描登记已有的 TShock 和世界。**面板可以单独部署在一台没有世界的机器上**，先配好 SSH 就能管其他机器，没配好就只能用当前机器
- 🌱 **创造世界**：选云服务器、选 TShock 版本，大小/难度/邪恶/种子一选就生成新世界，不停正在跑的世界，建好可直接开启（人数、密码在开启时明显设置）
- 🔐 **安全默认**：面板密码 scrypt 哈希存储（无明文）、登录按 IP 锁定、CSRF 三重校验、危险命令服务端二次确认、AI 危险操作必须人工批准、SSRF 私网拦截、zip 解压上限；192 个接口默认全部要登录，参观模式只看演示数据
- 🔥 **自动放行端口三档可选**：不自动放行 / 只放行勾选的端口 / 放行全部游戏端口，没选过默认不放行，云安全组仍需自己开
- 👀 **参观模式（不用密码先看界面）**：登录页一点「参观模式」就能进各页浏览，只看不改；没登录时服务端一律拒写请求，右上角随时登录
- 🧪 **内置演示模式**：还没搭服务器？先切演示模式把全部界面点一遍，不碰真实存档

---

## 界面预览

> 以下截图来自 **v1.2.10 演示模式**（数据是示例数据，用来展示界面布局和功能入口）。想先看界面，登录页点「参观模式」即可只读浏览各页，不用密码、看不到真实数据。

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/console.png" alt="总控制台">
<b>总控制台</b><br>
<sub>按云服务器分组：运行中、云服务器数、在线人数、创造世界、全部世界一眼看清；广播勾选只显世界名。</sub>
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/create.png" alt="创造世界">
<b>创造世界</b><br>
<sub>选云服务器上的 TShock 版本生成新世界：大小、难度、邪恶、种子，不停正在跑的世界。</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/allworlds.png" alt="全部世界">
<b>全部世界</b><br>
<sub>所有世界按云服务器真分组，清爽卡片，点开就能操作；远程机器上的世界也在同一页。</sub>
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/world.png" alt="世界管理">
<b>世界管理</b><br>
<sub>时间控制、血月/陨石/日食/入侵、自动保存、命令框、世界地图管理。</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/players.png" alt="在线玩家">
<b>在线玩家</b><br>
<sub>在线状态、血量、坐标，支持详情查看、禁言、击杀、踢出和封禁。</sub>
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/plugins.png" alt="插件">
<b>插件</b><br>
<sub>插件广场三源聚合，中文说明、依赖提示、一键安装与启停。</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/files.png" alt="存档与备份">
<b>存档与备份</b><br>
<sub>世界/角色文件下载、自动备份、手动打包 zip、一键还原并自动留档。</sub>
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/library.png" alt="TShock 版本">
<b>TShock 版本</b><br>
<sub>每台云服务器上装了哪些 TShock 版本，一键下载/部署，世界服挂在版本下面。</sub>
</td>
</tr>
</table>

<p align="center">
<img src="docs/screenshots/mobile.png" width="260" alt="手机端界面">
<br><sub>手机浏览器自适应：底部导航总览/创造/世界/玩家/更多，躺着也能看状态、停服、改设置</sub>
</p>

---

## 核心功能

### 🖥️ 云服务器 → TShock 版本 → 世界服

模型就三层：**云服务器**（你有很多台）→ 它上面装的 **TShock 版本**（一个 TShock 能同时跑多个世界）→ **世界服**。面板不一定部署在有世界的机器上；本机有世界会自动检测加入，没有就不出现。

- **远程机器少填**：IP + 私钥/密码二选一，用户名/端口/目录不填就默认；粘贴 `ssh root@IP -p 端口` 连接串自动识别。连接后自动扫描登记已有的 TShock、世界和服务，去重补齐
- **创造世界**：选云服务器和 TShock 版本生成，远程建世界真入口，同名不覆盖
- **全部世界**：按云服务器分组，开启服务器可选任意世界并设置人数/密码
- **目标提示**：每条命令上方都标着发给哪个世界，广播先核对世界名再发，避免打错服

### ⚡ 开服与停服自动化

- **启动菜单自动应答**：支持中文和 TShock 1.4.6.x 英文菜单（世界、大小、难度、邪恶、种子、人数上限、端口、UPnP、密码等），开服/新建世界不用手敲回车
- **人数与密码在面板设置**：新建实例向导和 TShock 控制台设置栏可直接填「玩家上限」「进服密码」，开服时自动传给启动菜单
- **全部服务器总览**：总控制台顶部一张卡列出全部实例——所在机器、世界名、运行状态、在线人数和玩家、账号；整卡和每台都可收起只留一行状态。能启停的给按钮（停前广播存档、有人在线再确认），不能启停的写清原因
- **开服自动放行端口**：开服成功后自动在面板本机系统防火墙放行游戏端口（Windows 防火墙 / Linux `ufw` / `firewalld`）。放行范围在「设置 → 自动放行端口」三档选：不自动放行 / 只放行勾选的端口 / 放行全部游戏端口；没选过默认不放行。Linux 非 root 跑面板时走受限助手，安装见下方「自动放行端口（Linux 助手安装）」
- **端口对账兜底（1.2.7）**：服务器是被 systemd / 计划任务拉起来的、面板没参与本次开服时，开服钩子不会触发，所以面板启动先对一次表、之后每 2 分钟核对：跑着的本机实例端口没放行就自动补上，规则带 `tshock-panel auto` 注释
- **关服自动收回端口**：正常停服、控制台输入 `exit` 或进程异常退出，都会自动删除对应的放行规则——只删带自己注释的那几条（IPv4 + IPv6），你手动加的规则不动
- **定时自动重启**：设置页可开关、改间隔（默认每 6 小时）、勾「只空服重启」；每台服务器逐台错峰重启，远程实例也真重启（保存 → 停 → SSH 拉起 → 确认恢复），拉起通道没配好的跳过并记录，绝不只停不拉
- **优雅停服**：优先通过 TShock REST 或控制台 stdin 发送 `/exit`，最多等约 20 秒让世界落盘存档，超时再兜底强杀
- **服务器名跟着世界名走**：启动前自动把 TShock `config.json` 的 `ServerName` 同步成所选世界名并打开 `UseServerName`，客户端服务器列表里显示世界名，不再是一串默认标题

> 提醒：自动端口管理改的是**面板本机防火墙**；阿里云、腾讯云等云服务器的**安全组**仍需在云控制台放行对应端口（例如 `7777-7780`）。

### 🌍 世界、玩家、权限、背包

- **世界**：时间控制（黎明/正午/黄昏/午夜/自定义）、血月、陨石、日食、哥布林入侵、自动保存开关、`.wld` 文件列表与下载
- **在线玩家**：在线列表（账号、用户组、血量、坐标），支持详情、踢出、禁言、击杀、封禁、全服广播
- **账号与权限**：账号新建/改组/改密码/删除；权限组继承、聊天颜色、权限串编辑；权限面板内置服务器实际输出的完整节点清单（含经济、家点、圈地、TPA 等插件节点和中文说明），不用死记 `tshock.xxx`
- **封禁**：按名称 / IP 新增与一键解封
- **角色**：直读 `tshock.sqlite` 的账号 + SSC 人物存档，列出血量/魔法上限、背包、PVE/PVP 死亡数；原版服没有 SSC 时会明确提示改切 TShock 服
- **背包**：查看在线玩家背包（物品图标、物品名、数量、前缀），物品图标由面板向 `terraria.wiki.gg` 服务器端取图并落盘缓存（绕开防盗链），物品名跟随当前界面语言显示；支持 `/give` 发放物品、`.plr` 文件下载与整份备份
- **进服准入**：TShock / 原版各一份独立名单，支持进服密码、白名单、黑名单、自动踢人

### 🛒 TShock 插件广场

聚合三个公开源，断网或限流时自动退回本地缓存：

| 来源 | 内容 | 安装方式 |
| --- | --- | --- |
| 中文插件库 | `UnrealMultiple/TShockPlugin`，中文说明 + 依赖提示（约 159 个） | 面板执行 `/apm i 插件名`，或解压 Plugins.zip |
| 官方精选 | `Pryaxis/Plugins`，老牌插件 + 兼容版本 + dll 直链（约 37 个） | 一键下载 `.dll` 到 `ServerPlugins` |
| 社区新插件 | GitHub `topic:tshock-plugin` 实时检索，按星标排序（160+ 仓库） | 查看仓库地址后自行下载或编译 |

- 支持搜索、详情弹窗、中文翻译缓存、手动上传本地 zip/dll 安装
- 「已装插件」列表直接读 `ServerPlugins`，停用 = 改名 `.dll.disabled`，重启后生效
- 插件只负责搬运，上线前请先看兼容版本并在测试服验证

### 💾 存档与备份

- **自动备份**：默认每 6 小时备份世界 + 角色，保留最近 12 份；只清理自己产生的 `*-auto` 备份
- **手动备份**：一键备份世界+角色 / 只备份世界 / 只备份角色，生成 zip 可下载
- **还原留档**：还原前自动把当前文件另存为 `.before-restore-时间戳`，改坏了也能翻回去
- **文件管理**：世界 `.wld` / 角色 `.plr` 列表、下载、删除（删除先移入 `data/recycle`，不会直接抹掉）

### 🧭 命令手册 & 联机排错

- **90+ 条命令**：按分类/关键词搜索，带用法、所需权限节点和危险标记，支持复制或直接执行
- **联机体检条**：列出面板口 / 游戏口 / REST 口是否在监听、系统防火墙是否放行、是否云服务器（阿里云/腾讯云/AWS）
- **环境自检**：自动检查服务器目录、配置、REST、令牌、世界、插件、玩家存档、备份、.NET、面板密码、局域网地址
- **诊断包导出**：一键导出排错信息，密钥/令牌/密码自动打码
- **新手引导**：首次进入自动 10 步讲解，可跳过，右上角随时重开
- **可选 AI 助手**：兼容 OpenAI 协议，可接 DeepSeek / OpenAI / 通义 / Kimi / 智谱 / 本地 Ollama 等

### 🌐 多语言、主题与移动端

- 右上角 🌐 支持 10 种界面语言，切换即时生效并记住选择，不再闪烁或残留中文
- 语言包按需加载：首屏只加载一个 `i18n.js`，其余 14 个翻译分包用到才注入，冷启动少解析约 1 MB JS
- 物品名称也有 8 种语言（简繁中、德、西、法、韩、葡、俄），背包、发放物品和文件列表不再一律显示英文
- 深色 / 浅色主题一键切换，手机浏览器自适应布局
- 侧栏可收起成图标条，常用卡片可折叠，状态记在本地

### 👀 参观模式（不用密码，先看看界面）

- 打开面板没输密码时，登录页多一个「参观模式（不用密码）」按钮：各大页面都能进去翻，世界、玩家、日志、命令手册照常看，但**改不了任何东西**
- 不是把按钮变灰糊弄人：没登录时服务端只放行参观所需的只读接口，所有写请求（`POST/PUT/DELETE`）一律返回 401，绕过前端直接发请求也改不动；真实实例、端口、路径、在线玩家、进服密码、环境诊断、审计日志、文件下载、目录浏览这类私密接口未登录一律不放行，参观看到的是演示数据
- 参观中顶部有橙色横幅「参观模式 · 还没登录」，右上角和横幅上都有「登录」按钮，输入面板密码登录后立刻恢复全部功能；登录页上随时可以点「继续参观」回去
- 前端也拦一道：写按钮和输入框点了只会弹提示「点右上角『登录』输入面板密码后就能操作」，不会发出请求

> 💡 域名打不开时（如校园网拦截未备案域名），可用服务器 IP 访问主页；面板不要用 IP:8791 裸奔公网，走域名 443 反代（见「远程访问」）。

### 🔐 安全

经过多轮源码审计后收口（无高危、无鉴权绕过）：

- **密码**：scrypt 哈希存储，config 无明文；旧明文自动迁移；改密验当前密码并吊销旧会话
- **登录锁定按 IP**：攻击者只能锁死自己的 IP，换账号字段绕不过；会话 192 位随机、服务端只存哈希
- **CSRF 三重校验**：Origin + Sec-Fetch + Host 白名单；Cookie SameSite=Strict
- **命令面**：危险命令服务端二次确认；命令绑定目标世界先核对世界名；AI 危险操作必须人工点批准，full 档也不例外
- **文件面**：路径穿越 + 符号链接逃逸双校验；上传严格校验文件名/扩展名；备份 label 清洗；zip-slip 与 zip 炸弹（解压上限）都堵
- **出站面**：AI 端点/更新源/插件下载统一私网拦截（防 SSRF 与 DNS rebinding）；REST 只走 48 个官方端点白名单
- **参观模式**：未登录只回演示数据，真实 handler 永不执行

---

## 下载

所有现成包都在 [**Releases**](https://github.com/xwx2007/tshock-server-console/releases/latest) 里，展开页面底部的 **Assets** 即可下载：

| 你的系统 | 下载哪个 | 怎么用 |
| --- | --- | --- |
| Windows（推荐） | [`ServerConsole-Setup.exe`](https://github.com/xwx2007/tshock-server-console/releases/latest/download/ServerConsole-Setup.exe)（约 50 MB） | 双击安装，装完自动打开面板。**不用装 Node、.NET、WebView2**，包里全带了 |
| Windows（免安装） | [`ServerConsole-Portable.zip`](https://github.com/xwx2007/tshock-server-console/releases/latest/download/ServerConsole-Portable.zip)（约 71 MB） | 解压到任意目录，双击 `start.bat`，不写注册表 |
| Linux / 云服务器 | Releases 页 Assets 里的 `ServerConsole-Linux-<版本>.tar.gz`（约 3.7 MB） | 解压后 `./start.sh`；云服务器直接 `sudo bash scripts/deploy-linux.sh` 一把装好 |

> **版本口径**：仓库源码与 Releases 现成包均为 1.2.11。想要装好即用下现成包，想改代码从源码跑。Linux 包文件名带版本号，所以上表不写死直链，去 Releases 页 Assets 里找对应版本。
>
> 包内**不含**泰拉瑞亚 / TShock 服务端本体，也**不含** `config.json` 和 `data/`（首次运行自动生成）。
>
> **从源码跑**（和现成包分开）：先装 Node.js 18+，`git clone` 后 Windows 双击仓库根目录 `start.bat`，Linux `./scripts/start-linux.sh`，或直接 `node server.js`。源码版不带 Node/.NET/winpty/桌面壳，TShock 服务端也要自己下载；现成包则全带、双击即用。

---

## 快速开始

### Windows

**现成包**三个入口任选：

| 入口 | 什么时候用 |
| --- | --- |
| 安装版快捷方式 / `ServerConsole-Setup.exe` | 最省事，桌面和开始菜单会有「服务器控制台」，装完自动弹面板 |
| 同目录 `ServerConsole.exe` | 窗体程序，面板嵌在窗口中，没有黑窗口 |
| `start.bat` | 想直接看日志，或桌面壳出问题时的兜底 |

启动后浏览器打开 **`http://127.0.0.1:8791`**，输入启动窗口打印的临时访问密码。

**源码版**：装 Node.js 18+ 后双击仓库根目录 `start.bat`（首次运行自动生成 `config.json`，第一次登录会要求设置面板密码）。没有桌面壳和 winpty，建世界/发命令的终端应答可能受限；要完整体验用现成包。

### Linux / 云服务器

```bash
tar -xzf ServerConsole-Linux-*.tar.gz
cd ServerConsole-Linux-*
./start.sh
```

`scripts/start-linux.sh` 会自动寻找 Node 18+；首次运行从 `config.example.json` 生成 `config.json`。
需要 TShock 服时还要系统有 .NET 9 运行时（`sudo apt install -y dotnet-runtime-9.0`）。

云服务器一键部署（Node + .NET + TShock + systemd + 可选 Caddy HTTPS）：

```bash
sudo bash scripts/deploy-linux.sh                    # 只装面板 + TShock
sudo bash scripts/deploy-linux.sh panel.example.com  # 顺便签 HTTPS 证书反代
```

更多 Linux 细节看 [`docs/README-LINUX.md`](docs/README-LINUX.md)。

### 打开网页之后先干什么

| 顺序 | 在哪 | 干什么 |
| --- | --- | --- |
| 1 | 登录框 | 输启动窗口打印的临时访问密码 |
| 2 | 新手引导 | 10 步熟悉界面，右上角「×」或 `Esc` 随时跳过，之后可点右上角「新手引导」重看 |
| 3 | 服务器库 | 把服务端目录登进来：扫描 / 手填路径 / 按版本号一键下载；入库前自动体检 |
| 4 | 总控制台 → 新建实例 | 3 步向导：选类型 → 选版本 → 填人数上限、进服密码、世界目录 |
| 5 | 总控制台 → 服务器进程 | 选世界点「启动选中世界」；没有世界就点「新建世界」，面板自动应答启动菜单并开服 |
| 6 | 顶部体检条 | 看面板口 / 游戏口 / 防火墙 / 云安全组，没放行的点「放行这个端口」 |
| 7 | 设置 → 接入真实服务器 | 开 REST（7878）→ 用服务器账号换令牌，右上角变绿即连接成功 |

> 想先熟悉界面：双击 `scripts\start-demo.bat`，或不连接服务器直接在面板里切「演示模式」。

### 让面板连上本机的真服务器

**第 0 步：先有一个世界（面板自己就能建）**

「总控制台 → 服务器进程 → 新建世界」选大小、难度、邪恶地形，填世界名和种子，点「开始生成」。面板会拉起带真实终端的服务器并逐条代答：选择世界、大小、难度、邪恶、名称、种子、人数上限、端口、UPnP、密码。生成完会自动开服，进度实时显示在「服务器输出」。

> 世界落在当前实例的 `Worlds` 目录（由 `-savedirectory` 指定），不会跑到「我的文档\My Games\Terraria\Worlds」。

**第 1 步：开启 REST**

「设置 → 接入真实服务器 → 找到服务器目录」，选择包含 `TShock.Server.exe` 的文件夹并点「检测」，再点「一键开启 REST（7878）」。面板会先备份 `tshock/config.json` 再改 `RestApiEnabled`。**改完要重启服务器**。

**第 2 步：启动服务器并连接令牌**

回到「总控制台 → 服务器进程」选中世界启动；等 7878 端口开起来后，去「设置 → 用服务器账号换令牌」填 TShock 账号密码，点「连接并保存」。右上角变绿就通了。

> 面板会记住账号用于服务器重启后自动续令牌（`config.json` 里密码是 base64 编码，不是加密，别外传）。
> 没有 TShock 账号？在「服务器输出」下面输入框执行：`user add admin 你的密码 superadmin`。

> TShock REST 默认是明文 HTTP，**不要把 7878 直接暴露到公网**；远程使用请套内网穿透 + 反向代理 HTTPS，并给令牌单独建低权限账号。

需要的权限（使用 superadmin 令牌则无需关心）：`tshock.rest.users.view/manage`、`tshock.rest.bans.view/manage`、`tshock.rest.groups.view/manage`、`tshock.rest.kick/mute/kill`、`tshock.rest.cfg`。

### 远程访问（手机 / 另一台电脑）

面板默认监听 `0.0.0.0`，同一 WiFi 的设备用顶栏右上角显示的「远程/本机 IP:8791」访问，点一下可复制。

> ⚠️ **8791 不要公网裸奔**：8791 是明文 HTTP，云服务器上不要在安全组放行 8791。公网访问走域名 443 反代（Caddy 示例见 `config/Caddyfile.example`），面板只监听 `127.0.0.1:8791`。两个示例配置监听地址不同是有意的：`config.example.json`（本机/局域网用）是 `0.0.0.0`，`config/config.linux.example.json`（云服务器一键部署用）是 `127.0.0.1` 靠反代出公网。

如果手机打不开：到「设置 → 面板安全 → 监听范围」确认选的是「所有网卡 0.0.0.0」，保存并重启面板；然后用手机浏览器打开 `http://<面板电脑局域网IP>:8791`。

- Windows 防火墙没放行：首页「局域网联机」卡片或体检条点「放行这个端口」，按提示同意一次 UAC
- 公网/4G 访问：用端口映射或内网穿透，别把 8791 直接裸奔；**只要不是只监听 127.0.0.1，面板就不允许关闭密码**
- Linux 云服务器：不要放行 8791；安全组只放行 80/443（反代）和游戏端口，面板经域名 HTTPS 访问
- 云服务器别给人看内网 IP：在面板「设置 → 游戏地址」填游戏域名（或 `config.json` 里填 `gameHost`，旧字段 `publicHost` 也认），联机卡片、开服台、体检条显示的地址就都是 `游戏域名:端口`，玩家复制过去能直接连。面板挂在 `panel.` 子域名上时游戏地址也不会跟着子域名走；没填时自动剥掉 `panel.` 前缀推导

### 报错上报（Sentry，可选）

想把面板前端+后端的报错集中收集到 [Sentry](https://sentry.io)（有免费档）时，在 Sentry 建一个 JavaScript/Node 项目，把 DSN 填进 `config.json` 的 `sentryDsn`（或环境变量 `SENTRY_DSN`），重启面板即可。留空则完全不加载、不发任何请求。DSN 只写本机配置，不要提交进公开仓库。登录后 `POST /api/sentry/test` 可发一条测试错误验证通路。上报前会自动脱敏密码/令牌类字段，并做去重限流。

---

## 功能详解

### 多实例与服务器库

一套服务端文件登记为「服务器库」的一条记录，实例只引用不复制：

```text
服务器库（data/library.json，登记用，不复制文件）
  ├─ TShock  1.4.5.8   /opt/tshock        ← 被 1 个实例引用
  └─ 原版    1.4.6.1   /opt/terraria-1461 ← 被 2 个实例引用（卡片上标「共用」）
        ↓ 引用
实例（config.json 的 servers[]）
  ├─ tshock-1  端口 7777  REST 7878
  ├─ tshock-2  端口 7779  REST 7879   ← 同一套文件，世界目录各自独立
  └─ vanilla-1 端口 7778
```

- **入库三条路**：扫描（Linux 默认 `/opt`，Windows 默认实例所在盘，递归两层）、手填绝对路径、按版本号一键下载（原版走 `terraria.org`，TShock 走 GitHub Releases）
- **入库体检五条**：exe 存在且可执行 / 目录可写 / 有或能建 `Worlds` / 磁盘剩余 > 2GB / 没被运行中实例占用
- **版本识别**：优先读二进制里的 `Terraria Server vX`、`changelog.txt`、`ServerLog.txt`，识别不到可手动改名或重新识别
- **删东西的规矩**：删实例只删登记不动文件；删库记录时若仍被实例引用会拒绝；「移出库」不删除文件

> 官方 1.4.6.2 只发了 Windows 服务端，Linux 最高到 1.4.6.1；Linux 上点 1.4.6.2 下载会明确提示无 Linux 服务端。

### 远程机器（世界在别的机器上）

世界不在面板本机时，「设置 → 远程机器」填那台机器的 SSH，面板就能远程启停、自动重启：

1. 添加机器：名称、地址、端口、账号；地址可填公网 IP、域名或组网（如 Tailscale）内网 IP，经代理连时填「代理」`socks5://主机:端口`
2. 密钥二选一：面板生成密钥对，把显示的公钥加到目标机 `~/.ssh/authorized_keys`；或粘贴已有私钥。私钥只存在面板数据目录单独文件（权限 600），永不回显
3. 填启动/停止/状态命令（有 systemd 和启动脚本两种模板可改，占位符 `{service}` 服务名、`{world}` 世界标识）
4. 把实例绑到这台机器，点「测试连接」验证

> ⚠️ 面板存的私钥等于目标机的登录钥匙。强烈建议给目标机建专用低权限用户，并在 `authorized_keys` 那行加 `command="..."` 强制命令白名单，只放行启停这几条命令，不要直接给 root 钥匙。机器本身关机/暂停时 SSH 连不上，面板开不了机——那要靠云平台开机或内网穿透工具唤醒。

### 自动放行端口（Linux 助手安装）

面板以普通用户跑时改不了 `ufw`，用受限助手代劳：助手只认放行/删除/查询几个子命令，按你在设置页选的档位判放行，删除只删带 `tshock-panel auto` 注释的自家规则。一键部署脚本已把助手拷到面板 `scripts/` 下，手动装：

```bash
sudo install -o root -g root -m 755 scripts/tshock-panel-fw /usr/local/sbin/tshock-panel-fw
# 助手默认读 /opt/tshock-panel/config.json 判档位；面板装在别处就改助手顶部的 PANEL_CONFIG
echo 'tshock-panel ALL=(root) NOPASSWD: /usr/local/sbin/tshock-panel-fw' | sudo tee /etc/sudoers.d/tshock-panel-fw
sudo chmod 440 /etc/sudoers.d/tshock-panel-fw
sudo visudo -cf /etc/sudoers.d/tshock-panel-fw   # 校验通过再用
```

把 `tshock-panel` 换成面板实际运行用户。装好后在「设置 → 自动放行端口」选档位保存即可；云安全组仍需在云控制台放行游戏端口，助手管不了云防火墙。

### 进服密码与准入

每台实例一份独立名单，存在 `data/access/<实例 id>.json`：

| | 原版服 | TShock 服 |
| --- | --- | --- |
| 进服密码 | `serverconfig.txt` 的 `password`；运行中用 `password xxx` 即时生效 | `tshock/config.json` 的 `Settings.ServerPassword`；运行中用 `/password xxx` 即时生效 |
| 黑名单 | 名单里的人一进来就 `kick` | 同上，用 `/kick`；TShock 原生封禁仍走 `/ban` |
| 白名单 | 只有名单里的人能进，其他人一进来就踢 | 同上（面板代劳，TShock 本身没有白名单） |
| 拦截依据 | 服务器输出里的「xxx has joined / 已加入」，名字不区分大小写 | 同左 |

「自动踢」可以关闭，关闭后只记录「最近被拦下」不踢人；需要对账号级别管控时仍建议使用 TShock 账号 + 权限组。

### 关于「角色背包管理」的边界

TShock REST 只能**读**在线玩家背包（`/v3/players/read`），没有官方接口能直接修改某个格子的物品 ID / 前缀。所以面板做到：

- ✅ 查看背包格子（物品图标、物品名、数量、前缀）
- ✅ 通过 `/give` 发放物品（支持英文名或数字 ID）
- ✅ 角色页直读 `tshock.sqlite` 查看血量/魔法/背包/死亡数（只读打开，不改库）
- ✅ 角色 `.plr` 文件下载、整份备份与还原
- ❌ 不直接在网页里改 `.plr` 二进制

`.plr` 是紧凑二进制，一个字节错位整个角色就废，网页端无法在真实数据上验证解析器。需要精确改格子：下载 `.plr` → 本地存档编辑器修改 → 放回 `Players` 目录 → 服务器 `/reload` 或让玩家重进。

### 插件广场细节

- 抓取走 `api.github.com`，失败自动退回 `raw.githubusercontent.com`，都失败则用 `data/store-cache.json` 旧缓存（中文库/官方 6–12 小时，社区 30 分钟）
- 未登录 GitHub API 每小时 60 次，正常使用够用；超限等一会儿或减少「重新抓取」
- 「本机已装插件」读取设置里的 `ServerPlugins` 目录，停用即改名 `.dll.disabled`，重启服务器生效
- 面板只负责搬运文件，不保证第三方 `.dll` 安全性，上线前请自行确认兼容性和来源

---

## 常用参数

```powershell
node server.js --port 9000        # 换面板端口
node server.js --password '你的强密码至少10位'  # 指定面板密码（会写进 config.json；占位/弱密码会被拒并随机生成）
node server.js --demo             # 演示模式
```

`config.json` 关键字段：

```json
{
  "panelPort": 8791,
  "panelHost": "127.0.0.1",
  "panelPasswordHash": null,
  "panelPasswordSet": false,
  "allowedHosts": [],
  "classesRestPath": "",
  "gameHost": "（游戏域名：云服务器填公网 IP 或域名，联机卡片就显示它；留空自动推导。旧字段 publicHost 同义）",
  "tshock": {
    "host": "127.0.0.1",
    "serverPort": 7777,
    "restPort": 7878,
    "token": "",
    "user": "admin",
    "secret": "（你的密码 base64，用来在服务器重启后自动续令牌）",
    "mode": "auto"
  },
  "paths": {
    "worlds": "C:\\Users\\你\\Documents\\My Games\\Terraria\\Worlds",
    "players": "C:\\Users\\你\\Documents\\My Games\\Terraria\\Players",
    "plugins": "C:\\Users\\你\\Documents\\My Games\\Terraria\\TShock\\ServerPlugins",
    "backups": "data\\backups"
  },
  "pollMs": 5000
}
```

`panelPasswordHash: null` + `panelPasswordSet: false` 是首次使用状态：启动会随机生成临时密码（看启动窗口，只打印一次、不落盘），登录后强制设置你自己的密码（至少 10 位；之后改密要验当前密码，并吊销其他会话）。密码以 scrypt 哈希存储，config 里没有明文；旧版明文配置启动时自动迁移。`allowedHosts` 是写请求的 Host 白名单补充（自定义域名不在 `gameHost`/`homeUrl` 域名下时填）；`classesRestPath` 是职业插件的 REST 路径（留空自动探测通用路径，非通用路径的插件在这里填，如 `"/myplugin/classes"`）。

`mode` 改成 `"demo"` 就是演示模式，改回 `"auto"` 是真实服务器。不想保存自动续令牌账号，把 `user` 和 `secret` 删掉即可（代价是每次重启服务器要手动换令牌）。

---

## 出问题怎么查

| 现象 | 原因 / 处理 |
| --- | --- |
| 右上角一直「离线」 | 服务器没开 / `RestApiEnabled` 为 false / 7878 被防火墙挡；去设置点「保存并测试」看具体报错 |
| 启动按钮报「已经在跑了」 | 7777 被占用；先「停止」或「强制结束」，再启动 |
| 服务器起来但面板还是离线 | 令牌随服务器重启失效；等 30 秒面板自动续，或去设置重新点一次「连接并保存」 |
| 「还没有配置 REST 令牌」 | 去设置换令牌；没有账号就在控制台输入 `user add 名字 密码 superadmin` |
| 建世界卡在「选择世界」不动 | 看服务器输出里的 `[面板] 应答 ...` 行，把卡住的那屏原文发给开发者；TShock 小版本可能改了措辞 |
| 生成的世界跑到「我的文档」去了 | 用面板启动会自动带 `-savedirectory`；不要自己手敲不带参数的启动脚本 |
| 账号、权限组页报 403 | 令牌对应账号权限不够，需要 `tshock.rest.*` 权限 |
| 背包是空的 | 服务器没开 SSC，或 TShock 版本太老没有 `/v3/players/read` |
| 背包物品没有图标，只有文字 | 面板机器访问不了 `terraria.wiki.gg`（代理/VPN/公司网），`/api/item-icon` 取不到图会回落文字，不影响功能；连过一次会缓存在 `data/item-icons` |
| 角色页一片空白 | 那套服务端目录里还没有 `tshock/tshock.sqlite`，或当前选的是原版服（原版没有 SSC 人物存档） |
| 存档列表是空的 | 设置里把 Worlds / Players 目录指对（默认在 `文档\My Games\Terraria\` 下） |
| 插件广场一直「正在抓取」/ 失败 | 面板机器访问不了 `api.github.com`（代理/VPN/公司网）；先看旧缓存或改用本地包 |
| 插件广场提示「被 GitHub 限流」 | 未登录 API 每小时 60 次，等一小时或减少重新抓取次数 |
| 面板密码忘了 | 在 `config.json` 里加一行 `"panelPassword": "你的新密码"` 后重启，面板会把它迁移成哈希并删掉明文，然后用新密码登录 |
| 端口被占用 | 会自动往后找 8792、8793…，看启动日志实际地址 |

更多排查：进面板「诊断」页跑环境自检，或导出脱敏诊断包。

---

## 安全提醒

- 面板默认只监听 `127.0.0.1`；要手机/局域网访问再在设置里放开监听范围，并**一定要设强密码**（至少 10 位）
- 要通过公网访问：内网穿透 + 反向代理 HTTPS + 强密码，不要直接把 8791 裸奔到公网；经反向代理（带转发头）进来的请求不许关面板密码，关了也会按开着算
- 未登录参观只回演示数据（白名单外接口一律 401），未登录请求有速率限制；写请求校验 Origin/Sec-Fetch/Host，防跨站与 DNS rebinding
- TShock 令牌等于管理员权限，不要截图发群、不要提交进 Git
- `config.json` 里有面板密码、REST 令牌、自动续令牌账号（base64 只是编码）——等同钥匙串，别共享、别传云盘
- 定期备份；重要世界出问题时备份就是救命稻草
- 插件下载后先看兼容版本，正式服上线前在测试服验证；面板只负责搬运

---

## 联机：朋友进不来先看这里

总控制台「能不能联机」一栏或开服台顶部会直接告诉你：

| 看什么 | 什么意思 |
| --- | --- |
| 端口在听 / 没听 | 游戏端口（默认 7777）有没有服务端监听；没听＝服务器还没启动 |
| 防火墙已放行 / 没放行 | 系统防火墙是否允许该端口入站；点「放行这个端口」即可，需管理员权限时会弹系统授权 |
| 云服务器 | 探测到阿里云 / 腾讯云 / AWS 时提醒：**安全组不放行，本机怎么改都没用** |

面板端口（默认 8791）也在检查范围内：手机或另一台电脑打开面板同样需要放行。家庭宽带还要在路由器上做端口映射。

---

## 更多文档

| 文档 | 内容 |
| --- | --- |
| [`docs/CHANGELOG.md`](docs/CHANGELOG.md) | 每个版本改了什么、为什么改、验收记录 |
| [`docs/BUILD.md`](docs/BUILD.md) | 打包安装包 / 绿色版 / Linux 包、桌面壳原理、发布流程 |
| [`docs/README-LINUX.md`](docs/README-LINUX.md) | Linux 与云服务器部署详细说明 |
| `docs/archive/` | 历史改动记录（内部记录，非使用文档） |

## 目录结构

```text
tshock-server-console/
├─ server.js              # 入口：HTTP 服务、REST 代理、会话、审计
├─ package.json
├─ config.example.json    # 示例配置，复制成 config.json 再用
├─ start.bat              # Windows 双击启动
├─ lib/                   # 后端模块：rest / files / zip / store / library / access / online / netlan / owner …
├─ public/                # 前端：index.html / style.css / app.js / tour.js / i18n-*.js / data/
├─ docs/                  # 文档：CHANGELOG、BUILD、README-LINUX、screenshots
├─ scripts/               # build.ps1、build-linux.sh、deploy-linux.sh、start-linux.sh、start-demo.bat、tshock-panel-fw、smoke-test.js、check-i18n.js、check-syntax.js
├─ config/                # Linux 示例配置、Caddyfile 示例
├─ launcher/              # 桌面壳源码（C#，build.ps1 用系统 csc 编译；不在源码仓库里，见 docs/BUILD.md）
├─ bin/                   # winpty 伪终端等随包组件（不在源码仓库里）
└─ dist/                  # 打包输出（不进仓库）
```

运行时目录（`runtime/`、`data/`、`dist/`）和 `config.json` 都不进 Git；仓库里只有源码、文档和界面截图。

---

<div align="center">

**[⬆ 回到顶部](#服务器控制台)**

</div>
