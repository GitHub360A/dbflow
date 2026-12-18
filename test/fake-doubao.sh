#!/usr/bin/env bash
# 测试用「假豆包客户端」：模拟豆包是被豆包Daddy带调试端口拉起的。
# 被 start 以 --remote-debugging-port=<port> 调用时，拉起 chromium 打开模拟豆包页面。
# 不带该参数时常驻（模拟用户已手动打开的旧实例，无调试端口）。
set -u

PORT="${DOUBAO_DADDY_FAKE_PAGE_PORT:-9461}"
PROFILE="${DOUBAO_DADDY_FAKE_PROFILE:-/tmp/doubao-daddy-fake-profile}"

DEBUG_PORT=""
for a in "$@"; do
  case "$a" in
    --remote-debugging-port=*) DEBUG_PORT="${a#--remote-debugging-port=}" ;;
  esac
done

if [ -n "$DEBUG_PORT" ]; then
  exec chromium --headless=new --no-sandbox --disable-gpu --disable-dev-shm-usage \
    --window-size=1280,900 \
    --remote-debugging-port="$DEBUG_PORT" \
    --user-data-dir="$PROFILE" \
    "http://127.0.0.1:${PORT}/mock-doubao.html"
else
  # 旧实例：常驻、无调试端口
  while true; do sleep 3600; done
fi
