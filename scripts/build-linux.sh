#!/usr/bin/env bash
# 打 Linux 发布包：dist/ServerConsole-Linux-<版本>.tar.gz
#
# 包里有：面板源码 + 前端 + 启动脚本 + 示例配置。
# 不含：Node 运行时（Linux 各发行版自带包管理，没必要塞）、data/、config.json、TShock 服务端本体。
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

mkdir -p "$STAGE/$SRC"
# 注意：bin/winpty 是 Windows 专用的伪终端组件，Linux 包不带
# 包里的目录结构和仓库保持一致（脚本在 scripts/、示例配置在 config/），解压后照 README 走就行
for item in server.js package.json README.md LICENSE config.example.json lib public docs scripts config; do
  [ -e "$item" ] && cp -r "$item" "$STAGE/$SRC/"
done
# 本地数据、配置、旧打包产物一律不进包
rm -rf "$STAGE/$SRC"/data "$STAGE/$SRC"/config.json "$STAGE/$SRC"/dist "$STAGE/$SRC"/docs/archive
# Windows 专用脚本也别带进 Linux 包
rm -f "$STAGE/$SRC"/scripts/build.ps1 "$STAGE/$SRC"/scripts/start-demo.bat

chmod +x "$STAGE/$SRC"/scripts/*.sh

# 包根给一个薄壳，解压后直接 ./start.sh 就能起，不用记 scripts/ 这层
cat > "$STAGE/$SRC/start.sh" <<'EOS'
#!/usr/bin/env bash
exec "$(dirname "$0")/scripts/start-linux.sh" "$@"
EOS
chmod +x "$STAGE/$SRC/start.sh"

( cd "$STAGE" && tar -czf "$OLDPWD/$OUT" "$SRC" )
SIZE="$(du -h "$OUT" | cut -f1)"
echo "打包完成：$OUT（$SIZE）"
