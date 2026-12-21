#!/usr/bin/env bash
# 泰拉瑞亚服务器控制台 · Linux 版一键部署（Ubuntu 22.04 / 24.04，云服务器通用）
#
# 用法：
#   sudo bash scripts/deploy-linux.sh                    # 只装面板 + TShock，面板监听 127.0.0.1:8791
#   sudo bash scripts/deploy-linux.sh panel.example.com  # 同时装 Caddy，自动申请 Let's Encrypt 证书并反代 HTTPS
#
# 做的事情：Node 22 → .NET 9 运行时 → TShock Linux 服务端 → 面板 + systemd →（可选）Caddy
#
# 重跑安全：只更新程序文件，config.json、data/（远程机器私钥、备份、会话、审计）、
# panel-password.txt 全部保留，不删。面板以专用系统用户 tshock-panel 运行，不用 root。
#
# 可选环境变量：
#   NODE_MIRROR=official|npmmirror   Node 下载源（默认先官方 nodejs.org，失败自动切 npmmirror；
#                                     海外机器官方源更稳，国内机器可设 npmmirror 提速）
#   TSHOCK_URL=<url>                 自定义 TShock 下载地址（默认官方 6.2.1，见下方版本说明）
#   TSHOCK_SHA256=<hex>              给 TSHOCK_URL 配校验和，配了就强制校验，不配则跳过并提示
#   PANEL_USER=<name>                面板运行用户（默认 tshock-panel，脚本自动建系统用户）
set -euo pipefail

DOMAIN="${1:-}"
PANEL_DIR="/opt/tshock-panel"
TSHOCK_DIR="/opt/tshock"
PANEL_USER="${PANEL_USER:-tshock-panel}"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_VER="v22.23.2"
# 版本说明：TShock 公开稳定版目前是 6.2.1（对应 Terraria 1.4.5.8 协议，.NET 9）。
# 面板本身兼容更新的 TShock 构建；你手里有更新的服务端时，用 TSHOCK_URL 指向它，
# 或部署完把服务端解压到 /opt/tshock 覆盖（注意客户端协议版本要和服务端一致）。
TSHOCK_URL="${TSHOCK_URL:-https://github.com/Pryaxis/TShock/releases/download/v6.2.1/TShock-6.2.1-for-Terraria-1.4.5.8-linux-x64-Release.zip}"
TSHOCK_SHA256="${TSHOCK_SHA256:-}"

# ---- 参数校验（先校验再动手，免得装一半才发现域名写错）----
if [ -n "$DOMAIN" ]; then
  DOMAIN="$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]')"
  if ! printf '%s' "$DOMAIN" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' \
     || [ "${#DOMAIN}" -gt 253 ] \
     || printf '%s' "$DOMAIN" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$'; then
    echo "域名格式不对：$DOMAIN（只填域名本身，如 panel.example.com，不要带 https://、端口或路径；Let's Encrypt 不能给 IP/本地名签证书）" >&2
    exit 1
  fi
fi
if ! printf '%s' "$PANEL_USER" | grep -Eq '^[a-z_][a-z0-9_-]*$'; then
  echo "PANEL_USER 格式不对：$PANEL_USER" >&2; exit 1
fi
case "$TSHOCK_URL" in
  https://*) ;;
  *) echo "TSHOCK_URL 只许 https 直链：$TSHOCK_URL" >&2; exit 1 ;;
esac
# 架构：Node 包按架构选；TShock 官方包只有 linux-x64，arm64 要自备 TSHOCK_URL
case "$(uname -m)" in
  x86_64|amd64) NODE_ARCH="x64" ;;
  aarch64|arm64)
    NODE_ARCH="arm64"
    case "$TSHOCK_URL" in
      *linux-x64*) echo "这台是 arm64，但 TSHOCK_URL 是 x64 包，装了也跑不起来。设 TSHOCK_URL 指向 arm64 的 TShock 包再跑。" >&2; exit 1 ;;
    esac
    ;;
  *) echo "不支持的架构：$(uname -m)（只支持 x86_64 / arm64）" >&2; exit 1 ;;
esac

if [ "$(id -u)" -ne 0 ]; then
  echo "请用 sudo 运行：sudo bash $0 ${DOMAIN}"
  exit 1
fi
export DEBIAN_FRONTEND=noninteractive

echo "==> [1/6] 安装基础依赖"
apt-get update -y
apt-get install -y curl unzip tar ca-certificates xz-utils gnupg python3

echo "==> [2/6] 安装 Node.js 22"
# 先探测已有 Node（PATH、/usr/local、/opt、nvm、用户目录），够新就用它，不重复装；
# systemd 的 ExecStart 用探测到的真实路径，不写死 /usr/local/bin/node。
NODE_BIN=""
for c in "$(command -v node 2>/dev/null || true)" /usr/local/bin/node /usr/local/lib/nodejs/bin/node \
         /opt/nodejs/*/bin/node "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/local/bin/node; do
  if [ -n "$c" ] && [ -x "$c" ] && [ "$("$c" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 18 ]; then
    NODE_BIN="$c"; break
  fi
done
if [ -n "$NODE_BIN" ]; then
  echo "用已有 Node：$NODE_BIN（$("$NODE_BIN" -v)）"
  if [ "$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
    echo "提示：Node < 22 没有内置 sqlite，角色页会走 python3 兜底；建议升到 22+。"
  fi
fi
if [ -z "$NODE_BIN" ]; then
  cd /tmp
  # 官方源海外可达；npmmirror 是国内镜像。按 NODE_MIRROR 决定顺序，失败自动换下一个。
  # 两个源都提供官方 SHASUMS256.txt，下载后强制校验，校验不过不安装。
  if [ "${NODE_MIRROR:-}" = "npmmirror" ]; then
    NODE_BASES="https://npmmirror.com/mirrors/node https://nodejs.org/dist"
  else
    NODE_BASES="https://nodejs.org/dist https://npmmirror.com/mirrors/node"
  fi
  NODE_OK=""
  for BASE in $NODE_BASES; do
    echo "尝试从 $BASE 下载 Node $NODE_VER …"
    if curl -fL --retry 3 -o node.tar.xz "$BASE/${NODE_VER}/node-${NODE_VER}-linux-${NODE_ARCH}.tar.xz" \
       && curl -fsL --retry 3 -o node-SHASUMS256.txt "$BASE/${NODE_VER}/SHASUMS256.txt"; then
      EXPECTED="$(grep " node-${NODE_VER}-linux-${NODE_ARCH}.tar.xz\$" node-SHASUMS256.txt | awk '{print $1}')"
      ACTUAL="$(sha256sum node.tar.xz | awk '{print $1}')"
      if [ -n "$EXPECTED" ] && [ "$EXPECTED" = "$ACTUAL" ]; then
        NODE_OK=1; echo "Node 校验和通过（$BASE）"; break
      fi
      echo "警告：$BASE 下载的 Node 校验和不匹配，换下一个源" >&2
    fi
  done
  if [ -z "$NODE_OK" ]; then
    echo "Node 下载或校验失败。手动装 Node 18+ 后再跑本脚本，或设 NODE_MIRROR=npmmirror 重试。" >&2
    exit 1
  fi
  rm -rf /usr/local/lib/nodejs && mkdir -p /usr/local/lib/nodejs
  tar -xJf node.tar.xz -C /usr/local/lib/nodejs --strip-components=1
  ln -sf /usr/local/lib/nodejs/bin/node /usr/local/bin/node
  ln -sf /usr/local/lib/nodejs/bin/npm /usr/local/bin/npm
  NODE_BIN="/usr/local/lib/nodejs/bin/node"
fi
echo "node $("$NODE_BIN" -v)（$NODE_BIN）"

echo "==> [3/6] 安装 .NET 9 运行时（TShock 需要）"
if ! command -v dotnet >/dev/null 2>&1 || ! dotnet --list-runtimes 2>/dev/null | grep -q "Microsoft.NETCore.App 9\."; then
  # dotnet-install.sh 是微软官方脚本，本身会校验下载的运行时包；脚本无固定校验和可钉
  curl -fsSL --retry 3 https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh
  bash /tmp/dotnet-install.sh --runtime dotnet --channel 9.0 --install-dir /usr/share/dotnet
  ln -sf /usr/share/dotnet/dotnet /usr/local/bin/dotnet
fi
dotnet --list-runtimes | grep "Microsoft.NETCore.App 9\." | head -1

echo "==> [4/6] 安装 TShock Linux 服务端 → $TSHOCK_DIR"
if [ ! -f "$TSHOCK_DIR/TShock.Server" ]; then
  mkdir -p "$TSHOCK_DIR"
  curl -fL --retry 3 -o /tmp/tshock.zip "$TSHOCK_URL"
  if [ -n "$TSHOCK_SHA256" ]; then
    echo "$TSHOCK_SHA256  /tmp/tshock.zip" | sha256sum -c - || { echo "TShock 校验和不匹配，已中止" >&2; exit 1; }
  else
    echo "提示：未设 TSHOCK_SHA256，TShock 包未做校验和验证（官方 Release 不提供校验和文件）。"
  fi
  rm -rf /tmp/tshock-unpack && mkdir -p /tmp/tshock-unpack
  unzip -q /tmp/tshock.zip -d /tmp/tshock-unpack
  TAR=$(find /tmp/tshock-unpack -name '*.tar' | head -1)
  if [ -n "$TAR" ]; then
    tar -xf "$TAR" -C "$TSHOCK_DIR"
  else
    cp -a /tmp/tshock-unpack/. "$TSHOCK_DIR"/
  fi
  echo "TShock 已解包到 $TSHOCK_DIR"
fi

echo "==> [5/6] 安装面板 → $PANEL_DIR（保留已有配置与数据）"
# 专用运行用户：面板和它拉起的游戏服都以这个用户跑，不用 root。
# 自动放行端口走受限助手（scripts/tshock-panel-fw + sudoers），见 README「自动放行端口」。
if ! id "$PANEL_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$PANEL_DIR" --shell /usr/sbin/nologin "$PANEL_USER"
  echo "已建专用用户 $PANEL_USER"
fi
mkdir -p "$PANEL_DIR" "$PANEL_DIR/config" "$PANEL_DIR/scripts" "$PANEL_DIR/data"
cd "$SRC_DIR"
# 只覆盖程序文件；config.json、data/、panel-password.txt 不在这里动，重跑不丢数据
cp -a server.js lib public package.json config.example.json README.md LICENSE .gitignore "$PANEL_DIR"/
mkdir -p "$PANEL_DIR/docs/screenshots"
cp -a docs/BUILD.md docs/CHANGELOG.md docs/README-LINUX.md docs/design-review-checklist.md docs/release-checklist.md docs/visual-brief.md "$PANEL_DIR"/docs/ 2>/dev/null || true
cp -a docs/screenshots/*.png "$PANEL_DIR"/docs/screenshots/ 2>/dev/null || true
cp -a config/config.linux.example.json "$PANEL_DIR"/config/ 2>/dev/null || true
cp -a scripts/start-linux.sh scripts/build-linux.sh scripts/deploy-linux.sh scripts/tshock-panel-fw "$PANEL_DIR"/scripts/ 2>/dev/null || true
cp -a config/Caddyfile.example "$PANEL_DIR"/config/ 2>/dev/null || true
cp -a docs/README-LINUX.md "$PANEL_DIR"/docs/ 2>/dev/null || true
cp -a scripts/start-linux.sh "$PANEL_DIR"/start-linux.sh 2>/dev/null || true
chmod +x "$PANEL_DIR"/scripts/*.sh "$PANEL_DIR"/start-linux.sh 2>/dev/null || true
chmod +x "$PANEL_DIR"/scripts/tshock-panel-fw 2>/dev/null || true

if [ -f "$PANEL_DIR/config.json" ]; then
  echo "沿用已有 config.json 与 data/（重跑不覆盖）"
else
  # 密码在 python 里生成并直接落盘：不经 argv（ps 看得到）、不 echo 到终端/日志
  python3 - "$PANEL_DIR" "$TSHOCK_DIR" <<'PY'
import json, os, secrets, sys
d, t = sys.argv[1], sys.argv[2]
pw = secrets.token_urlsafe(18)
c = json.load(open(d + '/config/config.linux.example.json', encoding='utf-8'))
c['panelPassword'] = pw
c['panelPasswordSet'] = True
c['panelPasswordEnabled'] = True
c['panelHost'] = '127.0.0.1'
c['tshock']['dir'] = t
c['paths']['worlds'] = t + '/Worlds'
c['paths']['plugins'] = t + '/ServerPlugins'
with open(d + '/config.json', 'w', encoding='utf-8') as f:
    json.dump(c, f, ensure_ascii=False, indent=2)
os.chmod(d + '/config.json', 0o600)
with open(d + '/panel-password.txt', 'w') as f:
    f.write(pw + '\n')
os.chmod(d + '/panel-password.txt', 0o600)
PY
fi
chmod 600 "$PANEL_DIR/config.json" 2>/dev/null || true
chmod 600 "$PANEL_DIR/panel-password.txt" 2>/dev/null || true

# TShock 的 REST API 默认是关的，面板要靠它，这里直接打开
python3 - "$TSHOCK_DIR" <<'PY'
import json, os, sys
d = sys.argv[1]; p = os.path.join(d, 'tshock', 'config.json')
if os.path.exists(p):
    c = json.load(open(p, encoding='utf-8-sig'))
    c.setdefault('Settings', {})['RestApiEnabled'] = True
    json.dump(c, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print('已开启 TShock REST API（7878）')
PY

chown -R "$PANEL_USER:$PANEL_USER" "$PANEL_DIR" "$TSHOCK_DIR"

cat > /etc/systemd/system/tshock-panel.service <<EOF
[Unit]
Description=Terraria Server Console (TShock panel)
After=network.target

[Service]
Type=simple
User=$PANEL_USER
Group=$PANEL_USER
WorkingDirectory=$PANEL_DIR
ExecStart=$NODE_BIN server.js --port 8791
Restart=always
RestartSec=3
# 注意：不能加 NoNewPrivileges，自动放行端口的 sudo 受限助手会被它挡掉
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=$PANEL_DIR $TSHOCK_DIR

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable tshock-panel
systemctl restart tshock-panel

echo "==> [6/6] 反向代理 + HTTPS"
if [ -n "$DOMAIN" ]; then
  if ! command -v caddy >/dev/null 2>&1; then
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -y && apt-get install -y caddy
  fi
  cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
    reverse_proxy 127.0.0.1:8791
}
EOF
  systemctl reload caddy || systemctl restart caddy
  echo "HTTPS 已配置：https://$DOMAIN"
else
  echo "未指定域名，跳过 Caddy（面板只监听本机 8791）。"
  echo "想开 HTTPS 就再跑一次：sudo bash $0 你的域名"
fi

echo
echo "=============================================="
echo " 部署完成"
echo " 面板本机地址 : http://127.0.0.1:8791"
[ -n "$DOMAIN" ] && echo " 面板外网地址 : https://$DOMAIN"
echo " 面板密码     : 见 $PANEL_DIR/panel-password.txt（权限 600；重跑部署沿用原 config.json 里的密码）"
echo " 运行用户     : $PANEL_USER（非 root）"
echo " TShock 目录  : $TSHOCK_DIR"
echo " 安全组放行   : 22 / 80 / 443（HTTPS 时）/ 7777（游戏端口）/ 7778（原版服）"
echo " 注意         : 8791 不要在安全组放行，公网只走 443 反代"
echo " 首次进游戏   : 进服后按控制台提示输入 /setup <认证码> 拿服主权限"
echo "=============================================="
