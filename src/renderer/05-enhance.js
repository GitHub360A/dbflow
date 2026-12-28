  /* ============ 主题接管（v2.2.0：强调色 + 本地壁纸 IndexedDB + 视频隐藏暂停） ============ */

  var WALL_DB = 'dbflow-media';
  var WALL_STORE = 'wallpapers';
  var localWallSeq = 0;
  var localWallUrl = null;
  var localWallStyleEl = null;
  var wallpaperVisHooked = false;

  function ensurePageStyle() {
    if (document.getElementById('dbflow-page-style')) return;
    var s = document.createElement('style');
    s.id = 'dbflow-page-style';
    s.textContent = PAGE_STYLE;
    (document.head || document.documentElement).appendChild(s);
  }

  /* ---- 页面 IndexedDB（只存壁纸二进制，不写入 db.json、不上传） ---- */
  function idbOpenWall() {
    return new Promise(function (resolve, reject) {
      try {
        if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
        var req = indexedDB.open(WALL_DB, 1);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains(WALL_STORE)) db.createObjectStore(WALL_STORE, { keyPath: 'id' });
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('IndexedDB open failed')); };
      } catch (e) { reject(e); }
    });
  }

  function idbWallOp(mode, fn) {
    return idbOpenWall().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(WALL_STORE, mode);
        var store = tx.objectStore(WALL_STORE);
        var out;
        try { out = fn(store); } catch (e) { try { db.close(); } catch (e2) { /* ignore */ } reject(e); return; }
        tx.oncomplete = function () { try { db.close(); } catch (e3) { /* ignore */ } resolve(out && typeof out === 'object' && 'result' in out ? out.result : out); };
        tx.onerror = function () { try { db.close(); } catch (e4) { /* ignore */ } reject(tx.error || new Error('IndexedDB tx failed')); };
        tx.onabort = function () { try { db.close(); } catch (e5) { /* ignore */ } reject(tx.error || new Error('IndexedDB tx aborted')); };
      });
    });
  }
  function idbWallGet(id) {
    return idbWallOp('readonly', function (st) { return st.get(id); }).then(function (r) { return r || null; });
  }
  function idbWallPut(rec) { return idbWallOp('readwrite', function (st) { return st.put(rec); }); }
  function idbWallClear() { return idbWallOp('readwrite', function (st) { return st.clear(); }).then(function () { return true; }); }

  function dataUrlToBlob(dataUrl) {
    var s = String(dataUrl || '');
    var m = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?(;base64)?,/i.exec(s);
    if (!m) throw new Error('无效的 data URL');
    var body = s.slice(m[0].length);
    var mime = m[1] || 'application/octet-stream';
    if (m[2]) {
      var bin = atob(body);
      var arr = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], { type: mime });
    }
    return new Blob([decodeURIComponent(body)], { type: mime });
  }

  function loadImageFromBlob(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () { resolve({ img: img, url: url }); };
      img.onerror = function () { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } reject(new Error('图片解码失败')); };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve) {
      try {
        if (canvas.toBlob) canvas.toBlob(function (b) { resolve(b || null); }, type, quality);
        else resolve(null);
      } catch (e) { resolve(null); }
    });
  }

  /** 压缩图片：最长边默认 1920px，JPEG 0.82（超 2.5MB 再降到 0.68）；透明区域垫白底 */
  function compressWallpaperBlob(blob, opts) {
    opts = opts || {};
    var maxSide = opts.maxSide || 1920;
    var maxBytes = opts.maxBytes || 2.5 * 1024 * 1024;
    return loadImageFromBlob(blob).then(function (x) {
      try {
        var img = x.img;
        var w = img.naturalWidth || img.width || 1;
        var h = img.naturalHeight || img.height || 1;
        var scale = Math.min(1, maxSide / Math.max(w, h));
        var cw = Math.max(1, Math.round(w * scale));
        var ch = Math.max(1, Math.round(h * scale));
        var canvas = document.createElement('canvas');
        canvas.width = cw; canvas.height = ch;
        var ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas unavailable');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        return canvasToBlob(canvas, 'image/jpeg', 0.82).then(function (out) {
          if (!out) throw new Error('图片压缩失败');
          if (out.size > maxBytes) return canvasToBlob(canvas, 'image/jpeg', 0.68).then(function (o2) { return o2 || out; });
          return out;
        }).then(function (body) { return { blob: body, width: cw, height: ch }; });
      } finally { try { URL.revokeObjectURL(x.url); } catch (e) { /* ignore */ } }
    });
  }

  function newWallId() {
    return 'w-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  /* ---- 强调色：写入面板宿主 CSS 变量（面板与页面主题相互独立） ---- */
  function setAccentVars(pal) {
    try {
      var el = (typeof host !== 'undefined' && host) ? host : null;
      if (!el) return;
      if (pal && pal.accent) {
        el.style.setProperty('--dd-accent', pal.accent);
        el.style.setProperty('--dd-accent2', pal.accent2 || pal.accent);
        el.style.setProperty('--dd-accent-fg', pal.accentFg || '#ffffff');
        el.style.setProperty('--dd-fab-shadow', '0 6px 18px ' + (pal.shadow || 'rgba(0,0,0,.35)'));
      } else {
        el.style.removeProperty('--dd-accent');
        el.style.removeProperty('--dd-accent2');
        el.style.removeProperty('--dd-accent-fg');
        el.style.removeProperty('--dd-fab-shadow');
      }
    } catch (e) { /* ignore */ }
  }

  /* ---- 壁纸视频（URL / 本地）：隐藏窗口或最小化时暂停，可见时恢复 ---- */
  function syncWallpaperVideo() {
    var v = document.getElementById('dbflow-wallpaper');
    if (!v || v.tagName !== 'VIDEO') return;
    try {
      if (document.hidden) { v.pause(); return; }
      var p = v.play();
      if (p && typeof p.catch === 'function') p.catch(function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }
  function ensureWallpaperVisibility() {
    if (wallpaperVisHooked) return;
    wallpaperVisHooked = true;
    try { document.addEventListener('visibilitychange', syncWallpaperVideo); } catch (e) { /* ignore */ }
  }
  function ensureWallpaperVideo(src, isLocal) {
    var el = document.getElementById('dbflow-wallpaper');
    if (!el || el.tagName !== 'VIDEO') {
      if (el) el.remove();
      el = document.createElement('video');
      el.id = 'dbflow-wallpaper';
      el.autoplay = true;
      el.muted = true;
      el.loop = true;
      el.setAttribute('muted', '');
      el.setAttribute('playsinline', '');
      (document.body || document.documentElement).appendChild(el);
    }
    if (src && el.getAttribute('src') !== src) el.setAttribute('src', src);
    if (isLocal) el.setAttribute('data-local', '1'); else el.removeAttribute('data-local');
    syncWallpaperVideo();
    return el;
  }

  function clearLocalWallpaperDom() {
    localWallSeq++;
    if (localWallStyleEl) { try { localWallStyleEl.remove(); } catch (e) { /* ignore */ } localWallStyleEl = null; }
    if (localWallUrl) { try { URL.revokeObjectURL(localWallUrl); } catch (e) { /* ignore */ } localWallUrl = null; }
    var v = document.getElementById('dbflow-wallpaper');
    if (v && v.getAttribute && v.getAttribute('data-local') === '1') { try { v.pause(); } catch (e) { /* ignore */ } v.remove(); }
  }

  function applyLocalWallpaper(local) {
    var seq = ++localWallSeq;
    if (!local || !local.id) { clearLocalWallpaperDom(); return; }
    idbWallGet(local.id).then(function (rec) {
      if (seq !== localWallSeq) return;
      if (!rec || !rec.blob) return;
      var kind = rec.kind === 'video' ? 'video' : 'image';
      var url = URL.createObjectURL(rec.blob);
      if (localWallUrl) { try { URL.revokeObjectURL(localWallUrl); } catch (e) { /* ignore */ } }
      localWallUrl = url;
      if (kind === 'video') {
        if (localWallStyleEl) { localWallStyleEl.remove(); localWallStyleEl = null; }
        ensureWallpaperVideo(url, true);
      } else {
        var v = document.getElementById('dbflow-wallpaper');
        if (v && v.getAttribute('data-local') === '1') { try { v.pause(); } catch (e) { /* ignore */ } v.remove(); }
        if (!localWallStyleEl) {
          localWallStyleEl = document.createElement('style');
          localWallStyleEl.id = 'dbflow-theme-local';
          (document.head || document.documentElement).appendChild(localWallStyleEl);
        }
        localWallStyleEl.textContent = 'html.dd-theme,html.dd-theme body{background-image:url("' + url.replace(/"/g, '\\"') + '") !important;background-size:cover !important;background-position:center !important;background-attachment:fixed !important;}';
      }
    }).catch(function () { /* IndexedDB 不可用或记录缺失：静默回退无壁纸 */ });
  }

  function applyTheme(payload) {
    payload = payload || {};
    ensurePageStyle();
    ensureWallpaperVisibility();
    var styleEl = document.getElementById('dbflow-theme');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'dbflow-theme';
      (document.head || document.documentElement).appendChild(styleEl);
    }
    styleEl.textContent = payload.css || '';
    if (payload.takeOver) document.documentElement.classList.add('dd-theme');
    else document.documentElement.classList.remove('dd-theme');
    setAccentVars(payload.accent || null);

    var old = document.getElementById('dbflow-wallpaper');
    if (payload.video && payload.video.value) {
      clearLocalWallpaperDom();
      ensureWallpaperVideo(payload.video.value, false);
    } else if (payload.local && payload.local.id && payload.takeOver !== false) {
      if (old && old.getAttribute('data-local') !== '1') old.remove();
      applyLocalWallpaper(payload.local);
    } else {
      clearLocalWallpaperDom();
      var stale = document.getElementById('dbflow-wallpaper');
      if (stale) stale.remove();
    }
    return true;
  }

  /* ---- v2.2.0 本地壁纸保存：压缩 → IndexedDB → 只把元信息提交给守护 ---- */
  function putLocalWallpaper(blob, kind, name, meta) {
    kind = kind === 'video' ? 'video' : 'image';
    var id = newWallId();
    var rec = {
      id: id, kind: kind, name: String(name || '').slice(0, 80), bytes: blob.size,
      width: (meta && meta.width) || 0, height: (meta && meta.height) || 0,
      createdAt: Date.now(), blob: blob
    };
    return idbWallClear().then(function () { return idbWallPut(rec); }).then(function () {
      return api('POST', '/api/theme', {
        takeOver: true,
        wallpaper: { type: 'local', value: id, kind: kind, name: rec.name, bytes: rec.bytes, width: rec.width, height: rec.height }
      });
    }).then(function (theme) {
      if (remote) remote.theme = theme;
      return { id: id, kind: kind, bytes: rec.bytes, width: rec.width, height: rec.height };
    });
  }

  function saveLocalWallpaperFile(file) {
    if (!file) return Promise.reject(new Error(L('请选择图片或视频文件', 'Choose an image or video file')));
    var isVideo = /^video\//i.test(file.type || '') || /\.(mp4|webm|mov|m4v)$/i.test(file.name || '');
    if (isVideo) {
      if (file.size > 24 * 1024 * 1024) return Promise.reject(new Error(L('视频文件请控制在 24MB 以内', 'Keep videos under 24MB')));
      return putLocalWallpaper(file, 'video', file.name || 'wallpaper.mp4', {});
    }
    if (!/^image\//i.test(file.type || '')) return Promise.reject(new Error(L('仅支持图片或视频文件', 'Images or videos only')));
    return compressWallpaperBlob(file).then(function (out) {
      return putLocalWallpaper(out.blob, 'image', file.name || 'wallpaper.jpg', { width: out.width, height: out.height });
    });
  }

  function saveLocalWallpaperDataUrl(dataUrl, kind, name) {
    var blob = dataUrlToBlob(dataUrl);
    kind = kind === 'video' ? 'video' : 'image';
    if (kind === 'image') {
      return compressWallpaperBlob(blob).then(function (out) {
        return putLocalWallpaper(out.blob, 'image', name || 'wallpaper.jpg', { width: out.width, height: out.height });
      });
    }
    return putLocalWallpaper(blob, 'video', name || 'wallpaper.mp4', {});
  }

  function clearLocalWallpaper() {
    return idbWallClear().catch(function () { /* ignore */ }).then(function () {
      return api('POST', '/api/theme', { wallpaper: { type: 'none', value: '' } });
    });
  }

  /* ============ v1.9.8 输入辅助：页面侧分组/搜索/排序/变量渲染/导入导出工具 ============
   * 与 server.js 同名纯函数等价；页面脚本不能 require Node 模块，故在此实现。
   */
  var phraseUI = { group: '', q: '', stagedMode: 'newest', stagedQ: '' };

  function pgNormalizeGroup(g) {
    var s = String(g == null ? '' : g).trim().replace(/\s+/g, ' ').slice(0, 20);
    return s || L('默认分组', 'Default group');
  }
  function pgPhraseGroups(phrases) {
    var order = [], counts = {};
    (Array.isArray(phrases) ? phrases : []).forEach(function (p) {
      if (!p || typeof p !== 'object') return;
      var g = pgNormalizeGroup(p.group);
      if (!(g in counts)) { counts[g] = 0; order.push(g); }
      counts[g]++;
    });
    return order.map(function (g) { return { name: g, count: counts[g] }; });
  }
  function pgSearchPhrases(phrases, q, group) {
    var tokens = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    var g = group ? pgNormalizeGroup(group) : '';
    return (Array.isArray(phrases) ? phrases : []).filter(function (p) {
      if (!p || typeof p !== 'object') return false;
      if (g && pgNormalizeGroup(p.group) !== g) return false;
      if (!tokens.length) return true;
      var hay = [p.title || '', p.text || '', pgNormalizeGroup(p.group)].join(' ').toLowerCase();
      return tokens.every(function (t) { return hay.indexOf(t) >= 0; });
    });
  }
  function pgRenderPhraseText(text, vars) {
    if (typeof text !== 'string') return text;
    return text.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, function (all, k) {
      return (vars && Object.prototype.hasOwnProperty.call(vars, k)) ? String(vars[k]) : all;
    });
  }
  function pgBuildPhraseVars() {
    var d = new Date();
    var p2 = function (n) { return n < 10 ? '0' + n : '' + n; };
    var wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    var acc = ((remote && remote.accounts) || []).find(function (a) { return a && a.active; });
    return {
      date: d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()),
      time: p2(d.getHours()) + ':' + p2(d.getMinutes()),
      weekday: wd[d.getDay()],
      account: acc ? (acc.name || '') : '',
      lastResult: ''
    };
  }
  function pgSortStaged(items, mode) {
    var arr = (Array.isArray(items) ? items : []).slice();
    var m = mode || 'newest';
    arr.sort(function (a, b) {
      if (m === 'oldest') return (a.createdAt || 0) - (b.createdAt || 0);
      if (m === 'conversation') {
        var ca = String(a.conversation || ''), cb = String(b.conversation || '');
        if (ca !== cb) return ca.localeCompare(cb);
        return (b.createdAt || 0) - (a.createdAt || 0);
      }
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    return arr;
  }
  function pgSearchStaged(items, q) {
    var tokens = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (!tokens.length) return Array.isArray(items) ? items.slice() : [];
    return (Array.isArray(items) ? items : []).filter(function (s) {
      if (!s || typeof s !== 'object') return false;
      var hay = [s.text || '', s.conversation || ''].join(' ').toLowerCase();
      return tokens.every(function (t) { return hay.indexOf(t) >= 0; });
    });
  }
  function pgDownloadJson(name, obj) {
    try {
      var blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1000);
      return true;
    } catch (e) { return false; }
  }

  /* ============ v1.9.9 模型标签：页面侧标签解析/汇总/筛选（等价 server.js）============ */
  var modelUI = { tag: '', decision: null, editId: '' };

  function pgNormalizeModelTag(t) {
    return String(t == null ? '' : t).trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 12);
  }
  function pgParseModelTags(input) {
    var parts = Array.isArray(input) ? input.slice() : String(input == null ? '' : input).split(/[,，\s]+/);
    var out = [], seen = {};
    for (var i = 0; i < parts.length && out.length < 6; i++) {
      var tag = pgNormalizeModelTag(parts[i]);
      if (tag && !seen[tag]) { seen[tag] = 1; out.push(tag); }
    }
    return out;
  }
  function pgModelTagList(models) {
    var order = [], counts = {};
    (Array.isArray(models) ? models : []).forEach(function (m) {
      if (!m || typeof m !== 'object') return;
      var tags = Array.isArray(m.tags) ? m.tags : pgParseModelTags(m.tags || '');
      tags.forEach(function (t) {
        var tag = pgNormalizeModelTag(t);
        if (!tag) return;
        if (!(tag in counts)) { counts[tag] = 0; order.push(tag); }
        counts[tag]++;
      });
    });
    return order.map(function (t) { return { name: t, count: counts[t] }; });
  }
  function pgFilterModelsByTag(models, tag) {
    var t = pgNormalizeModelTag(tag);
    var arr = Array.isArray(models) ? models.slice() : [];
    if (!t) return arr;
    return arr.filter(function (m) {
      var tags = (m && Array.isArray(m.tags)) ? m.tags : pgParseModelTags(m && m.tags);
      return tags.some(function (x) { return pgNormalizeModelTag(x) === t; });
    });
  }

  /* ============ 增强：输入框按钮（暂存 / 快捷短语）+ 分叉按钮 ============ */

  var composerBar = null;

  function enhanceComposer() {
    if (!remote) return;
    var on = remote.enhance && (remote.enhance.stagedPrompt || remote.enhance.quickPhrases);
    var composer = findComposer();
    if (!on || !composer) {
      if (composerBar) { composerBar.remove(); composerBar = null; }
      return;
    }
    if (composerBar && composerBar.isConnected) return;
    var bar = document.createElement('div');
    bar.id = 'dbflow-composer-bar';
    bar.style.cssText = 'position:fixed;z-index:2147483646;display:flex;gap:6px;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;';
    if (remote.enhance.stagedPrompt) {
      var b1 = document.createElement('button');
      b1.textContent = L('暂存', 'Stage');
      b1.title = L('把当前草稿暂存到待发送队列', 'Stage the current draft into the send queue');
      b1.setAttribute('aria-label', b1.title);
      b1.style.cssText = 'font-size:11px;padding:3px 9px;border-radius:7px;border:1px solid #3c4759;background:#1c2230;color:#c9d3e3;cursor:pointer;';
      b1.addEventListener('click', function () {
        var text = getComposerText().trim();
        if (!text) { toast(L('草稿为空，无需暂存', 'Draft is empty')); return; }
        api('POST', '/api/staged', { action: 'push', text: text, conversation: location.pathname }).then(function () {
          clearComposer();
          toast(L('已暂存 ', 'Staged ') + text.length + L(' 字，可在面板「增强」里发送', ' chars — send from the Auth panel'));
          loadRemote(true).then(function () { if (ui.tab === 'enhance') renderActive(); }).catch(function () {});
        }).catch(function (e) { toast(L('暂存失败：', 'Stage failed: ') + e.message); });
      });
      bar.appendChild(b1);
    }
    if (remote.enhance.quickPhrases) {
      var b2 = document.createElement('button');
      b2.textContent = L('快捷语', 'Phrases');
      b2.setAttribute('aria-label', L('快捷短语菜单', 'Quick phrases menu'));
      b2.style.cssText = 'font-size:11px;padding:3px 9px;border-radius:7px;border:1px solid #3c4759;background:#1c2230;color:#c9d3e3;cursor:pointer;';
      b2.addEventListener('click', function (e) {
        e.stopPropagation();
        showPhraseMenu(b2);
      });
      bar.appendChild(b2);
    }
    (document.body || document.documentElement).appendChild(bar);
    composerBar = bar;
    positionComposerBar();
  }

  function positionComposerBar() {
    if (!composerBar) return;
    var c = findComposer();
    if (!c) { composerBar.style.display = 'none'; return; }
    var r = c.getBoundingClientRect();
    composerBar.style.display = 'flex';
    composerBar.style.left = Math.max(8, r.left - 4) + 'px';
    composerBar.style.top = Math.max(8, r.top - 30) + 'px';
  }

  var phraseMenu = null;
  function showPhraseMenu(anchor) {
    if (phraseMenu) { phraseMenu.remove(); phraseMenu = null; return; }
    var phrases = (remote && remote.phrases) || [];
    var menu = document.createElement('div');
    menu.id = 'dbflow-phrase-menu';
    menu.style.cssText = 'position:fixed;z-index:2147483647;background:#161b24;border:1px solid #2a3240;border-radius:10px;padding:6px;min-width:180px;max-width:260px;max-height:220px;overflow:auto;box-shadow:0 12px 34px rgba(0,0,0,.5);font-family:-apple-system,"PingFang SC",sans-serif;';
    var r = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, r.left) + 'px';
    menu.style.top = Math.max(8, r.top - 8) + 'px';
    menu.style.transform = 'translateY(-100%)';
    if (!phrases.length) {
      var empty = document.createElement('div');
      empty.textContent = L('还没有快捷短语，去面板「增强」添加', 'No quick phrases yet — add them in the Auth panel');
      empty.style.cssText = 'font-size:11px;color:#8b95a7;padding:6px 8px;';
      menu.appendChild(empty);
    }
    phrases.forEach(function (p) {
      var item = document.createElement('button');
      item.textContent = p.title || p.text;
      item.title = p.text;
      item.style.cssText = 'display:block;width:100%;text-align:left;border:none;background:transparent;color:#e6e9ef;font-size:11.5px;padding:6px 8px;border-radius:7px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:inherit;';
      item.addEventListener('mouseenter', function () { item.style.background = '#232b39'; });
      item.addEventListener('mouseleave', function () { item.style.background = 'transparent'; });
      item.addEventListener('click', function () {
        var cur = getComposerText();
        // v1.9.8：插入前渲染变量（日期/时间/星期/账号）；未知变量原样保留
        var rendered = pgRenderPhraseText(p.text, pgBuildPhraseVars());
        setComposerText(rendered + (cur ? '\n' + cur : ''));
        menu.remove(); phraseMenu = null;
        var c = findComposer(); if (c) c.focus();
      });
      menu.appendChild(item);
    });
    document.body.appendChild(menu);
    phraseMenu = menu;
    setTimeout(function () {
      var off = function (ev) { if (menu && !menu.contains(ev.target)) { menu.remove(); phraseMenu = null; document.removeEventListener('mousedown', off, true); } };
      document.addEventListener('mousedown', off, true);
    }, 0);
  }

  /** 在助手消息上加「分叉」按钮（增强页 sessionFork 开启时） */
  function enhanceForkButtons() {
    if (!remote || !remote.enhance || !remote.enhance.sessionFork) return;
    ensurePageStyle();
    var nodes = document.querySelectorAll('[data-message-role="assistant"]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.querySelector('.dd-fork-btn')) continue;
      (function (node) {
        var btn = document.createElement('button');
        btn.className = 'dd-fork-btn';
        btn.textContent = L('⑂ 从此分叉', '⑂ Fork here');
        btn.title = L('复制到这条回复为止的对话，在新会话里继续', 'Copy the conversation up to this reply into a new chat');
        btn.setAttribute('aria-label', btn.title);
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          var all = getTranscript();
          var idx = -1;
          var allNodes = Array.prototype.slice.call(document.querySelectorAll('[data-message-role], .message-item'));
          var pos = allNodes.indexOf(node);
          var seen = 0;
          var collected = [];
          for (var k = 0; k < allNodes.length; k++) {
            if (allNodes[k].closest('#dbflow-host')) continue;
            collected.push({ role: allNodes[k].getAttribute('data-message-role') || 'user', text: (allNodes[k].innerText || '').trim() });
            if (k === pos) break;
          }
          api('POST', '/api/sessions', { action: 'fork', messages: collected }).then(function () {
            toast(L('已在新会话中分叉（保留到该回复为止的内容）', 'Forked into a new chat (up to this reply)'));
          }).catch(function (err) { toast(L('分叉失败：', 'Fork failed: ') + err.message); });
        });
        node.appendChild(btn);
      })(n);
    }
  }

