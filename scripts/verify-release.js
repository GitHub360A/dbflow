#!/usr/bin/env node
'use strict';

/**
 * 校验当前（或指定）版本发布包：SHA256SUMS + Ed25519 detached 签名 + 本地公钥。
 * 用法：node scripts/verify-release.js [版本号]
 */

const path = require('path');
const rv = require('../src/release-verify');

function main() {
  const baseDir = process.env.DBFLOW_RELEASE_BASE ? path.resolve(process.env.DBFLOW_RELEASE_BASE) : path.resolve(__dirname, '..');
  const version = process.argv[2] || require('../package.json').version;
  const r = rv.verifyRelease({ baseDir: baseDir, version: version });
  for (const c of r.checks) {
    console.log((c.ok ? '  ✓ ' : '  ✗ ') + c.name + (c.detail ? ' — ' + c.detail : ''));
  }
  if (!r.ok) {
    console.error('✗ 发布物校验失败：' + r.error);
    process.exit(1);
  }
  console.log('✓ v' + version + ' 发布物校验通过（SHA-256 + Ed25519）');
}

if (require.main === module) main();
module.exports = { main };
