#!/usr/bin/env bash
# 泰拉瑞亚服务器控制台 · Linux 版一键部署（Ubuntu 22.04 / 24.04，云服务器通用）
#
# 用法：
#   sudo bash scripts/deploy-linux.sh                    # 只装面板 + TShock，面板监听 127.0.0.1:8791
#   sudo bash scripts/deploy-linux.sh panel.example.com  # 同时装 Caddy，自动申请 Let's Encrypt 证书并反代 HTTPS
#
# 做的事情：Node 22 → .NET 9 运行时 → TShock 6.2.1 Linux 服务端 → 面板 + systemd →（可选）Caddy
set -euo pipefail

DOMAIN="${1:-}"
PANEL_DIR="/opt/tshock-panel"
TSHOCK_DIR="/opt/tshock"
# 脚本在 scripts/ 里，工程根是上一级
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_VER="v22.23.2"
TSHOCK_URL="https://github.com/Pryaxis/TShock/releases/download/v6.2.1/TShock-6.2.1-for-Terraria-1.4.5.8-linux-x64-Release.zip"

if [ "$(id -u)" -ne 0 ]; then
  echo "请用 sudo 运行：sudo bash $0 ${DOMAIN}"
  exit 1
fi
export DEBIAN_FRONTEND=noninteractive

echo "==> [1/6] 安装基础依赖"
apt-get update -y
apt-get install -y curl unzip tar ca-certificates xz-utils gnupg python3

echo "==> [2/6] 安装 Node.js 22"
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -lt 18 ]; then
  cd /tmp
  curl -fL --retry 3 -o node.tar.xz "https://npmmirror.com/mirrors/node/${NODE_VER}/node-${NODE_VER}-linux-x64.tar.xz"
  rm -rf /usr/local/lib/nodejs && mkdir -p /usr/local/lib/nodejs
  tar -xJf node.tar.xz -C /usr/local/lib/nodejs --strip-components=1
  ln -sf /usr/local/lib/nodejs/bin/node /usr/local/bin/node
  ln -sf /usr/local/lib/nodejs/bin/npm /usr/local/bin/npm
fi
echo "node $(node -v)"

echo "==> [3/6] 安装 .NET 9 运行时（TShock 6.2.1 需要）"
if ! command -v dotnet >/dev/null 2>&1 || ! dotnet --list-runtimes 2>/dev/null | grep -q "Microsoft.NETCore.App 9\."; then
  curl -fsSL --retry 3 https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh
  bash /tmp/dotnet-install.sh --runtime dotnet --channel 9.0 --install-dir /usr/share/dotnet
  ln -sf /usr/share/dotnet/dotnet /usr/local/bin/dotnet
fi
dotnet --list-runtimes | grep "Microsoft.NETCore.App 9\." | head -1

echo "==> [4/6] 安装 TShock 6.2.1 Linux 服务端 → $TSHOCK_DIR"
if [ ! -f "$TSHOCK_DIR/TShock.Server" ]; then
  mkdir -p "$TSHOCK_DIR"
  curl -fL --retry 3 -o /tmp/tshock.zip "$TSHOCK_URL"
  rm -rf /tmp/tshock-unpack && mkdir -p /tmp/tshock-unpack
  unzip -q /tmp/tshock.zip -d /tmp/tshock-unpack
  TAR=$(find /tmp/tshock-unpack -name '*.tar' | head -1)
  tar -xf "$TAR" -C "$TSHOCK_DIR"
  echo "TShock 已解包到 $TSHOCK_DIR"
fi

echo "==> [5/6] 安装面板 → $PANEL_DIR"
SAVED_CONFIG=""
if [ -f "$PANEL_DIR/config.json" ]; then SAVED_CONFIG="$(mktemp)"; cp -a "$PANEL_DIR/config.json" "$SAVED_CONFIG"; fi
rm -rf "$PANEL_DIR" && mkdir -p "$PANEL_DIR"
cd "$SRC_DIR"
mkdir -p "$PANEL_DIR"/config "$PANEL_DIR"/scripts
cp -a server.js lib public docs package.json config.example.json "$PANEL_DIR"/
# 示例配置和 Linux 启动/打包脚本按新目录结构归位（config/、scripts/、docs/）
cp -a config/config.linux.example.json "$PANEL_DIR"/config/ 2>/dev/null || true
cp -a scripts/start-linux.sh scripts/build-linux.sh scripts/deploy-linux.sh "$PANEL_DIR"/scripts/ 2>/dev/null || true
cp -a config/Caddyfile.example "$PANEL_DIR"/config/ 2>/dev/null || true
cp -a docs/README-LINUX.md "$PANEL_DIR"/docs/ 2>/dev/null || true
# 老路径兼容：面板目录里直接放一份启动脚本，systemd / 手敲都按这个路径来
cp -a scripts/start-linux.sh "$PANEL_DIR"/start-linux.sh 2>/dev/null || true
chmod +x "$PANEL_DIR"/scripts/*.sh "$PANEL_DIR"/start-linux.sh 2>/dev/null || true
if [ -n "$SAVED_CONFIG" ]; then
  cp -a "$SAVED_CONFIG" "$PANEL_DIR/config.json"
else
  PW=$(python3 -c "import secrets;print(secrets.token_hex(4))")
  python3 - "$PANEL_DIR" "$PW" "$TSHOCK_DIR" <<'PY'
import json,sys
d,pw,t=sys.argv[1],sys.argv[2],sys.argv[3]
c=json.load(open(d+'/config/config.linux.example.json',encoding='utf-8'))
c['panelPassword']=pw
c['tshock']['dir']=t
c['paths']['worlds']=t+'/Worlds'
c['paths']['plugins']=t+'/ServerPlugins'
json.dump(c,open(d+'/config.json','w',encoding='utf-8'),ensure_ascii=False,indent=2)
open(d+'/panel-password.txt','w').write(pw+'\n')
PY
fi

# TShock 的 REST API 默认是关的，面板要靠它，这里直接打开
python3 - "$TSHOCK_DIR" <<'PY'
import json,os,sys
d=sys.argv[1]; p=os.path.join(d,'tshock','config.json')
if os.path.exists(p):
    c=json.load(open(p,encoding='utf-8-sig'))
    c.setdefault('Settings',{})['RestApiEnabled']=True
    json.dump(c,open(p,'w',encoding='utf-8'),ensure_ascii=False,indent=2)
    print('已开启 TShock REST API（7878）')
PY

cat > /etc/systemd/system/tshock-panel.service <<EOF
[Unit]
Description=Terraria Server Console (TShock panel)
After=network.target

[Service]
Type=simple
WorkingDirectory=$PANEL_DIR
ExecStart=/usr/local/bin/node server.js --port 8791
Restart=always
RestartSec=3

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
echo " 面板密码     : $(cat "$PANEL_DIR/panel-password.txt" 2>/dev/null || echo 沿用原 config.json 里的 panelPassword)"
echo " TShock 目录  : $TSHOCK_DIR"
echo " 安全组放行   : 22 / 80 / 443（HTTPS 时）/ 7777（游戏端口）/ 7778（原版服）"
echo " 首次进游戏   : 进服后按控制台提示输入 /setup <认证码> 拿服主权限"
echo "=============================================="
