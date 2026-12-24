#!/usr/bin/env bash
# 豆Flow 绿色版（Windows 便携包）构建脚本
#
# 产物：release/DBFlow-Portable-<VERSION>.zip
# 结构（对齐 WorkDaddy 便携版，解压即用、无需安装）：
#   Start-DBFlow.cmd
#   Stop-DBFlow.cmd
#   Enable-DBFlow-Companion.cmd       （启用「豆包启动即拉起豆Flow」用户级伴随自启，立即生效）
#   Disable-DBFlow-Companion.cmd
#   DBFlow-Companion.vbs              （用户会话级循环看护模板）
#   Set-Doubao-Debug-Shortcut.cmd/.vbs（桌面豆包快捷方式可逆接入 Launch-Doubao.vbs）
#   Launch-Doubao.vbs                 （桌面豆包入口：先起豆Flow 本地服务，再带 9222 起豆包，绝不关进程）
#   Check-Doubao-Adapt.cmd            （豆包升级后只读适配自检，输出报告与建议）
#   DBFlow.portable          （便携标记）
#   DBFlowLauncher.exe       （Go 原生 GUI 启动器，无控制台窗口）
#   scripts/
#     bin/ src/ package.json
#     runtime/node/dbflow-runtime.exe (+ LICENSE)   内置 Node 22 运行时（独立进程名，避免被批量清理 node.exe 误杀）
#
# 数据目录：%APPDATA%\DBFlow（换包/删包不丢账号）
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$DIR"

PYTHON_BIN="${DBFLOW_PYTHON:-}"
if [ -z "$PYTHON_BIN" ]; then
  for c in python3 python; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys, zipfile' >/dev/null 2>&1; then
      PYTHON_BIN="$c"
      break
    fi
  done
fi
[ -n "$PYTHON_BIN" ] || { echo "错误：缺少可用 Python 3" >&2; exit 2; }

VERSION="$("$PYTHON_BIN" -c 'import json; print(json.load(open("package.json", encoding="utf-8"))["version"])')"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "错误：package.json 版本号不合法: $VERSION" >&2; exit 2; }

NODE_VERSION="${DBFLOW_NODE_VERSION:-22.23.1}"
NODE_ZIP="node-v${NODE_VERSION}-win-x64.zip"
# 与 WorkDaddy 发布策略一致：npmmirror 优先，失败回退 nodejs.org
NODE_URL="${DBFLOW_NODE_URL:-https://npmmirror.com/mirrors/node/v${NODE_VERSION}/${NODE_ZIP}}"
NODE_URL_FALLBACK="https://nodejs.org/dist/v${NODE_VERSION}/${NODE_ZIP}"
# 可从 https://npmmirror.com/mirrors/node/v<ver>/SHASUMS256.txt 核对
EXPECTED_SHA="${DBFLOW_NODE_SHA256:-7df0bc9375723f4a86b3aa1b7cc73342423d9677a8df4538aca31a049e309c29}"

GO_BIN="${DBFLOW_GO:-go}"
command -v "$GO_BIN" >/dev/null 2>&1 || { echo "错误：缺少 Go 1.21+（可设置 DBFLOW_GO）" >&2; exit 2; }

OUT="$DIR/release/DBFlow-Portable-${VERSION}.zip"
CACHE="$DIR/release/.cache"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$CACHE" "$DIR/release"

# 1) 原生启动器（Windows GUI 子系统，双击无黑框）
echo "==> 编译 DBFlowLauncher.exe"
(cd scripts/windows-native && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 "$GO_BIN" build -trimpath -ldflags '-s -w -H=windowsgui' -o "$WORK/DBFlowLauncher.exe" .)
test -s "$WORK/DBFlowLauncher.exe"

# 2) Node 运行时（只缓存压缩包；校验 SHA-256）
NODE_CACHE="$CACHE/$NODE_ZIP"
if [ ! -f "$NODE_CACHE" ]; then
  echo "==> 下载 Node.js v${NODE_VERSION} Windows x64 运行时"
  curl -fsSL --retry 3 --retry-delay 2 --max-time 180 "$NODE_URL" -o "$NODE_CACHE.tmp" \
    || curl -fsSL --retry 3 --retry-delay 2 --max-time 180 "$NODE_URL_FALLBACK" -o "$NODE_CACHE.tmp"
  mv "$NODE_CACHE.tmp" "$NODE_CACHE"
fi
if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_SHA="$(sha256sum "$NODE_CACHE" | awk '{print $1}')"
else
  ACTUAL_SHA="$(shasum -a 256 "$NODE_CACHE" | awk '{print $1}')"
fi
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "错误：Node 运行时 SHA-256 不匹配（期望 $EXPECTED_SHA，实际 $ACTUAL_SHA）" >&2
  exit 2
fi
echo "==> Node 运行时校验通过"

# 3) staging
STAGE="$WORK/stage"
mkdir -p "$STAGE/scripts/runtime/node" "$STAGE/scripts/bin" "$STAGE/scripts/src"
cp scripts/Start-DBFlow.cmd "$STAGE/Start-DBFlow.cmd"
cp scripts/Stop-DBFlow.cmd "$STAGE/Stop-DBFlow.cmd"
cp scripts/Enable-DBFlow-Companion.cmd "$STAGE/Enable-DBFlow-Companion.cmd"
cp scripts/Disable-DBFlow-Companion.cmd "$STAGE/Disable-DBFlow-Companion.cmd"
cp scripts/DBFlow-Companion.vbs "$STAGE/DBFlow-Companion.vbs"
cp scripts/Set-Doubao-Debug-Shortcut.cmd "$STAGE/Set-Doubao-Debug-Shortcut.cmd"
cp scripts/Set-Doubao-Debug-Shortcut.vbs "$STAGE/Set-Doubao-Debug-Shortcut.vbs"
cp scripts/Launch-Doubao.vbs "$STAGE/Launch-Doubao.vbs"
cp scripts/Check-Doubao-Adapt.cmd "$STAGE/Check-Doubao-Adapt.cmd"
printf 'portable\n' > "$STAGE/DBFlow.portable"
cp "$WORK/DBFlowLauncher.exe" "$STAGE/DBFlowLauncher.exe"
cp LICENSE "$STAGE/LICENSE"
cp bin/dbflow.js "$STAGE/scripts/bin/dbflow.js"
# 拷贝运行时代码；inject.template.js 只用于本地构建（运行时只需要拼接产物 src/inject.js），不随包分发
for _f in src/*.js; do
  case "$_f" in *inject.template.js) continue;; esac
  cp "$_f" "$STAGE/scripts/src/"
done
cp package.json "$STAGE/scripts/package.json"
# 手动指定豆包路径的示例（找不到豆包时，用户把它复制为 doubao-app.txt 并填入真实路径）
cat > "$STAGE/scripts/doubao-app.txt.example" <<'EOF'
# If DBFlow cannot find Doubao, copy this file to 'doubao-app.txt'
# and paste the full path to Doubao.exe on one line, then remove the leading #.
# Example (newer Doubao builds):
# C:\Users\admin\AppData\Local\Doubao\Application\app\Doubao.exe
# Find it: Task Manager -> Doubao process -> Right click -> Open file location
EOF

"$PYTHON_BIN" - "$CACHE/$NODE_ZIP" "$STAGE/scripts/runtime/node" <<'PY'
import os, sys, zipfile
archive_path, dest = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(archive_path) as z:
    names = z.namelist()
    root = next((n.split('/')[0] for n in names if n.endswith('/node.exe')), None)
    if not root:
        raise SystemExit('Node.js archive missing node.exe')
    os.makedirs(dest, exist_ok=True)
    for src, out in ((root + '/node.exe', 'dbflow-runtime.exe'), (root + '/LICENSE', 'LICENSE')):
        info = z.getinfo(src)
        if info.file_size <= 0:
            raise SystemExit('empty entry: ' + src)
        with z.open(info) as fi, open(os.path.join(dest, out), 'wb') as fo:
            fo.write(fi.read())
PY
test -s "$STAGE/scripts/runtime/node/dbflow-runtime.exe"
test -s "$STAGE/scripts/runtime/node/LICENSE"

# 4) .cmd 统一 CRLF；检查 ASCII 路径（Windows 解压不乱码）
"$PYTHON_BIN" - "$STAGE" <<'PY'
import os, sys
stage = sys.argv[1]
for root, _, files in os.walk(stage):
    for name in files:
        if name.lower().endswith('.cmd'):
            p = os.path.join(root, name)
            text = open(p, 'rb').read().decode('utf-8-sig').replace('\r\n', '\n').replace('\r', '\n')
            open(p, 'wb').write(text.replace('\n', '\r\n').encode('utf-8'))
PY
NON_ASCII="$(find "$STAGE" | LC_ALL=C grep '[^ -~]' || true)"
if [ -n "$NON_ASCII" ]; then
  echo "错误：发布包包含非 ASCII 路径：" >&2
  printf '%s\n' "$NON_ASCII" | head -20 >&2
  exit 3
fi

# 5) 打包（python zipfile，路径稳定）
rm -f "$OUT"
"$PYTHON_BIN" - "$STAGE" "$OUT" <<'PY'
import os, sys, zipfile
stage, output = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for root, dirs, files in os.walk(stage):
        dirs.sort()
        files.sort()
        for d in dirs:
            full = os.path.join(root, d)
            z.write(full, os.path.relpath(full, stage).replace(os.sep, '/') + '/')
        for f in files:
            full = os.path.join(root, f)
            z.write(full, os.path.relpath(full, stage).replace(os.sep, '/'))
PY

echo "==> 完成: $OUT ($(ls -lh "$OUT" | awk '{print $5}'))"
"$PYTHON_BIN" - "$OUT" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    for i in z.infolist():
        print('  %10d  %s' % (i.file_size, i.filename))
PY
