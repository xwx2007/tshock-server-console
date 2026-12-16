# 服务器控制台 · 泰拉瑞亚 TShock 网页管理面板

给 TShock 服务器用的网页控制台：**插件广场**（抓取插件市场）、世界、玩家、角色背包、账号、权限组、封禁、存档备份、命令手册，一个页面全管。

- 纯 Node.js，**零第三方依赖**（Node 18+ 即可；Windows 包里自带 `runtime\node.exe`，不用另外装）
- 真实服务器 / 演示模式双跑：没开服务器也能先把界面玩明白
- 插件广场三个源实时抓取（中文插件库 / 官方精选 / GitHub 社区），带缓存，断网也能看
- 只放行 TShock 官方 REST 端点，不会变成任意内网代理
- 所有写操作记进 `data/audit.log`

---

## 下载（不想自己打包就看这里）

所有现成包都在 [**Releases**](https://github.com/xwx2007/tshock-server-console/releases/latest) 里，点进去在页面**底部的 `Assets` 折叠区**展开就能下：

| 你的系统 | 下载哪个 | 怎么用 |
| --- | --- | --- |
| Windows（推荐） | [`ServerConsole-Setup.exe`](https://github.com/xwx2007/tshock-server-console/releases/latest/download/ServerConsole-Setup.exe)（46 MB） | 双击安装，装完自动开面板。**不用装 Node、.NET、WebView2**，包里全带了 |
| Windows（免安装） | [`ServerConsole-Portable.zip`](https://github.com/xwx2007/tshock-server-console/releases/latest/download/ServerConsole-Portable.zip)（66 MB） | 解压到任意目录，双击 `start.bat`，不写注册表 |
| Linux / 云服务器 | [`ServerConsole-Linux-1.2.2.tar.gz`](https://github.com/xwx2007/tshock-server-console/releases/latest/download/ServerConsole-Linux-1.2.2.tar.gz)（0.25 MB） | 解压后 `./start.sh`；云服务器上直接 `sudo bash scripts/deploy-linux.sh` 一把装好 |

> 包内**不含**泰拉瑞亚 / TShock 服务端本体（那是官方的东西，体积也大）。Windows 安装版装完会让你选服务端目录；
> Linux 上 `scripts/deploy-linux.sh` 会自动从 TShock 官方 release 下载并配好。

想从源码跑（开发/改代码）：`git clone` 之后 `node server.js`，或者 Windows 双击 `start.bat`。打包脚本是 `scripts/build.ps1`（Windows）/ `scripts/build-linux.sh`（Linux）。

---

## 1. 怎么启动

### Windows

**直接双击 `start.bat`** 就行。它会：

1. 优先用目录里的 `runtime\node.exe`（所以机器上没装 Node.js 也能跑）；
2. 检测 8791 是否已被占用——已占用就直接帮你打开浏览器，不会再起一个挤到 8792；
3. 启动面板并自动打开 `http://127.0.0.1:8791`。

### Linux

```bash
tar -xzf ServerConsole-Linux-*.tar.gz
cd ServerConsole-Linux-*
./start.sh
```

`scripts/start-linux.sh` 会自动找 `node`（PATH 里没有就去 `/opt/nodejs/*`、`~/.nvm` 里翻），版本不够会直接说；
第一次运行会自动从 `config.example.json` 生成一份 `config.json`。只需要 Node 18+，
开 TShock 服才需要系统的 `dotnet`（`sudo apt install -y dotnet-runtime-9.0`）。

想在云服务器上一把装好（Node + .NET + TShock + systemd + 可选 Caddy HTTPS），直接跑：

```bash
sudo bash scripts/deploy-linux.sh                    # 只装面板 + TShock
sudo bash scripts/deploy-linux.sh panel.example.com  # 顺便签 HTTPS 证书反代
```

细节见 [`docs/README-LINUX.md`](docs/README-LINUX.md)。

Linux 上的差别：

- TShock 服务端用官方给的 `TShock.Server`（framework-dependent 可执行文件，要系统有 .NET 9 运行时）；只有 `TShock.Server.dll` 时面板会自动套 `dotnet` 跑；
- 原版服默认找 `TerrariaServer.bin.x86_64`；
- 进程用 `pgrep` / `kill` 管，不是 `tasklist` / `taskkill`；
- 「弹终端窗口」这条在 Linux 上不出（桌面差异太大），直接用面板里的控制台；
- 「放行防火墙」按钮改成提示，Linux 自己用 `sudo ufw allow 8791/tcp`，云服务器还要开安全组；
- 选文件夹按钮走 `zenity` / `kdialog`，都没有就手粘路径。

启动后黑窗口会打印：

```
面板地址   http://127.0.0.1:8791
远程地址   http://192.168.1.23:8791     ← 手机 / 另一台电脑用这个
访问密码   Xk9m2Qr7                     ← 第一次启动随机生成，写在 config.json 的 panelPassword
```

浏览器打开那个地址，输入密码进面板。

> ⚠️ **这个黑窗口不能关。** 面板和游戏服务器是父子进程，窗口一关，TShock 也跟着停。
> 想让它一直挂着，就最小化别关。

### 远程访问（手机 / 另一台电脑）

面板默认监听 `0.0.0.0`，同一个 WiFi 下的设备用**远程地址**就能打开，顶栏右上角常驻那颗
`远程 192.168.x.x:8791` 点一下就是复制。手机打不开的两种情况：

1. Windows 防火墙没放行 → 首页「局域网联机」卡里有「放行防火墙端口」按钮，点它会弹一次 UAC；
2. 想在外面（4G / 公司网）用 → 做端口映射或内网穿透，别把 8791 直接裸奔到公网。

只要监听范围不是 `127.0.0.1`，面板就**不允许关闭密码**（远程 + 无密码 = 谁都能管你的服）。
只在自己这台机器用，去「设置 → 面板安全 → 监听范围」改回「只有本机」。

想先看界面（不连服务器，用假数据，端口 8793）：

```
双击 `scripts\start-demo.bat`
```

> **换机器 / 换盘注意**：`runtime\node.exe` 是随项目带的（83 MB）。如果只拷源码不拷这个文件，就退回"系统装 Node.js"这条路。

---

## 2. 让面板连上你本机的真服务器（推荐这条路径）

面板本来就是给你自己下下来那套 TShock 用的，接真服只要三步，全在界面里点，不用手抠 config。

**第 0 步：先有一个世界（面板自己就能建）**

「控制台 → 服务器进程 → 新建世界」里选大小（小/中/大）、难度（经典/专家/大师/旅行）、邪恶地形（腐化/猩红/随机），填世界名和种子，点 **开始生成**。

面板会用 `winpty` 拉起一个带真实终端的 `TShock.Server.exe`，然后按提示逐条替你回话：

```
选择世界：      → n（新建）
选择大小：      → 你选的那个
选择难度：      → 你选的那个
选择世界邪恶：  → 你选的那个
输入世界名称：  → 你填的名字
输入种子：      → 留空随机 / 你填的种子
种子编号：      → 留空
（生成中，小世界 40–60 秒，中世界 1–2 分钟）
选择世界：      → 自动选中刚建好的
最大玩家数：    → 8
服务器端口：    → 7777
自动转发端口？：→ n
服务器密码：    → 留空（不设密码）
→ 正在侦听端口 7777 / 服务器已启动
```

建完世界它会顺手把服务器开起来，不用你再点一次。进度全在「服务器输出」里滚。

> 世界落在 `<服务器目录>\Worlds\`。这是靠 `-savedirectory .` 实现的——`-worldpath` 在 TShock 6 里不生效，世界会跑到「我的文档\My Games\Terraria\Worlds」。面板已经处理好了，你看到的 `Worlds\` 就是真地方。

**第 1 步：开 REST**

「设置 → 接入真实服务器 → 1 找到服务器目录」，填有 `TShock.Server.exe` 的那层，点 **检测**；再点 **一键开启 REST（7878）**。它会改 `tshock\config.json` 里的 `RestApiEnabled`，改之前自动留一份 `config.json.bak-时间戳`。**改完要重启服务器**。

**第 2 步：面板管起来 + 连上**

回到「控制台 → 服务器进程」选好世界点 **启动选中世界**：面板在后台拉起 `TShock.Server.exe`（自动把自带的 .NET 9 指给它，不用你装运行时），输出实时滚到下面的「服务器输出」窗口。

服务器起来后，7878 一开，再到「设置 → 3 用服务器账号换令牌」填账号密码点 **连接并保存**。右上角变绿就通了。

> **记住账号之后就不用再管令牌了。** 第一次「连接并保存」时面板会记住账号密码（`config.json` 里密码是 base64，别直接把它传出去），以后服务器重启、令牌失效，面板会自动换新令牌——过几十秒刷新一下就又绿了。想手动触发，也可以调 `POST /api/tshock/refresh`。

> 没有 TShock 账号的话，在「服务器输出」下面的输入框敲：
> ```
> user add admin 你的密码 superadmin
> ```
> 这条是 TShock 控制台命令，回车就生效，然后用这个账号去换令牌。

> TShock REST 默认是 HTTP、无 HTTPS。**别把 7878 直接暴露到公网**，要远程用就套内网穿透 + 反向代理加 HTTPS，并给令牌单独建个低权限账号。

需要的权限（用 superadmin 令牌就不用管）：`tshock.rest.users.view/manage`、`tshock.rest.bans.view/manage`、`tshock.rest.groups.view/manage`、`tshock.rest.kick/mute/kill`、`tshock.rest.cfg`。

---

## 3. 功能清单

| 页面 | 能干什么 |
| --- | --- |
| **总览** | 服务器名 / 世界名 / 在线人数 / 白天黑夜 / 世界时间进度条；保存世界、广播、清理 NPC、液体沉降、一键备份；在线玩家卡片；服务器规则；最近操作 |
| **插件广场** | 抓三个公开源的 TShock 插件：中文插件库（159 个，中文说明 + 依赖）、官方精选（37 个，带 dll 直链 + 兼容版本）、社区新插件（GitHub 实时 160+ 仓库，按星标排序）。搜索、详情、把 `.dll` 下到 ServerPlugins、已装插件启停 |
| **世界** | 世界四维状态；时间控制（黎明/正午/黄昏/午夜/自定义）；血月、陨石、日食、哥布林入侵；自动保存开关；`.wld` 列表与下载 |
| **玩家** | 在线玩家表（账号、用户组、血量、坐标）；详情抽屉（含背包格子）；踢出 / 禁言 / 击杀 / 封禁；全服禁言；最近上线记录 |
| **背包** | 按玩家看背包格子（物品名 / 数量 / 前缀）；**发放物品**（走 `/give`）；`.plr` 列表与下载；一键备份角色 |
| **账号** | 账号列表；新建 / 改密码 / 改组 / 删除 |
| **权限组** | 组列表与继承关系；父组、聊天颜色、权限串编辑；内置权限面板（点一下加节点，`!` 开头是否决） |
| **封禁** | 封禁列表；按名称 / IP 新增；一键解封 |
| **文件与备份** | 世界 / 角色文件列表与下载；整份备份（世界+角色）；备份 zip 下载；从备份还原（先自动留 `.before-restore-时间戳`） |
| **总控制台** | 顶部一排**服务器卡片**，点哪台，下面的进程 / 世界 / 命令 / 准入就全是它的（命令真的发到被选中的那台）；**新建实例**走 3 步向导（选类型 → 选版本 → 起实例），端口自动避让；上半是**服务器进程**：状态 / PID / 端口 / 世界数、选世界一键启动、新建世界（面板自动答菜单并直接开服）、开黑窗口兜底、停止、强制结束；中间是**服务器输出**：stdout/stderr 实时滚动 + 一行 stdin 发送框；下半是 TShock 控制台，直接执行服务器命令并回显；「进服密码与准入」（白名单 / 黑名单 / 密码 / 自动踢）TShock 与原版服都有，各存各的，默认收起、摘要一行显示当前策略 |
| **服务器库** | 一套服务端文件 = 一条记录，实例只引用不复制。**扫描**（默认根 `/opt` 或实例所在盘，递归两层）/ **手填路径** / **一键下载**（原版 terraria.org、TShock GitHub releases）三路入库；入库前体检（exe 存在且可执行 / 目录可写 / 有或能建 Worlds / 剩余 >2GB / 没被运行中实例占用），不过不许建实例；自动识别版本，支持重新识别、打开目录、移出库（被实例引用时拒绝删除） |
| **命令手册** | 90+ 条 TShock 命令，按分类/关键词搜，含用法、权限节点、危险标记，可复制 / 直接执行 |
| **设置** | 连接参数、换令牌、切演示模式、存档目录、改面板密码 |

### 多实例与服务器库

一个面板可以同时管 N 台服（TShock / 原版混着挂），每台是一个**实例**；实例本身不存文件，只引用「服务器库」里的一套服务端目录。

```
服务器库（data/library.json，登记用，不复制文件）
  ├─ TShock  1.4.5.8   /opt/tshock        ← 被 1 个实例引用
  └─ 原版    1.4.6.1   /opt/terraria-1461 ← 被 2 个实例引用（卡片上标「共用」）
        ↓ 引用
实例（config.json 的 servers[]）
  ├─ tshock-1  端口 7777  REST 7878
  ├─ tshock-2  端口 7779  REST 7879   ← 同一套文件，世界目录各自独立
  └─ vanilla-1 端口 7778
```

- **接入一个文件夹**有三条路：扫描（Linux 默认 ` /opt`，Windows 默认实例所在盘，递归两层）、手填绝对路径、按版本号一键下载（原版走 `terraria.org` 官方包，TShock 走 GitHub releases）。
- **入库体检**五条：exe 存在且可执行 / 目录可写 / 有或能建 `Worlds` / 磁盘剩余 > 2 GB / 没被运行中的另一个实例占用。任何一条不过，都不让建实例。
- **版本识别**优先读二进制里的 `Terraria Server vX`、包里的 `changelog.txt`、TShock 的 `ServerLog.txt`，都没有就按目录名猜；猜不到标「未知」，可以手填后点「重新识别」。
- **世界必须各写各的**：实例默认用服务端目录下的 `Worlds`，想分开就在向导第 3 步填「世界目录」，启动时用 `-savedirectory` 指过去，绝不会两个实例写同一个 `.wld`。
- **删东西的规矩**：删实例只删登记，不动文件夹；删库记录时若还有实例引用会被拒绝；「移出库」不删任何文件，单独的清理要你自己在文件管理器里做。

> 官方 1.4.6.2 只发了 Windows 服务端，Linux 最高到 1.4.6.1。在 Linux 上点 1.4.6.2 的下载会直接告诉你「该版本无 Linux 服务端」，不会假装在下载。

### 进服密码与准入（TShock / 原版都有）

每台实例一份独立名单，存在 `data/access/<实例 id>.json`，互不影响（老版本写在服目录里的 `vanilla-access.json` 会在第一次读取时自动搬过来）。

| | 原版服 | TShock 服 |
| --- | --- | --- |
| 进服密码 | 写 `serverconfig.txt` 的 `password`；运行中用 `password xxx` 即时生效 | 写 `tshock/config.json` 的 `Settings.ServerPassword`；运行中用 `/password xxx` 即时生效 |
| 黑名单 | 名单里的人一进来就 `kick` | 同上，用 `/kick`；TShock 原生的「封禁」仍走 `/ban`（封禁页） |
| 白名单 | 只有名单里的人能进，其他一进来就踢 | 同上（TShock 本身没有白名单，这是面板代劳的） |
| 拦截依据 | 服务器输出里的「某某 已加入 / xxx has joined」，名字不区分大小写 | 同左 |

- 「自动踢」可以关：关掉后不合规矩的人照样能进，只在页面上「最近被拦下」里记一条。
- 只靠这行加入日志，服务器没打这行（或日志级别关了）就抓不到；需要对账号级别管控时还是用 TShock 的账号 + 权限组。

### 插件广场：抓的是哪三个源

| 源 | 抓什么 | 怎么装 |
| --- | --- | --- |
| **中文插件库** | `UnrealMultiple/TShockPlugin` 的 README 表格，159 个插件的**中文说明 + 依赖** | 面板里执行 `/apm i 插件名`（AutoPluginManager 自动补依赖），或下 Plugins.zip 解压到 ServerPlugins |
| **官方精选** | `Pryaxis/Plugins` 的 README 清单，37 个老牌插件，带作者、兼容的 TShock 版本、**dll 直链** | 一键下载 dll 到 ServerPlugins（只收 `.dll/.zip`，≤20 MB） |
| **社区新插件** | GitHub `topic:tshock-plugin` 实时检索（162 个仓库），按星标排 | 给仓库地址，自己去 Releases 拿 dll；没有 Release 就得自己 `dotnet build` |

细节：

- 抓取走 `api.github.com`，失败自动退回 `raw.githubusercontent.com`；两个都挂就用 `data/store-cache.json` 里的旧缓存（中文库/官方 6–12 小时，社区 30 分钟）。
- 未登录的 GitHub API 每小时 60 次，正常用完全够；抓爆了就等一会儿，或点「重新抓取」前先看提示。
- 「本机已装插件」读的是设置里的 **插件目录（ServerPlugins）**：列出 dll 大小和修改时间，停用 = 改名成 `.dll.disabled`，重启服务器生效。
- 面板只是**搬运工**：插件安不安全、跟你的 TShock 版本兼不兼容，得你自己看一眼兼容版本和仓库活跃度。别把不明来源的 dll 直接丢正式服。

### 我额外加的东西（你没提但管理服务器一定用得上）

1. **演示模式**：没服务器也能验收界面，所有按钮都能点，数据是假的、标注得很清楚。
2. **审计日志**：谁在什么时候执行了什么写操作，全落在 `data/audit.log`。
3. **一键备份 + zip 下载 + 还原**：备份世界和角色，还原前自动留旧文件，手抖也能救。
4. **时间进度条**：白天黑夜一眼看出来，比看 `13:47` 直观。
5. **危险操作二次确认**：陨石、封禁、删组、还原存档都要点两下。
6. **权限面板**：不用背 `tshock.xxx` 节点名，勾选即写入权限串。
7. **命令手册可执行**：查完命令不用复制到别处，直接打进去。
8. **只监听 127.0.0.1 + 面板密码 + 12 小时会话**：默认不裸奔。
9. **服务器进程管理**：面板能在后台拉起 / 停掉 `TShock.Server.exe`，并把它吃进面板的实时日志窗口——不用再切窗口看它刷屏。
10. **接入向导**：自动认 `tshock/config.json`（含 TShock 6 的嵌套 `Settings` 结构）、自动备份后再改 `RestApiEnabled`、连不上时给中文原因而不是 `fetch failed`。
11. **面板代答启动菜单**：靠 `winpty` 给服务器一个真终端，世界/大小/难度/邪恶/名字/种子/玩家数/端口/密码这些提问全自动回答——建世界和开服都不用手敲。
12. **令牌自动续**：记住账号后，服务器重启导致的令牌失效会自动补票，不用再回设置页点一次。
13. **一行 stdin 直连**：面板的「服务器输出」下面有个输入框，敲 `say 维护十分钟`、`save`、`user add ...` 直接进服务器控制台，遇到面板没封装的命令就靠它。

---

## 4. 关于“角色背包管理”的边界（重要，别踩坑）

TShock 的 REST 只能**读**在线玩家背包（`/v3/players/read`），没有官方接口能改某个格子的物品 ID / 前缀。所以面板的做法是：

- ✅ 看背包（格子视图，显示物品名、数量、前缀）
- ✅ 发放物品（`/give 物品 数量 玩家`，支持英文名或数字 ID）
- ✅ 角色 `.plr` 文件下载、整份备份、备份还原
- ❌ 不直接在网页里改 `.plr` 二进制

原因很实在：`.plr` 是紧凑二进制（版本号、外观、颜色、生命、59 格背包、20 格装备、染料、猪猪罐、保险箱……按固定顺序排），一个字节错位整个角色就废，而网页端没法在真实数据上验证解析器。宁可少一个功能，也不给你留一个"点了就毁号"的按钮。

真要精确改格子：备份页下载 `.plr` → 用本地存档编辑器改 → 放回 Players 目录 → 服务器 `/reload` 或让玩家重进。

---

## 6. 常用参数

```powershell
node server.js --port 9000        # 换面板端口
node server.js --password 123456  # 指定面板密码（会写进 config.json）
node server.js --demo             # 演示模式
```

`config.json` 关键字段：

```json
{
  "panelPort": 8787,
  "panelPassword": "换成你自己的",
  "tshock": {
    "host": "127.0.0.1",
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
    "backups": "...\\tshock-plaza\\data\\backups"
  },
  "pollMs": 5000
}
```

`mode` 改成 `"demo"` 就是演示模式，改回 `"auto"` 就是真实服务器。不想让面板存密码，把 `user` 和 `secret` 删掉即可——代价是每次重启服务器都要手动换一次令牌。

---

## 7. 出问题怎么查

| 现象 | 原因 / 处理 |
| --- | --- |
| 右上角一直「离线」 | 服务器没开 / `RestApiEnabled` 还是 false / 7878 被防火墙挡了。点设置里的「保存并测试」看具体报错 |
| 启动按钮报「已经在跑了」 | 7777 上有进程占着。先「停止」或「强制结束」，再启动 |
| 服务器起来但面板还是离线 | 令牌随服务器重启失效了。等 30 秒刷新（面板会自动续），或去设置点一次「连接并保存」 |
| 「还没有配置 REST 令牌」 | 去设置换令牌；没有账号就在「服务器输出」的输入框敲 `user add 名字 密码 superadmin` |
| 建世界卡在「选择世界」不动 | 看「服务器输出」里的 `[面板] 应答 ...` 行：卡哪个提示，就把那一屏原文发我。TShock 小版本改了措辞面板可能认不出 |
| 生成的世界跑到「我的文档」去了 | 说明启动时没用 `-savedirectory .`，用面板启动就没这个问题；自己手敲 `启动服务器.bat` 也已经带上了 |
| 账号、权限组页报 403 | 令牌对应的账号权限不够，需要 `tshock.rest.*` 那组权限 |
| 背包是空的 | 服务器没开 SSC，或 TShock 版本太老没有 `/v3/players/read` |
| 存档列表是空的 | 设置里把 Worlds / Players 目录指对（默认在 `文档\My Games\Terraria\` 下） |
| 插件广场一直「正在抓取」/ 抓取失败 | 面板那台机器访问不了 `api.github.com`（代理/VPN/公司网）；先看有没有旧缓存，或改用本地包 |
| 插件广场提示「被 GitHub 限流」 | 未登录 API 每小时 60 次，等一小时，或减少点「重新抓取」的次数 |
| 面板密码忘了 | 打开 `config.json` 看 `panelPassword`，或删掉它重启（会重新随机生成） |
| 端口被占用 | 会自动往后找 8787、8788…，看控制台打印的实际地址 |

---

## 8. 安全提醒

- 面板默认只监听 `127.0.0.1`，本机用最安全。
- 要让别人用：内网穿透 + 反代加 HTTPS + 强密码，别直接把 8787 丢公网。
- TShock 令牌等于管理员权限，别截图发群、别提交进 Git。
- `config.json` 里有面板密码、REST 令牌、以及用来自动续令牌的账号（base64，只是编码不是加密）——这份文件等同钥匙串，别共享、别传云盘。
- 定期备份。世界文件炸了，备份就是命。
- 插件从广场下载后先看兼容版本，正式服上线前在测试服跑一遍；面板只负责搬文件，不保证第三方 dll 安全。


---

## 9. 联机：朋友进不来先看这里

总控制台的「能不能联机」那一栏会直接告诉你三件事：

| 看什么 | 什么意思 |
| --- | --- |
| 端口在听 / 没听 | 游戏端口（默认 7777）有没有服务端在监听。没听＝服务器还没启动 |
| 防火墙已放行 / 没放行 | 系统防火墙有没有给这个端口开「允许进入」。没放行就点旁边的「放行这个端口」，会弹一次系统授权，点「是」即可；给不了权限时会给出可复制的 `netsh` 命令 |
| 云服务器 | 探测到阿里云 / 腾讯云 / AWS，会提醒你还要去云控制台的安全组放行同样的端口——**安全组不放行，本机怎么改都没用** |

面板端口（默认 8791）也在这栏里：手机或另一台电脑要打开面板，同样得放行。

家庭宽带后面还有一层：路由器上的端口映射。这栏只能提醒，改不了路由器。

---

## 更多文档

| 文档 | 内容 |
| --- | --- |
| [`docs/CHANGELOG.md`](docs/CHANGELOG.md) | 每个版本改了什么、为什么改、验收记录 |
| [`docs/BUILD.md`](docs/BUILD.md) | 打包安装包 / 绿色版 / Linux 包，桌面壳原理，发布流程 |
| [`docs/README-LINUX.md`](docs/README-LINUX.md) | Linux 与云服务器部署的详细说明 |

## 目录结构（仓库）

```
tshock-plaza/
├─ server.js              # 入口：HTTP 服务、REST 代理、会话、审计
├─ package.json
├─ config.example.json    # 示例配置，复制成 config.json 再用
├─ start.bat              # Windows 双击启动（桌面窗口优先，退回浏览器）
├─ lib/                   # 后端模块：rest / files / zip / store / library / access / online / netlan …
├─ public/                # 前端：index.html / style.css / app.js / tour.js / data/（命令、权限、物品表）
├─ docs/                  # 文档：CHANGELOG、BUILD、README-LINUX
├─ scripts/               # build.ps1、build-linux.sh、deploy-linux.sh、start-linux.sh、start-demo.bat
├─ config/                # Linux 示例配置、Caddyfile 示例
├─ launcher/              # 桌面壳源码（C#，build.ps1 用系统 csc 编译）
├─ bin/                   # winpty 伪终端等随包组件
├─ runtime/               # 随包的 Node 与 .NET（不进仓库）
├─ data/                  # 运行数据：配置缓存、审计、备份、名单（不进仓库）
└─ dist/                  # 打包输出（不进仓库）
```

运行时目录（`runtime/`、`data/`、`dist/`）和 `config.json` 都不进 Git；仓库里只有源码和文档。
