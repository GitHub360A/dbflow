  /* ---------- DOM 校准（选择器登记表命中检查；不含账号/会话内容） ---------- */

  function sampleNode(el) {
    if (!el) return '';
    var tag = String(el.tagName || '').toLowerCase();
    var id = el.id ? '#' + el.id : '';
    var cls = '';
    try {
      if (typeof el.className === 'string' && el.className.trim()) cls = '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
    } catch (e) { /* ignore */ }
    var txt = '';
    try { txt = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40); } catch (e) { txt = ''; }
    return (tag + id + cls).slice(0, 60) + (txt ? ' · ' + txt : '');
  }

  function calibrate() {
    var items = [];
    var okCount = 0;
    for (var i = 0; i < SEL_DEFS.length; i++) {
      var d = SEL_DEFS[i];
      var nodes = [];
      try { nodes = document.querySelectorAll(d.sel); } catch (e) { nodes = []; }
      var visible = [];
      for (var j = 0; j < nodes.length; j++) {
        var n = nodes[j];
        if (n.closest && n.closest('#dbflow-host')) continue;
        try { if (isVisible(n)) visible.push(n); } catch (e2) { /* ignore */ }
      }
      var count = visible.length;
      var st = count > 0 ? 'hit' : (d.optional ? 'idle' : 'miss');
      if (count > 0 || d.optional) okCount++;
      items.push({
        key: d.key, label: L(d.zh, d.en), selector: d.sel, optional: !!d.optional,
        count: count, state: st, ok: (count > 0 || !!d.optional),
        sample: count > 0 ? sampleNode(visible[0]) : ''
      });
    }
    return {
      version: VERSION, checkedAt: new Date().toISOString(),
      items: items, okCount: okCount, total: items.length,
      url: String(location.href || '').slice(0, 200), title: String(document.title || '').slice(0, 80)
    };
  }

  /**
   * v2.5.2：单次 CDP 往返合并整轮只读轮询。
   * 旧实现守护每 2 秒对每个页面发起 4~6 次 Runtime.evaluate（autoEnhanceTick / 跨会话巡检 /
   * 授权候选 / 漏检快照 / 自动续接 / 自动追问），协议序列化与上下文切换占空闲 CPU 的主要部分。
   * 这里按原有顺序同步执行并收集快照，任一项异常单独吞掉不影响其余项；守护在缺少 pollTick 的
   * 旧页面/测试夹具上自动回退逐项调用，行为完全保持一致。
   */
  function pollTick(opts) {
    if (disposed || !window.__DBFLOW__) return null;
    opts = opts || {};
    var out = {
      ok: true, version: VERSION,
      enhance: null, patrol: null, candidate: null, missed: null,
      continue: null, resumeConfirm: null, resume: null
    };
    try { out.enhance = autoEnhanceTick(Number(opts.runCount) || 0); } catch (e) { /* 页面跳转中 */ }
    if (opts.patrol) {
      try { out.patrol = findPendingConfirmChats({ throttleDeep: true }); } catch (e) { /* ignore */ }
    }
    try { out.candidate = findAllowCandidate(); } catch (e) { /* ignore */ }
    if (!out.candidate) {
      try { out.missed = authSignalSnapshot(); } catch (e) { /* ignore */ }
    }
    if (opts.autoContinue) {
      try { out.continue = findContinueCandidate(); } catch (e) { /* ignore */ }
    }
    if (opts.autoResume) {
      if (opts.confirmResume) {
        try { out.resumeConfirm = confirmResumeSent(); } catch (e) { /* ignore */ }
      } else {
        try { out.resume = findResumeCandidate(opts.resumeCfg); } catch (e) { /* ignore */ }
      }
    }
    return out;
  }

  /* ============ 对外 API ============ */

  window.__DBFLOW__ = {
    version: VERSION,
    ping: function () { return 'pong'; },
    /** v2.0.0 令牌轮换后由守护通过 CDP 调用，立即同步面板请求头（不返回明文到页面外） */
    setToken: function (t) { TOKEN = String(t || ''); return !!TOKEN; },
    teardown: function () {
      if (disposed) return true;
      disposed = true;
      try { clearTimeout(ui.toastTimer); } catch (e) { /* ignore */ }
      try { if (dom.toastStack) { dom.toastStack.innerHTML = ''; dom.toastStack = null; } } catch (e) { /* ignore */ }
      try { clearTimeout(ui.fabFlashTimer); } catch (e) { /* ignore */ }
      for (var i = 0; i < intervals.length; i++) {
        try { clearInterval(intervals[i]); } catch (e) { /* ignore */ }
      }
      intervals.length = 0;
      try { if (sideTimer) { clearTimeout(sideTimer); sideTimer = null; } } catch (e) { /* ignore */ }
      try { if (sideObserver) { sideObserver.disconnect(); sideObserver = null; } } catch (e) { /* ignore */ }
      try { document.removeEventListener('visibilitychange', onSideVisibility); } catch (e) { /* ignore */ }
      try { fab.removeEventListener('pointerdown', onFabPointerDown); } catch (e) { /* ignore */ }
      try { document.removeEventListener('pointermove', onFabPointerMove, true); } catch (e) { /* ignore */ }
      try { document.removeEventListener('pointerup', endFabDrag, true); } catch (e) { /* ignore */ }
      try { document.removeEventListener('pointercancel', endFabDrag, true); } catch (e) { /* ignore */ }
      try { window.removeEventListener('resize', onWindowResize); } catch (e) { /* ignore */ }
      try { document.removeEventListener('scroll', onDocScroll, true); } catch (e) { /* ignore */ }
      try { document.removeEventListener('keydown', onDocKeydown, true); } catch (e) { /* ignore */ }
      try { if (mqDark) { if (mqDark.removeEventListener) mqDark.removeEventListener('change', onSchemeChange); else if (mqDark.removeListener) mqDark.removeListener(onSchemeChange); } } catch (e) { /* ignore */ }
      try { if (phraseMenu) { phraseMenu.remove(); phraseMenu = null; } } catch (e) { /* ignore */ }
      try { if (composerBar) { composerBar.remove(); composerBar = null; } } catch (e) { /* ignore */ }
      try { var pm = document.getElementById('dbflow-phrase-menu'); if (pm) pm.remove(); } catch (e) { /* ignore */ }
      try {
        var fbs = document.querySelectorAll('.dd-fork-btn');
        for (var j = 0; j < fbs.length; j++) fbs[j].remove();
      } catch (e) { /* ignore */ }
      try { clearLocalWallpaperDom(); } catch (e) { /* ignore */ }
      try { document.removeEventListener('visibilitychange', syncWallpaperVideo); } catch (e) { /* ignore */ }
      try { var thl = document.getElementById('dbflow-theme-local'); if (thl) thl.remove(); } catch (e) { /* ignore */ }
      try { setAccentVars(null); } catch (e) { /* ignore */ }
      try { var pgs = document.getElementById('dbflow-page-style'); if (pgs) pgs.remove(); } catch (e) { /* ignore */ }
      try { var ths = document.getElementById('dbflow-theme'); if (ths) ths.remove(); } catch (e) { /* ignore */ }
      try { var wps = document.getElementById('dbflow-wallpaper'); if (wps) wps.remove(); } catch (e) { /* ignore */ }
      try { document.documentElement.classList.remove('dd-theme'); } catch (e) { /* ignore */ }
      try { document.documentElement.classList.remove('dd-resizing'); } catch (e) { /* ignore */ }
      try { host.remove(); } catch (e) { /* ignore */ }
      try { delete window.__DBFLOW__; } catch (e) { window.__DBFLOW__ = null; }
      return true;
    },
    getState: function () {
      return JSON.parse(JSON.stringify({
        version: VERSION, master: state.master, rules: state.rules, stats: state.stats, logs: state.logs.slice(-40),
        autoOnRun: state.autoOnRun, running: state.running, autoArmed: state.autoArmed,
        autoPaused: !!state.autoPaused, idleTicks: state.idleTicks || 0, autoRescues: state.stats.autoRescues || 0,
        tab: ui.tab, lang: ui.lang, enhanced: !!(remote && remote.enhance),
        block: state.block.slice(), uacPending: uacInfo().pending,
        classic: !!ui.classic, group: groupOf(ui.tab), appearance: ui.appearance,
        fontScale: ui.fontScale, density: ui.density
      }));
    },
    getBlock: function () { return state.block.slice(); },
    setBlock: function (list) {
      if (!Array.isArray(list)) return state.block.slice();
      var seen = {};
      state.block = [];
      for (var i = 0; i < list.length && state.block.length < MAX_BLOCK; i++) {
        var t = String(list[i] == null ? '' : list[i]).trim().slice(0, 40);
        if (!t || seen[t.toLowerCase()]) continue;
        seen[t.toLowerCase()] = true;
        state.block.push(t);
      }
      persistBlock();
      if (ui.tab === 'enhance' && body && remote) { try { renderActive(); } catch (e) { /* ignore */ } }
      return state.block.slice();
    },
    addBlock: function (text) {
      var t = String(text == null ? '' : text).trim().slice(0, 40);
      if (!t) return state.block.slice();
      if (!state.block.some(function (x) { return x.toLowerCase() === t.toLowerCase(); }) && state.block.length < MAX_BLOCK) {
        state.block.push(t);
        persistBlock();
        if (ui.tab === 'enhance' && body && remote) { try { renderActive(); } catch (e) { /* ignore */ } }
      }
      return state.block.slice();
    },
    removeBlock: function (text) {
      var t = String(text == null ? '' : text).trim().toLowerCase();
      state.block = state.block.filter(function (x) { return x.toLowerCase() !== t; });
      persistBlock();
      if (ui.tab === 'enhance' && body && remote) { try { renderActive(); } catch (e) { /* ignore */ } }
      return state.block.slice();
    },
    isBlocked: isBlockedText,
    calibrate: calibrate,
    setMaster: function (v) {
      manualOverride();
      state.master = !!v;
      markUserOff(!v);  // 手动关闭 → 本会话不再被弹窗自动打开
      persist(); syncLocalDom();
      return state.master;
    },
    setRule: function (k, v) {
      if (!(k in state.rules)) return false;
      manualOverride();
      state.rules[k] = !!v;
      if (v) { state.master = true; markUserOff(false); }
      persist(); syncLocalDom();
      return state.rules[k];
    },
    setAll: function (v) {
      manualOverride();
      var on = !!v;
      state.master = on;
      Object.keys(state.rules).forEach(function (k) { state.rules[k] = on; });
      markUserOff(!on);
      persist(); syncLocalDom();
      return on;
    },
    setAutoOnRun: function (v) {
      state.autoOnRun = !!v;
      if (state.autoOnRun) state.running = false;
      persist(); syncLocalDom();
      return state.autoOnRun;
    },
    detectRunning: detectRunning,
    countRunningTasks: countRunningTasks,
    autoEnhanceTick: autoEnhanceTick,
    pollTick: pollTick,
    isAllOn: isAllOn,
    findAllowCandidate: findAllowCandidate,
    probeAuthDialog: probeAuthDialog,
    findPendingConfirmChats: findPendingConfirmChats,
    getPendingQueue: scanPendingQueue,
    openPendingChat: openPendingChat,
    currentChatHref: currentChatHref,
    genericAuthCandidate: genericAuthCandidate,
    authSignalSnapshot: authSignalSnapshot,
    allowCandidateStillThere: allowCandidateStillThere,
    clickAllowCandidateDom: clickAllowCandidateDom,
    markAllowFailed: markAllowFailed,
    diagnose: diagnose,
    probeLoginState: probeLoginState,
    localModeHealth: localModeHealth,
    markAuto: markAuto,
    findContinueCandidate: findContinueCandidate,
    continueCandidateStillThere: continueCandidateStillThere,
    clickContinueCandidateDom: clickContinueCandidateDom,
    markAutoContinue: markAutoContinue,
    findResumeCandidate: findResumeCandidate,
    sendResumeMessage: sendResumeMessage,
    confirmResumeSent: confirmResumeSent,
    getResumeState: getResumeState,
    openPanel: function () { openPanel(); return true; },
    closePanel: function () { closePanel(); return true; },
    getFabPos: function () { return getFabPos(); },
    resetFabPos: function () { resetFabPos(); return getFabPos(); },
    getPanel: function () {
      var tabs = [];
      var groups = [];
      var btns = tabBar.querySelectorAll('.dd-tab');
      for (var i = 0; i < btns.length; i++) {
        if (btns[i].getAttribute('data-group')) groups.push(btns[i].textContent);
        else tabs.push(btns[i].textContent);
      }
      if (!ui.classic) {
        tabs = [];
        var subs = subBar.querySelectorAll('.dd-subtab');
        for (var j = 0; j < subs.length; j++) tabs.push(subs[j].textContent);
        if (!tabs.length) {
          var lb = TAB_LABELS[ui.tab] || [ui.tab, ui.tab];
          tabs.push(ui.lang === 'en' ? lb[1] : lb[0]);
        }
      }
      return {
        open: panel.classList.contains('open'), tab: ui.tab, group: groupOf(ui.tab),
        tabs: tabs, groups: groups, classic: !!ui.classic, html: body.innerHTML.length
      };
    },
    getPanelSize: function () {
      var r = dom.panel.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), saved: loadPanelSize() };
    },
    setPanelSize: function (w, h) { applyPanelSize(w, h); var r = dom.panel.getBoundingClientRect(); savePanelSize(r.width, r.height); return { w: Math.round(r.width), h: Math.round(r.height) }; },
    setTab: function (name) {
      if (!isValidTab(name)) return Promise.resolve(false);
      ui.tab = name;
      if (ui.classic && ['home', 'audit', 'calibrate'].indexOf(name) !== -1) ui.classic = false;
      renderTabs();
      return loadRemote(true).then(function () { renderHead(); renderActive(); return true; }).catch(function () { renderHead(); renderActive(); return false; });
    },
    refresh: refresh,
    applyTheme: applyTheme,
    // v2.2.0 本地壁纸（供面板事件与测试使用；二进制只存页面 IndexedDB，不写入 db.json）
    saveLocalWallpaperDataUrl: saveLocalWallpaperDataUrl,
    saveLocalWallpaperFile: saveLocalWallpaperFile,
    clearLocalWallpaper: clearLocalWallpaper,
    getLocalWallpaperRecord: function (id) {
      return idbWallGet(id).then(function (r) {
        return r ? { id: r.id, kind: r.kind, name: r.name, bytes: r.bytes, width: r.width, height: r.height } : null;
      });
    },
    listConversations: listConversations,
    getTranscript: getTranscript,
    getComposerText: getComposerText,
    setComposerText: setComposerText,
    clearComposer: clearComposer,
    sendMessage: sendMessage,
    startNewChatWith: startNewChatWith,
    scanModels: scanModels,
    switchModel: switchModel,
    // 供守护进程 / 测试调用：模拟点击面板里的按钮
    clickAct: function (act, dataId) {
      var sel = '[data-act="' + act + '"]' + (dataId ? '[data-id="' + dataId + '"]' : '');
      var el = body.querySelector(sel);
      if (!el) return false;
      el.click();
      return true;
    }
  };

  installAuthHintHook();
  loadUiPrefs();
  loadBlock();
  applyUiPrefs();
  var mqDark = null;
  try { mqDark = window.matchMedia('(prefers-color-scheme: dark)'); } catch (e) { mqDark = null; }
  function onSchemeChange() { if (!disposed && ui.appearance === 'system') applyUiPrefs(); }
  if (mqDark) {
    try {
      if (mqDark.addEventListener) mqDark.addEventListener('change', onSchemeChange);
      else if (mqDark.addListener) mqDark.addListener(onSchemeChange);
    } catch (e) { /* ignore */ }
  }
  load();
  ensurePageStyle();
  (document.documentElement || document.body).appendChild(host);
  renderTabs();
  renderHead();
  renderFab();

  // 首次自动拉取远程状态（面板未打开也保持 remote 同步，供输入框增强等使用）
  function initialSync() {
    if (disposed) return;
    loadRemote(true).then(function () {
      if (disposed) return;
      applyEnhanceSideEffects();
      if (panel.classList.contains('open')) { renderTabs(); renderActive(); }
    }).catch(function () {});
  }
  initialSync();
  intervals.push(setInterval(function () { if (!disposed) initialSync(); }, 5000));

  return 'injected';
