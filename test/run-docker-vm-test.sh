#!/usr/bin/env bash
# 容器化「双机」端到端测试：
#   dd-client 容器 = 模拟的豆包客户机（只跑 Chromium + 模拟豆包页面）
#   dd-daemon 容器 = 外挂机（守护进程 + 本地 API + 自动化引擎）
# 两台"机器"只通过 Docker 用户网络互通，验证跨机 CDP 注入、面板、免打扰、主题、账号、自动化、审计。
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="doubao-daddy-test:v1"
NET="dd-net"

cleanup() {
  docker rm -f dd-daemon dd-client >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "==> 构建测试镜像（Node 22 + Chromium）"
docker build -f "$DIR/Dockerfile.test" -t "$IMAGE" "$DIR"

cleanup
docker network create --subnet 172.28.0.0/16 "$NET" >/dev/null

echo "==> 启动外挂机容器 dd-daemon"
docker run -d --name dd-daemon --hostname daemon --network "$NET" \
  -v "$DIR":/app -w /app \
  -e DOUBAO_DADDY_HOME=/tmp/dd-docker-home \
  -e DD_CDP_HOST=client \
  "$IMAGE" node test/docker-daemon.js >/dev/null

# 等外挂机容器里的模拟页面服务就绪，再启动客户机，避免 Chromium 首次加载落空
for i in $(seq 1 40); do
  docker logs dd-daemon 2>&1 | grep -q "模拟页面服务已启动" && break
  sleep 0.5
done

echo "==> 启动客户机容器 dd-client（Chromium 打开外挂机提供的模拟豆包页面）"
docker run -d --name dd-client --hostname client --network "$NET" \
  -v "$DIR":/app -w /app \
  "$IMAGE" sh -c 'node /app/test/client-proxy.js 9222 9223 & node /app/test/client-serve.js 8081 & sleep 0.6; exec chromium --headless=new --no-sandbox --disable-gpu --disable-dev-shm-usage --window-size=1280,900 --remote-debugging-port=9223 --user-data-dir=/tmp/prof http://127.0.0.1:8081/mock-doubao.html' >/dev/null

echo "==> 等待外挂机测试结果…"
STATUS="running"
for i in $(seq 1 120); do
  STATUS="$(docker inspect -f '{{.State.Status}}' dd-daemon 2>/dev/null || echo gone)"
  [ "$STATUS" != "running" ] && break
  sleep 1
done

echo "----- dd-daemon 日志 -----"
docker logs dd-daemon 2>&1 || true
echo "--------------------------"

CODE="$(docker inspect -f '{{.State.ExitCode}}' dd-daemon 2>/dev/null || echo 99)"
if [ "$STATUS" = "running" ] || [ "$CODE" != "0" ]; then
  echo "✗ 容器化双机测试失败（status=$STATUS exit=$CODE）"
  echo "----- dd-client 日志（末尾）-----"
  docker logs dd-client 2>&1 | tail -20 || true
  exit 1
fi
echo "✓ 容器化双机测试通过"
