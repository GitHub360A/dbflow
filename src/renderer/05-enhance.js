  /* ============ 主题接管 ============ */

  function ensurePageStyle() {
    if (document.getElementById('dbflow-page-style')) return;
    var s = document.createElement('style');
    s.id = 'dbflow-page-style';
    s.textContent = PAGE_STYLE;
    (document.head || document.documentElement).appendChild(s);
  }

  function applyTheme(payload) {
    payload = payload || {};
    ensurePageStyle();
    var styleEl = document.getElementById('dbflow-theme');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'dbflow-theme';
      (document.head || document.documentElement).appendChild(styleEl);
    }
    styleEl.textContent = payload.css || '';
    if (payload.takeOver) document.documentElement.classList.add('dd-theme');
    else document.documentElement.classList.remove('dd-theme');

    var old = document.getElementById('dbflow-wallpaper');
    if (payload.video && payload.video.value) {
      if (!old) {
        old = document.createElement('video');
        old.id = 'dbflow-wallpaper';
        old.autoplay = true;
        old.muted = true;
        old.loop = true;
        old.setAttribute('playsinline', '');
        (document.body || document.documentElement).appendChild(old);
      }
      if (old.getAttribute('src') !== payload.video.value) old.setAttribute('src', payload.video.value);
    } else if (old) {
      old.remove();
    }
    return true;
  }

  /* ============ v1.9.8 输入辅助：页面侧分组/搜索/排序/变量渲染/导入导出工具 ============
   * 与 server.js 同名纯函数等价；页面脚本不能 require Node 模块，故在此实现。
   */
  var phraseUI = { group: '', q: '', stagedMode: 'newest', stagedQ: '' };

  function pgNormalizeGroup(g) {
    var s = String(g == null ? '' : g).trim().replace(/\s+/g, ' ').slice(0, 20);
    return s || '默认分组';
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
      b1.textContent = '暂存';
      b1.title = '把当前草稿暂存到待发送队列';
      b1.style.cssText = 'font-size:11px;padding:3px 9px;border-radius:7px;border:1px solid #3c4759;background:#1c2230;color:#c9d3e3;cursor:pointer;';
      b1.addEventListener('click', function () {
        var text = getComposerText().trim();
        if (!text) { toast('草稿为空，无需暂存'); return; }
        api('POST', '/api/staged', { action: 'push', text: text, conversation: location.pathname }).then(function () {
          clearComposer();
          toast('已暂存 ' + text.length + ' 字，可在面板「增强」里发送');
          loadRemote(true).then(function () { if (ui.tab === 'enhance') renderActive(); }).catch(function () {});
        }).catch(function (e) { toast('暂存失败：' + e.message); });
      });
      bar.appendChild(b1);
    }
    if (remote.enhance.quickPhrases) {
      var b2 = document.createElement('button');
      b2.textContent = '快捷语';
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
      empty.textContent = '还没有快捷短语，去面板「增强」添加';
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
        btn.textContent = '⑂ 从此分叉';
        btn.title = '复制到这条回复为止的对话，在新会话里继续';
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
            toast('已在新会话中分叉（保留到该回复为止的内容）');
          }).catch(function (err) { toast('分叉失败：' + err.message); });
        });
        node.appendChild(btn);
      })(n);
    }
  }

