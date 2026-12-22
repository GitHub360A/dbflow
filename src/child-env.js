'use strict';
/**
 * 拉起子进程时的环境清洗（v1.10.3）。
 *
 * 背景：宿主环境里若带有 NODE_OPTIONS 注入 shim 或 ELECTRON_RUN_AS_NODE=1，
 * 从无控制台的守护/看门狗里 spawn 出的 node 子进程会静默退出（曾导致看门狗连续 3 次拉起失败）。
 * 统一在这里剔除这些注入项，看门狗与守护拉起子进程前都经过本函数。
 */
const BLOCK_PREFIXES = ['NODE_OPTIONS=', 'ELECTRON_RUN_AS_NODE=', 'NODE_INSPECT', 'NODE_REPL_'];

function isBlocked(name) {
  const up = String(name || '').toUpperCase();
  return BLOCK_PREFIXES.some(function (k) { return up.indexOf(k) === 0; });
}

/** 返回可直接传给 child_process.spawn 的 env 对象；extra 覆盖同名键。 */
function cleanChildEnv(extra, env) {
  const src = env || process.env;
  const out = {};
  Object.keys(src).forEach(function (k) {
    if (!isBlocked(k + '=')) out[k] = src[k];
  });
  Object.keys(extra || {}).forEach(function (k) {
    if (!isBlocked(k + '=')) out[k] = extra[k];
  });
  return out;
}

module.exports = { cleanChildEnv, isBlocked, BLOCK_PREFIXES };
