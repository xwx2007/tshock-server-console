# 发布前检查（P7-7）

> 每次出包前从第一条往下勾，任何一条不过就不发。命令都在 `tshock-plaza` 目录里跑。

## 一、代码与语法

- [ ] `node --check public/app.js` 无输出
- [ ] `node --check server.js` 无输出
- [ ] `node --check lib/*.js`（逐个）无输出
- [ ] `style.css` 的 `{` 与 `}` 数量相等
- [ ] `public/index.html` 里所有 `?v=` 已递增（否则用户吃旧缓存，等于没改）

## 二、跑起来

- [ ] `node server.js` 后 `http://127.0.0.1:8791/` 返回 200
- [ ] 登录后「开服台」「设置」「插件」「诊断」四页都能打开，控制台无红色报错
- [ ] `GET /api/diag` 全部项都有 status，且「怎么修」不是空的
- [ ] 首页能启动、停止一次服务端；停完端口释放（再启动不报占用）
- [ ] 备份一次、还原一次

## 三、密钥与隐私

- [ ] `grep -rn "sk-" .` 无命中（OpenAI 风格 key）
- [ ] `grep -rn "panelPassword" config.json` 只在本机配置文件里，**不在** `dist/` 里
- [ ] 导出一份诊断包，解压后搜 `apiKey` / `token` / `password` 全部是 `***`
- [ ] `data/panel.log` 里没有完整 key、没有 TShock 管理员密码

## 四、包内容

- [ ] 包里**没有** `config.json`、`data/`、`agent-runtime/`（用 `config.example.json` 代替）
- [ ] 包里**有** `runtime/node.exe`
- [ ] 装完首次打开会弹首启向导，点「跳过」也能正常进主界面
- [ ] 轻量包启动后 `GET /api/edition` 返回 `lite`；「AI 引擎」卡显示「轻量版 还没装引擎」
- [ ] 装一次引擎（本地压缩包）→ `edition` 变 `full` → 插件页能列插件 → 卸载（保留配置）后回到 `lite`

## 五、干净机复测（必须真做）

机器要求：没有 Node、没有 .NET、没有 Git、没有 Python。

- [ ] 双击安装包 → 装完自动打开面板
- [ ] 首启向导三步走完，选到服务端目录
- [ ] 开服成功，首页大字地址能复制，朋友能进服
- [ ] 建一个世界、发一条 `/save`、备份一次
- [ ] 全程没有弹出命令行窗口、没有「请安装 .NET」提示
- [ ] 从双击到朋友进服 ≤ 10 分钟

## 六、回滚与说明

- [ ] 上一版安装包与 `latest.json` 留档，能退回去
- [ ] `README.md` 写了：怎么开服、端口是哪个、出问题先看「诊断」页
- [ ] `CHANGELOG.md` 写了这一版改了什么
- [ ] 发版后自己下载一次，按「干净机复测」抽三条再走一遍

## 七、已知不能自动验的部分

- Windows 终端（ConPTY / winpty）：只能在 Windows 上验
- .NET 运行时是否随包：只能看安装包实际内容
- 125% / 150% 显示缩放下的发虚：人工看
