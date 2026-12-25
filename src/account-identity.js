'use strict';

/**
 * v1.10.16 账号身份可读化（纯函数，零副作用）：
 *   - 从本机登录态快照（storage / cookies）中提取稳定的豆包用户 ID
 *   - 为未填备注的快照生成可辨识名称（「豆包 <用户 ID>」），不再只显示「账号 1 / 账号 2」
 * 只读本机已保存的用户标识，不读取会话凭据、不上传、不伪造；
 * 页面标题会随对话变化，不作文案来源；拿不到用户 ID 时保留旧兜底。
 */

const STORAGE_ID_KEYS = ['flow_tea_user_id', 'uid', 'user_id', 'userId', 'doubao_uid'];
const COOKIE_ID_KEYS = ['__tea__ug__uid', 'uid_tt', 'uid', 'user_id', 'userId'];
const DEFAULT_NAME_RE = /^账号\s*\d+$/;
const NAME_MAX = 60;

function cleanId(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || s.length > 40) return '';
  if (!/^[A-Za-z0-9_.:-]+$/.test(s)) return '';
  return s;
}

function isDefaultAccountName(name) {
  return DEFAULT_NAME_RE.test(String(name || '').trim());
}

/** 从一份账号快照中提取用户 ID：优先 localStorage 的稳定数字 ID，其次 cookie 中的用户标识 */
function extractAccountUid(snapshot) {
  const snap = snapshot || {};
  const local = (snap.storage && snap.storage.local) || {};
  for (const k of STORAGE_ID_KEYS) {
    const id = cleanId(local[k]);
    if (id) return id;
  }
  const cookies = Array.isArray(snap.cookies) ? snap.cookies : [];
  for (const k of COOKIE_ID_KEYS) {
    for (const c of cookies) {
      if (c && c.name === k) {
        const id = cleanId(c.value);
        if (id) return id;
      }
    }
  }
  return '';
}

function dateStamp(iso) {
  const d = new Date(iso || Date.now());
  if (isNaN(d.getTime())) return '';
  return ' ' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') +
    ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function uniqueName(base, used, createdAt) {
  if (!used.has(base)) return base.slice(0, NAME_MAX);
  const stamp = dateStamp(createdAt);
  let name = base + (stamp || ' · 2');
  let n = 2;
  while (used.has(name)) name = base + (stamp || '') + ' · ' + (++n);
  return name.slice(0, NAME_MAX);
}

/** 新备份默认名：有用户 ID 就用「豆包 <ID>」（同名加时间后缀），否则保留旧兜底「账号 N」 */
function defaultAccountName(uid, existing, createdAt) {
  const list = Array.isArray(existing) ? existing : [];
  if (!uid) return '账号 ' + (list.length + 1);
  const used = new Set(list.map(function (a) { return String((a && a.name) || ''); }));
  return uniqueName('豆包 ' + uid, used, createdAt);
}

/**
 * 一次性把历史默认名「账号 N」补全为可辨识名称并回填 uid；
 * 用户自定义名称绝不覆盖；同一 ID 的多份快照按备份时间区分。
 * 返回变更记录 [{ id, oldName, name, uid }]，幂等（再次调用返回空数组）。
 */
function migrateDefaultAccountNames(accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  const used = new Set(list.map(function (a) { return String((a && a.name) || ''); }));
  const changed = [];
  for (const a of list) {
    if (!a || !a.id) continue;
    const uid = extractAccountUid(a);
    const oldName = String(a.name || '');
    let name = oldName;
    if (isDefaultAccountName(oldName) && uid) {
      used.delete(oldName);
      name = uniqueName('豆包 ' + uid, used, a.createdAt);
      used.add(name);
      a.name = name;
    }
    const uidAdded = !!uid && !a.uid;
    if (uidAdded) a.uid = uid;
    if (name !== oldName || uidAdded) {
      changed.push({ id: a.id, oldName: oldName, name: name, uid: uid || a.uid || '' });
    }
  }
  return changed;
}

module.exports = {
  extractAccountUid: extractAccountUid,
  defaultAccountName: defaultAccountName,
  isDefaultAccountName: isDefaultAccountName,
  migrateDefaultAccountNames: migrateDefaultAccountNames
};
