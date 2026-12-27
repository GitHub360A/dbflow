#!/usr/bin/env node
'use strict';

/**
 * 为当前（或指定）版本发布包生成 Ed25519 detached 签名。
 * 私钥永远不入库：默认放本机 %APPDATA%\DBFlow\release-signing-key.pem（0600），
 * 可用 DBFLOW_RELEASE_KEY 指定其它本机路径；公钥与历史公钥入库供任何人校验。
 * 用法：node scripts/sign-release.js [版本号]
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const rv = require('../src/release-verify');

function defaultKeyPath() {
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'DBFlow', 'release-signing-key.pem');
  }
  return path.join(os.homedir(), '.dbflow', 'release-signing-key.pem');
}

function ensureKey(keyPath, baseDir) {
  if (!fs.existsSync(keyPath)) {
    const kp = crypto.generateKeyPairSync('ed25519');
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    fs.writeFileSync(keyPath, kp.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, encoding: 'utf8' });
    try { fs.chmodSync(keyPath, 0o600); } catch (e) { /* ignore */ }
    console.log('==> 已在本机生成签名私钥（绝不入库）: ' + keyPath);
  }
  const privPem = fs.readFileSync(keyPath, 'utf8');
  const pubPem = crypto.createPublicKey(privPem).export({ type: 'spki', format: 'pem' });
  const fp = rv.keyFingerprint(pubPem);
  const mainPub = rv.pubkeyPath(baseDir);
  const archived = path.join(rv.trustedKeysDir(baseDir), fp + '.pem');
  fs.mkdirSync(path.dirname(mainPub), { recursive: true });
  fs.mkdirSync(rv.trustedKeysDir(baseDir), { recursive: true });
  if (!fs.existsSync(mainPub) || fs.readFileSync(mainPub, 'utf8') !== pubPem) {
    fs.writeFileSync(mainPub, pubPem, 'utf8');
    console.log('==> 已更新当前公钥: ' + mainPub);
  }
  if (!fs.existsSync(archived)) fs.writeFileSync(archived, pubPem, 'utf8');
  return { privPem, pubPem, fp };
}

function main() {
  const baseDir = process.env.DBFLOW_RELEASE_BASE ? path.resolve(process.env.DBFLOW_RELEASE_BASE) : path.resolve(__dirname, '..');
  const version = process.argv[2] || require('../package.json').version;
  const zip = rv.zipPath(baseDir, version);
  if (!fs.existsSync(zip)) {
    console.error('错误：找不到发布包 ' + zip);
    process.exit(1);
  }
  // 先校验 SHA256SUMS 与包一致，避免签了不同步的包
  const sums = path.join(baseDir, 'release', 'SHA256SUMS');
  const zipBuf = fs.readFileSync(zip);
  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
  if (!fs.existsSync(sums)) {
    console.error('错误：找不到 ' + sums);
    process.exit(1);
  }
  const sum = rv.checkSumLine(fs.readFileSync(sums, 'utf8'), version, sha256);
  if (!sum.ok) {
    console.error('错误：SHA256SUMS 与发布包不一致：' + sum.reason);
    process.exit(1);
  }
  const key = ensureKey(process.env.DBFLOW_RELEASE_KEY || defaultKeyPath(), baseDir);
  const sigOut = rv.sigPath(baseDir, version);
  fs.writeFileSync(sigOut, rv.sigTextOf(zipBuf, key.privPem, key.pubPem), 'utf8');
  console.log('==> 签名完成: ' + sigOut);
  console.log('    版本: ' + version + ' / 大小: ' + zipBuf.length + ' 字节');
  console.log('    SHA-256: ' + sha256);
  console.log('    公钥指纹: ' + key.fp);
}

if (require.main === module) main();
module.exports = { defaultKeyPath, ensureKey, main };
