'use strict';

/** 账号导出加密：AES-256-GCM + scrypt 派生密钥（每次导出随机 salt / iv）。 */

const crypto = require('crypto');

const PREFIX = 'DOUBAO-DADDY-ACCOUNT-EXPORT';

function encryptJSON(obj, password) {
  if (!password || String(password).length < 4) throw new Error('导出密码至少 4 位');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(String(password), salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return {
    format: PREFIX + '/v2',
    alg: 'aes-256-gcm',
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: enc.toString('base64'),
    createdAt: new Date().toISOString()
  };
}

function decryptJSON(blob, password) {
  if (!blob || typeof blob !== 'object') throw new Error('导出文件格式不正确');
  if (blob.format !== PREFIX + '/v2') throw new Error('不支持的导出格式: ' + blob.format);
  try {
    const salt = Buffer.from(blob.salt, 'base64');
    const iv = Buffer.from(blob.iv, 'base64');
    const key = crypto.scryptSync(String(password || ''), salt, 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
    const out = Buffer.concat([decipher.update(Buffer.from(blob.data, 'base64')), decipher.final()]);
    return JSON.parse(out.toString('utf8'));
  } catch (e) {
    if (e.message && e.message.indexOf('不支持的导出格式') === 0) throw e;
    throw new Error('解密失败：密码不对或文件被改动');
  }
}

module.exports = { encryptJSON: encryptJSON, decryptJSON: decryptJSON, PREFIX: PREFIX };
