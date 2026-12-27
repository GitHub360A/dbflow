'use strict';

/**
 * 发布物签名与校验和验证（零第三方依赖，纯 Node 内置 crypto Ed25519）：
 *   - release/DBFlow-Portable-<版本>.zip           发布包
 *   - release/SHA256SUMS                          历史逐版追加的 SHA-256 清单
 *   - release/DBFlow-Portable-<版本>.zip.sig       Ed25519 detached 签名（含 SHA 与密钥指纹）
 *   - release/DBFLOW-RELEASE-PUBKEY.pem           当前公钥
 *   - release/trusted-pubkeys/*.pem               历史公钥（换密钥后老版本仍可校验）
 *
 * 私钥永远不入库：默认保存在本机 %APPDATA%\DBFlow\release-signing-key.pem（0600）。
 * 签名算法与 minisign 同源（Ed25519），但无需外部程序或第三方运行时。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SIG_MAGIC = 'DBFLOW-SIG-V1';
const SIG_ALGO = 'ed25519';

function zipPath(baseDir, version) {
  return path.join(baseDir, 'release', 'DBFlow-Portable-' + version + '.zip');
}

function sigPath(baseDir, version) {
  return zipPath(baseDir, version) + '.sig';
}

function pubkeyPath(baseDir) {
  return path.join(baseDir, 'release', 'DBFLOW-RELEASE-PUBKEY.pem');
}

function trustedKeysDir(baseDir) {
  return path.join(baseDir, 'release', 'trusted-pubkeys');
}

/** 公钥 SPKI DER 的 SHA-256 前 16 位，用作密钥指纹 */
function keyFingerprint(pem) {
  const key = crypto.createPublicKey(String(pem));
  const der = key.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex').slice(0, 16);
}

function sigTextOf(zipBuf, privPem, pubPem) {
  const sha = crypto.createHash('sha256').update(zipBuf).digest('hex');
  const priv = crypto.createPrivateKey(String(privPem));
  const sig = crypto.sign(null, zipBuf, priv);
  return [
    SIG_MAGIC,
    'algorithm: ' + SIG_ALGO,
    'sha256: ' + sha,
    'keyfp: ' + keyFingerprint(pubPem),
    'signature: ' + sig.toString('base64'),
    ''
  ].join('\n');
}

function parseSig(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').trim().split('\n');
  if (lines[0] !== SIG_MAGIC) return { ok: false, reason: '签名头不匹配' };
  const fields = {};
  for (const line of lines.slice(1)) {
    const i = line.indexOf(': ');
    if (i < 0) continue;
    fields[line.slice(0, i)] = line.slice(i + 2).trim();
  }
  if (fields.algorithm !== SIG_ALGO) return { ok: false, reason: '不支持的签名算法' };
  if (!/^[a-f0-9]{64}$/.test(fields.sha256 || '')) return { ok: false, reason: '签名内 SHA-256 格式不合法' };
  if (!/^[a-f0-9]{16}$/.test(fields.keyfp || '')) return { ok: false, reason: '密钥指纹格式不合法' };
  let sig = null;
  try { sig = Buffer.from(fields.signature || '', 'base64'); } catch (e) { return { ok: false, reason: '签名 Base64 解析失败' }; }
  if (!sig || sig.length !== 64) return { ok: false, reason: 'Ed25519 签名长度不为 64 字节' };
  return { ok: true, sha256: fields.sha256, keyfp: fields.keyfp, signature: sig };
}

function checkSumLine(sumsText, version, sha256) {
  const re = new RegExp('^([a-f0-9]{64})\\s+\\*?DBFlow-Portable-' + version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.zip\\s*$', 'm');
  const m = re.exec(String(sumsText || ''));
  if (!m) return { ok: false, reason: 'SHA256SUMS 中缺少 v' + version + ' 行' };
  return { ok: m[1] === sha256, expected: m[1], actual: sha256 };
}

function candidatePubkeys(baseDir) {
  const out = [];
  const main = pubkeyPath(baseDir);
  if (fs.existsSync(main)) out.push({ name: path.basename(main), pem: fs.readFileSync(main, 'utf8') });
  const dir = trustedKeysDir(baseDir);
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).filter(function (x) { return /^[a-f0-9]{16}\.pem$/.test(x); }).sort()) {
      out.push({ name: f, pem: fs.readFileSync(path.join(dir, f), 'utf8') });
    }
  }
  return out;
}

function verifySignature(zipBuf, sigParsed, pubPem) {
  try {
    const sha = crypto.createHash('sha256').update(zipBuf).digest('hex');
    if (sha !== sigParsed.sha256) return { ok: false, reason: '文件 SHA-256 与签名内摘要不一致' };
    const pub = crypto.createPublicKey(String(pubPem));
    if (keyFingerprint(pubPem) !== sigParsed.keyfp) return { ok: false, reason: '签名密钥指纹不匹配' };
    const ok = crypto.verify(null, zipBuf, pub, sigParsed.signature);
    return { ok: !!ok, reason: ok ? 'Ed25519 签名有效' : 'Ed25519 签名验证失败（文件可能被篡改）', sha256: sha, keyfp: sigParsed.keyfp };
  } catch (e) {
    return { ok: false, reason: '公钥或签名校验异常：' + e.message };
  }
}

/** 完整校验指定版本发布物（文件存在 / SHA256SUMS / 签名格式 / 摘要 / Ed25519） */
function verifyRelease(opts) {
  opts = opts || {};
  const baseDir = opts.baseDir || path.resolve(__dirname, '..');
  const version = String(opts.version || require('../package.json').version);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail || '' });
  const z = zipPath(baseDir, version);
  const s = sigPath(baseDir, version);
  const sums = path.join(baseDir, 'release', 'SHA256SUMS');

  if (!fs.existsSync(z)) add('发布包存在', false, z);
  if (!fs.existsSync(s)) add('签名文件存在', false, s);
  if (!fs.existsSync(sums)) add('SHA256SUMS 存在', false, sums);
  if (checks.some(function (c) { return !c.ok; })) {
    return { ok: false, version, checks, error: '缺少发布物文件' };
  }

  const zipBuf = fs.readFileSync(z);
  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
  add('文件 SHA-256 计算', true, sha256 + ' (' + zipBuf.length + ' 字节)');

  const sum = checkSumLine(fs.readFileSync(sums, 'utf8'), version, sha256);
  add('SHA256SUMS 一致', sum.ok, sum.ok ? sha256 : ((sum.reason || 'SHA256SUMS 摘要与文件不一致') + '；实际 ' + sha256));

  const parsed = parseSig(fs.readFileSync(s, 'utf8'));
  add('签名格式解析', parsed.ok, parsed.ok ? ('算法 ed25519 / 指纹 ' + parsed.keyfp) : parsed.reason);
  if (!parsed.ok) return { ok: false, version, size: zipBuf.length, sha256, checks, error: parsed.reason };

  const keys = candidatePubkeys(baseDir);
  add('本地公钥可用', keys.length > 0, keys.length ? (keys.length + ' 把') : '未找到任何公钥');
  let verified = null;
  for (const k of keys) {
    const r = verifySignature(zipBuf, parsed, k.pem);
    if (r.ok) { verified = Object.assign({ keyName: k.name }, r); break; }
  }
  add('Ed25519 签名验证', !!(verified && verified.ok), verified ? (verified.reason + '（' + verified.keyName + '）') : '无匹配公钥能通过验签');

  return {
    ok: checks.every(function (c) { return c.ok; }),
    version: version,
    size: zipBuf.length,
    sha256: sha256,
    keyfp: parsed.keyfp,
    checks: checks,
    error: checks.every(function (c) { return c.ok; }) ? '' : (checks.filter(function (c) { return !c.ok; }).map(function (c) { return c.name + ': ' + c.detail; }).join('；'))
  };
}

module.exports = {
  SIG_MAGIC, SIG_ALGO, zipPath, sigPath, pubkeyPath, trustedKeysDir,
  keyFingerprint, sigTextOf, parseSig, checkSumLine, candidatePubkeys,
  verifySignature, verifyRelease
};
