#!/usr/bin/env bash
# 豆Flow 一条命令发版构建（v1.10）：
#   版本校验 → 打包绿色版 → zip 完整性与包内版本核对 → SHA-256 → 追加 release/SHA256SUMS
# 用法：bash scripts/release-build.sh
# 之后照发版模板更新文档/站点/提交/Release（见 .workbuddy/HANDOVER.md 第 3 节）。
set -uo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$DIR"

node scripts/version.js check || exit 1
node scripts/check-templates.js || exit 1
VERSION="$(node -e "process.stdout.write(require('./package.json').version)")"
OUT="release/DBFlow-Portable-${VERSION}.zip"

echo "==> 构建 v${VERSION}"
DBFLOW_GO="${DBFLOW_GO:-go}" bash scripts/build-win-portable.sh
rc=$?
if [ ! -s "$OUT" ]; then
  echo "错误：未生成 $OUT（build 退出码 $rc）" >&2
  exit 1
fi
if [ "$rc" -ne 0 ]; then
  echo "提示：build 退出码 $rc（末尾 safe-delete 为已知提示，不影响产物），继续校验"
fi

unzip -t "$OUT" >/dev/null || { echo "错误：zip 完整性校验失败" >&2; exit 1; }
INNER="$(unzip -p "$OUT" scripts/package.json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(String(JSON.parse(s).version))}catch(e){process.stdout.write('?')}})")"
[ "$INNER" = "$VERSION" ] || { echo "错误：包内 package.json 版本 $INNER ≠ $VERSION" >&2; exit 1; }
INJ="$(unzip -p "$OUT" scripts/src/inject.js | grep -m1 -oE "const VERSION = '[^']+'" || true)"
echo "==> 包内版本: package.json=$INNER / $INJ"

# SHA-256（优先 node 内置，跨平台；sha256sum 仅作回退）
SHA="$(node -e "const c=require('crypto'),f=require('fs');process.stdout.write(c.createHash('sha256').update(f.readFileSync(process.argv[1])).digest('hex'))" "$OUT")"
SIZE="$(node -e "process.stdout.write(String(require('fs').statSync(process.argv[1]).size))" "$OUT")"
echo "==> 产物: $OUT"
echo "    大小: $SIZE 字节"
echo "    SHA-256: $SHA"

SUMS="release/SHA256SUMS"
if [ -f "$SUMS" ] && grep -q "DBFlow-Portable-${VERSION}.zip" "$SUMS"; then
  OLD="$(grep "DBFlow-Portable-${VERSION}.zip" "$SUMS" | awk '{print $1}')"
  if [ "$OLD" != "$SHA" ]; then
    echo "错误：SHA256SUMS 中已有 ${VERSION} 行但 SHA 不一致（旧 $OLD / 新 $SHA），请人工核对后手动处理" >&2
    exit 1
  fi
  echo "==> SHA256SUMS 已有本版行且一致"
else
  printf '%s  DBFlow-Portable-%s.zip\n' "$SHA" "$VERSION" >> "$SUMS"
  echo "==> 已追加到 $SUMS"
fi
# v2.1.0：Ed25519 detached 签名 + 三合一校验（SHA256SUMS / 签名 / 文件摘要）
node scripts/sign-release.js "$VERSION" || exit 1
node scripts/verify-release.js "$VERSION" || exit 1
echo "==> 完成。下一步：文档 / 站点本机 / 提交 / tag / GitHub Release"
