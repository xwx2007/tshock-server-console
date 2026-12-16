# 打包与发布

面向要自己出安装包、或把面板装到云服务器上的人。日常使用不需要看这页。

> 脚本都在 `scripts/` 下，相对路径以仓库根为准。

## 打包成 exe 发布

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build.ps1
```

产物在 `dist\`：

| 文件 | 说明 |
| --- | --- |
| `ServerConsole-Setup.exe` | 自解压安装包，双击解压并启动 |
| `ServerConsole-Portable.zip` | 绿色版，解压后双击 `start.bat` |

打包只带面板本体和一份 Node 运行时，产物几十 MB，装的人不用自己配环境。

**不会被打进去的**：`config.json`（面板密码、API Key、REST token）、`data/`（玩家缓存、审计日志、备份）。装的人首次运行会自动生成一份干净的 `config.json`，再去面板「设置」里填自己的路径和 key。

### 换机器后路径怎么办

`config.json` 里的路径既认绝对路径，也认相对路径（按面板根目录算）。分发给别人时建议写成相对形式：

```json
"tshock": { "dir": "../TShock" }
```

把 TShock 服务端解压到面板目录的隔壁就能直接跑。原版服同理。

### 上 GitHub

`.gitignore` 已排除 `runtime/`、`data/`、`config.json`、`dist/`、`*.zip`、`*.exe`，进仓库的只有源码，几百 KB。

```bash
git init
git add .
git commit -m "init: Terraria server console"
git branch -M main
git remote add origin https://github.com/<你的账号>/tshock-server-console.git
git push -u origin main
```

运行时体积大，别进仓库，放 Release 附件：

```bash
gh release create v1.0.0 dist/ServerConsole-Setup.exe dist/ServerConsole-portable.zip
```

### 不想把 TShock 服务端一起分发

TShock 和泰拉瑞亚服务端是第三方作品，各有各的发布渠道，跟着面板一起分发容易出授权问题。现在 `scripts/build.ps1` 只打面板本体，服务端由使用者自己下载、在旁边解压，面板启动后自动探测或手动填路径即可。

---

## 桌面窗口（不是浏览器）

双击图标出来的是原生 Windows 窗口，不是浏览器标签页。

- `bin/launcher/ServerConsole.exe`：C# 写的桌面壳，跑在系统自带的 .NET Framework 4.8 上，内嵌 WebView2 显示界面
- 壳负责三件事：用自带的 node 把面板拉起来（隐藏窗口，不弹命令行）、等端口就绪、把界面放进窗口
- 关窗口时会问：连服务器一起关，还是只关窗口让服务器在后台继续跑
- 单实例：重复双击不会开第二份面板，直接复用已在跑的那份
- WebView2 不可用（很老的 Win10）会自动退回系统浏览器，至少进得去

壳源码在 `launcher/Program.cs`，`scripts/build.ps1` 会用系统自带的 `csc.exe` 自动编译，改完直接重新打包。

## 发布包

| 平台 | 拿到什么 | 怎么用 |
| --- | --- | --- |
| Windows | `ServerConsole-Setup.exe` / `ServerConsole-Portable.zip` | 双击安装，或解压后双击 `start.bat` |
| Linux | `ServerConsole-Linux-x.y.z.tar.gz` | 解压后 `./start.sh` |
| 源码 | 仓库本身 | `node server.js`，零依赖 |

Windows 包装好即用（自带 Node、.NET、winpty、桌面壳）；Linux 包只带面板，
Node 和 dotnet 用系统自带的——服务器上本来就有，没必要塞进去。

AI 助手是可选的：面板不绑任何服务商，在「设置 → AI」里填自己的 `baseURL + 模型名 + Key` 才启用，
不填那些入口不出现，也不会有任何网络请求。

## 随包内置的运行库

干净 Windows 上什么都不用装：

| 组件 | 位置 | 干什么用 |
| --- | --- | --- |
| Node | `runtime/node.exe` | 面板本体 |
| .NET 9 | `runtime/dotnet/` | TShock 的兜底运行时 |
| winpty | `bin/winpty/` | 伪终端，服务端才会读 stdin |
| 桌面壳 | `bin/launcher/` | 原生窗口 + WebView2 |

关于 .NET 有个容易搞错的地方：**TShock 要的是 .NET 9，不是 8**。好在 TShock 官方 win-x64 发布包自带 `dotnet-runtime-9.0.0-win-x64`，面板会优先用它；`runtime/dotnet` 只作为服务端不带运行时的兜底。实测把 `DOTNET_ROOT` 指到 8.0.x 会直接报 `You must install or update .NET`。
