#!/usr/bin/env bash
# 打 Linux 发布包：dist/ServerConsole-Linux-<版本>.tar.gz
#
# 包里有：面板源码 + 前端 + 启动脚本 + 示例配置。
# 不含：Node 运行时（Linux 各发行版自带包管理，没必要塞）、data/、config.json、TShock 服务端本体。
#
#   ./build-linux.sh

set -euo pipefail
cd "$(dirname "$0")"

VER="$(node -p "require('./package.json').version" 2>/dev/null || echo 0.0.0)"
OUT="dist/ServerConsole-Linux-${VER}.tar.gz"
SRC="ServerConsole-Linux-${VER}"

mkdir -p dist
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$STAGE/$SRC"
# 注意：bin/winpty 是 Windows 专用的伪终端组件，Linux 包不带
for item in server.js package.json README.md README-LINUX.md LICENSE config.example.json config.linux.example.json \
            start-linux.sh build-linux.sh deploy-linux.sh Caddyfile.example lib public docs; do
  [ -e "$item" ] && cp -r "$item" "$STAGE/$SRC/"
done
# 本地数据、配置、旧打包产物一律不进包
rm -rf "$STAGE/$SRC"/data "$STAGE/$SRC"/config.json "$STAGE/$SRC"/dist

chmod +x "$STAGE/$SRC"/*.sh

( cd "$STAGE" && tar -czf "$OLDPWD/$OUT" "$SRC" )
SIZE="$(du -h "$OUT" | cut -f1)"
echo "打包完成：$OUT（$SIZE）"
