#!/usr/bin/env bash
# 泰拉瑞亚服务器控制台 · Linux 启动脚本
#
#   ./scripts/start-linux.sh      正常启动（包根 ./start.sh 是它的薄壳）（读同目录 config.json）
#   ./scripts/start-linux.sh --demo       演示模式，不连真服务器
#   PORT=8791 ./scripts/start-linux.sh  换端口（等价于改 config.json 的 panelPort）
#
# 面板本身零依赖，只要有 Node 18+ 就能跑；开 TShock 服还需要系统的 dotnet。

set -euo pipefail
# 脚本在 scripts/ 里，退到上一层才是工程根（server.js 在那儿）
cd "$(dirname "$0")/.."

# ---- 找 Node ----------------------------------------------------------------
NODE_BIN="${NODE_BIN:-}"
if [ -z "$NODE_BIN" ]; then
  for c in node nodejs; do
    if command -v "$c" >/dev/null 2>&1; then NODE_BIN="$(command -v "$c")"; break; fi
  done
fi
# 一些云主机把 Node 装在 /opt/nodejs/<版本>/bin 下，没进 PATH
if [ -z "$NODE_BIN" ]; then
  for c in /opt/nodejs/*/bin/node /usr/local/node*/bin/node "$HOME"/.nvm/versions/node/*/bin/node; do
    if [ -x "$c" ]; then NODE_BIN="$c"; break; fi
  done
fi

if [ -z "$NODE_BIN" ]; then
  cat <<'EOF'
找不到 Node.js。

装一个（任选其一）：
  Ubuntu / Debian : sudo apt install -y nodejs
  NodeSource      : curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
  免安装          : 从 https://nodejs.org 下 Linux x64 压缩包，解压后把 bin/node 加进 PATH

装完再跑一次 ./scripts/start-linux.sh
EOF
  exit 1
fi

NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Node 版本太老（$("$NODE_BIN" -v)），面板要 18 以上。"
  exit 1
fi

# ---- 提示 dotnet（只影响「开 TShock 服」，不影响面板） ----------------------
if ! command -v dotnet >/dev/null 2>&1; then
  echo "提示：没找到 dotnet，面板能开，但启动 TShock 服务端（TShock.Server.dll）会失败。"
  echo "      Ubuntu/Debian: sudo apt install -y dotnet-runtime-9.0   或见 https://dot.net"
  echo ""
fi

# ---- 首次运行：没有 config.json 就先生成一份 --------------------------------
# 示例配置默认只听 127.0.0.1（panelHost），公网访问走反向代理域名，不要裸奔改 0.0.0.0
if [ ! -f config.json ]; then
  echo "第一次运行，正在生成 config.json（面板密码、端口都在里面改；默认只听 127.0.0.1）"
  cp config.example.json config.json
  chmod 600 config.json 2>/dev/null || true
fi
if grep -Eq '"panelHost"\s*:\s*"0\.0\.0\.0"' config.json 2>/dev/null; then
  echo "提示：config.json 的 panelHost 是 0.0.0.0，面板对局域网开放；只想本机用就改回 127.0.0.1。"
fi

# PORT 环境变量换端口（命令行 --port 优先）
ARGS=("$@")
if [ -n "${PORT:-}" ]; then
  case " $* " in
    *" --port "*) ;;
    *) ARGS=(--port "$PORT" "${ARGS[@]}") ;;
  esac
fi

echo "面板起来后，浏览器打开日志里打印的地址（默认 http://127.0.0.1:8791）"
exec "$NODE_BIN" server.js "${ARGS[@]}"
