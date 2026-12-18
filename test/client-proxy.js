'use strict';

/**
 * 客户机容器里的 TCP 转发：0.0.0.0:<listen> → 127.0.0.1:<target>。
 * 原因：Chromium 的 --remote-debugging-port 只绑定回环地址（--remote-debugging-address 在新版被忽略），
 * 为了模拟「外挂机跨网络连调试端口」，在客户机里把调试端口转发到容器网卡上。
 * 用法：node client-proxy.js 9222 9223
 */

const net = require('net');

const listenPort = Number(process.argv[2] || 9222);
const targetPort = Number(process.argv[3] || 9223);

net.createServer(function (socket) {
  const upstream = net.connect(targetPort, '127.0.0.1');
  socket.pipe(upstream);
  upstream.pipe(socket);
  const kill = function () { try { socket.destroy(); } catch (e) {} try { upstream.destroy(); } catch (e) {} };
  socket.on('error', kill);
  upstream.on('error', kill);
}).listen(listenPort, '0.0.0.0', function () {
  console.log('[client-proxy] listen 0.0.0.0:' + listenPort + ' -> 127.0.0.1:' + targetPort);
});
