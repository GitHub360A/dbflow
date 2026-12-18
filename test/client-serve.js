'use strict';

/**
 * 客户机容器里的静态页服务：把模拟豆包页面放在「本地回环」上提供，避免 Chromium 首次导航跨容器。
 * 页面上的面板 / 自动化操作仍会跨容器访问外挂机的本地 API，从而真实验证跨机链路。
 * 用法：node client-serve.js [port]
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const port = Number(process.argv[2] || 8081);
const file = path.resolve(__dirname, 'mock-doubao.html');

http.createServer(function (req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(fs.readFileSync(file));
}).listen(port, '0.0.0.0', function () {
  console.log('[client-serve] http://127.0.0.1:' + port + '/mock-doubao.html');
});
