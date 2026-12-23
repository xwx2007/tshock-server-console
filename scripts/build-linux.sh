#!/usr/bin/env bash
# 打 Linux 发布包：dist/ServerConsole-Linux-<版本>.tar.gz
#
# 包里有：面板源码 + 前端 + 启动脚本 + 示例配置。
# 不含：Node 运行时（Linux 各发行版自带包管理，没必要塞）、data/、config.json、TShock 服务端本体。
#
# 打包是逐文件/逐类白名单：只有下面列出的文件进包，个人运维脚本
# （scripts/world-name.js、dup-guard.js、geo-welcome.js 等）、docs/archive、
# 真配置/密码/密钥/存档/插件 dll 一律不进包；新加文件要进包先加进白名单。
#
#   bash scripts/build-linux.sh

set -euo pipefail
# 脚本在 scripts/ 里，退到上一层才是工程根
cd "$(dirname "$0")/.."

VER="$(node -p "require('./package.json').version" 2>/dev/null || echo 0.0.0)"
OUT="dist/ServerConsole-Linux-${VER}.tar.gz"
SRC="ServerConsole-Linux-${VER}"

mkdir -p dist
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
DEST="$STAGE/$SRC"
mkdir -p "$DEST/lib" "$DEST/public/data" "$DEST/scripts" "$DEST/config" "$DEST/docs/screenshots"

copy_file() { # copy_file <相对路径>
  if [ ! -f "$1" ]; then echo "打包失败：白名单文件不存在：$1" >&2; exit 1; fi
  mkdir -p "$DEST/$(dirname "$1")"
  cp -a "$1" "$DEST/$1"
}

# 根目录：逐文件
for f in server.js package.json README.md CHANGELOG.md LICENSE config.example.json .gitignore; do
  copy_file "$f"
done

# lib：只收 .js 源码（密钥/数据文件混不进来）
for f in lib/*.js; do copy_file "$f"; done

# public：只收前端静态文件（html/css/js），data 只收 .js
for f in public/*.html public/*.css public/*.js public/data/*.js public/robots.txt public/.well-known/security.txt; do
  [ -e "$f" ] && copy_file "$f"
done

# scripts：逐文件白名单（个人运维脚本不在名单里，永远不进包）
for f in scripts/build-linux.sh scripts/deploy-linux.sh scripts/start-linux.sh \
         scripts/smoke-test.js scripts/check-syntax.js scripts/check-i18n.js scripts/ssh-askpass.js \
         scripts/tshock-panel-fw; do
  copy_file "$f"
done

# config：只收示例
for f in config/config.linux.example.json config/Caddyfile.example; do
  copy_file "$f"
done

# docs：逐文件白名单 + 截图（docs/archive 是个人归档，不进包）
for f in docs/BUILD.md docs/CHANGELOG.md docs/README-LINUX.md \
         docs/design-review-checklist.md docs/release-checklist.md docs/visual-brief.md docs/password-storage-plan.md; do
  [ -e "$f" ] && copy_file "$f"
done
for f in docs/screenshots/*.png; do
  [ -e "$f" ] && copy_file "$f"
done

# 兜底自检：包里若出现个人/敏感文件直接失败，不许带病出包
BAD="$(find "$DEST" \( -name 'config.json' -o -name 'config.local.json' \
  -o -name 'config.json.bak*' -o -name 'panel-password.txt' \
  -o -name '*.pem' -o -name '*.key' -o -name '.env*' -o -name '*.credentials.*' \
  -o -name '*.dll' -o -name '*.wld' -o -name '*.plr' -o -name '*.sqlite*' \
  -o -name 'world-name.js' -o -name 'dup-guard.js' -o -name 'geo-welcome.js' \
  -o -path '*/docs/archive/*' -o -path '*/ServerPlugins/*' \) -print | head -20)"
if [ -n "$BAD" ]; then
  echo "打包自检失败：包内有不该进包的文件：" >&2
  echo "$BAD" >&2
  exit 1
fi
# 示例配置必须是空密码 + 未设置状态，防占位密码随包分发
node -e "
const fs = require('fs');
for (const f of process.argv.slice(1)) {
  const c = JSON.parse(fs.readFileSync(f, 'utf8'));
  if ((c.panelPassword && c.panelPassword !== '') || (c.panelPasswordHash && c.panelPasswordHash !== null) || c.panelPasswordSet !== false) {
    console.error('打包自检失败：' + f + ' 的 panelPassword/panelPasswordHash 必须为空且 panelPasswordSet=false');
    process.exit(1);
  }
}" "$DEST/config.example.json" "$DEST/config/config.linux.example.json"

chmod +x "$DEST"/scripts/*.sh "$DEST/scripts/tshock-panel-fw"

# 包根给一个薄壳，解压后直接 ./start.sh 就能起，不用记 scripts/ 这层
cat > "$DEST/start.sh" <<'EOS'
#!/usr/bin/env bash
exec "$(dirname "$0")/scripts/start-linux.sh" "$@"
EOS
chmod +x "$DEST/start.sh"

( cd "$STAGE" && tar -czf "$OLDPWD/$OUT" "$SRC" )
SIZE="$(du -h "$OUT" | cut -f1)"
echo "打包完成：$OUT（$SIZE）"
