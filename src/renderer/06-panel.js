  /* ============ 面板 UI ============ */

  function L(zh, en) { return ui.lang === 'en' ? en : zh; }

  var host = document.createElement('div');
  host.id = 'dbflow-host';
  host.setAttribute('data-dbflow', '1');
  host.setAttribute('role', 'region');
  host.setAttribute('aria-label', L('豆Flow 控制面板', 'DBFlow control panel'));
  host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483647;';

  var shadow = host.attachShadow({ mode: 'open' });
  var styleEl = document.createElement('style');
  styleEl.textContent = CSS_TEXT;
  shadow.appendChild(styleEl);

  var wrap = mk('div', 'dd-wrap');
  var panel = mk('div', 'dd-panel');
  panel.id = 'dbflow-panel';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', L('豆Flow 面板', 'DBFlow panel'));

  var head = mk('div', 'dd-head');
  var titleBox = mk('div', 'dd-title');
  titleBox.appendChild(mk('span', 'dd-name', '豆Flow'));
  var verBadge = mk('span', 'dd-badge', 'v' + VERSION);
  titleBox.appendChild(verBadge);
  var headPills = mk('div', 'dd-pills');
  headPills.setAttribute('data-el', 'pills');
  var hbtns = mk('div', 'dd-hbtns');
  var closeBtn = mk('button', 'dd-hbtn dd-close', '✕');
  closeBtn.setAttribute('title', L('收起面板 (Esc)', 'Close panel (Esc)'));
  closeBtn.setAttribute('aria-label', L('收起面板', 'Close panel'));
  hbtns.appendChild(closeBtn);
  head.appendChild(titleBox);
  head.appendChild(headPills);
  head.appendChild(hbtns);
  panel.appendChild(head);

  // 顶部提示条（UAC 待人工确认 / 离线）
  var alertBar = mk('div', 'dd-alert');
  alertBar.setAttribute('data-el', 'alert');
  alertBar.setAttribute('role', 'status');
  panel.appendChild(alertBar);

  var tabBar = mk('div', 'dd-tabs');
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', L('功能分组', 'Feature groups'));
  panel.appendChild(tabBar);

  var subBar = mk('div', 'dd-subtabs');
  subBar.setAttribute('role', 'tablist');
  subBar.setAttribute('aria-label', L('分组页面', 'Group pages'));
  panel.appendChild(subBar);

  var body = mk('div', 'dd-body');
  body.id = 'dbflow-body';
  body.setAttribute('role', 'tabpanel');
  body.setAttribute('aria-label', L('面板内容', 'Panel content'));
  panel.appendChild(body);

  var toastStack = mk('div', 'dd-toast-stack');
  toastStack.setAttribute('role', 'status');
  toastStack.setAttribute('aria-live', 'polite');
  toastStack.setAttribute('aria-relevant', 'additions');
  panel.appendChild(toastStack);
  dom.headPills = headPills;
  dom.alertBar = alertBar;
  dom.subBar = subBar;
  dom.toastStack = toastStack;

  // 「选择登录方式」对话框（对齐 WorkDaddy），默认隐藏
  var loginModal = mk('div', 'dd-login-modal');
  loginModal.setAttribute('role', 'dialog');
  loginModal.setAttribute('aria-modal', 'true');
  loginModal.setAttribute('aria-labelledby', 'dd-login-title');
  loginModal.style.cssText = 'display:none;position:fixed;inset:0;z-index:2147483000;align-items:center;justify-content:center;background:rgba(0,0,0,.5);padding:16px;';
  loginModal.innerHTML =
    '<div class="dd-login-card" role="document" style="width:100%;max-width:320px;background:#1c2230;border:1px solid #3a4354;border-radius:14px;padding:18px 18px 14px;box-shadow:0 18px 50px rgba(0,0,0,.6);">' +
      '<div id="dd-login-title" style="font-size:14px;font-weight:700;color:#e6e9ef;margin-bottom:12px">' + L('选择登录方式', 'Choose sign-in mode') + '</div>' +
      '<label style="display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid #3a4354;border-radius:10px;margin-bottom:8px;cursor:pointer">' +
        '<input type="radio" name="dd-login-mode" value="fakeExit" checked style="margin-top:3px">' +
        '<span style="display:block"><b style="font-size:12.5px;color:#e6e9ef">' + L('假退出（推荐）', 'Soft exit (recommended)') + '</b>' +
        '<small style="display:block;color:#8b95a7;font-size:11px;line-height:1.5;margin-top:3px">' + L('不让当前账号登录身份过期：先备份当前登录态，再退出到登录页登录新账号，之后可随时切回旧账号。', 'Backs up the current session first so it never expires, then signs out to the login page. You can switch back anytime.') + '</small></span>' +
      '</label>' +
      '<label style="display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid #2a3240;border-radius:10px;margin-bottom:14px;cursor:pointer">' +
        '<input type="radio" name="dd-login-mode" value="incognito" style="margin-top:3px">' +
        '<span style="display:block"><b style="font-size:12.5px;color:#e6e9ef">' + L('无痕登录', 'Incognito sign-in') + '</b>' +
        '<small style="display:block;color:#8b95a7;font-size:11px;line-height:1.5;margin-top:3px">' + L('不退出当前账号：在无痕窗口完成新账号授权后，回来点「备份当前账号」收录即可。', 'Keeps the current account signed in. Authorize the new account in a private window, then come back and back it up.') + '</small></span>' +
      '</label>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px">' +
        '<button class="dd-btn dd-sm" data-act="login-cancel">' + L('取消', 'Cancel') + '</button>' +
        '<button class="dd-btn dd-sm dd-primary" data-act="login-confirm">' + L('确定', 'OK') + '</button>' +
      '</div>' +
    '</div>';
  shadow.appendChild(loginModal);
  dom.loginModal = loginModal;
  a11yAnnotate(loginModal);

  var lastModalFocus = null;
  function openLoginModal() {
    lastModalFocus = document.activeElement;
    loginModal.style.display = 'flex';
    var first = loginModal.querySelector('input[name="dd-login-mode"]');
    try { if (first && first.focus) first.focus(); } catch (e) { /* ignore */ }
  }
  function closeLoginModal() {
    loginModal.style.display = 'none';
    try { if (lastModalFocus && lastModalFocus.focus) lastModalFocus.focus(); } catch (e) { /* ignore */ }
  }

  // 缩放控件：左上角斜向手柄 + 左边缘 + 上边缘（面板贴右下角，向左上扩展）
  var resizeHandle = mk('div', 'dd-resize');
  resizeHandle.setAttribute('title', L('拖动调整面板大小', 'Drag to resize panel'));
  resizeHandle.setAttribute('role', 'separator');
  resizeHandle.setAttribute('aria-label', L('调整面板大小', 'Resize panel'));
  var edgeL = mk('div', 'dd-edge-l');
  edgeL.setAttribute('role', 'separator');
  edgeL.setAttribute('aria-label', L('调整面板宽度', 'Resize panel width'));
  var edgeT = mk('div', 'dd-edge-t');
  edgeT.setAttribute('role', 'separator');
  edgeT.setAttribute('aria-label', L('调整面板高度', 'Resize panel height'));
  panel.appendChild(resizeHandle);
  panel.appendChild(edgeL);
  panel.appendChild(edgeT);
  dom.panel = panel;
  // 恢复上次保存的尺寸
  var savedSize = loadPanelSize();
  if (savedSize) applyPanelSize(savedSize.w, savedSize.h);
  try {
    var cachedUpdate = JSON.parse(localStorage.getItem('dbflow_update_info') || 'null');
    if (cachedUpdate && cachedUpdate.checkedAt) ui.updateInfo = cachedUpdate;
  } catch (e) { /* ignore */ }

  var fab = mk('button', 'dd-fab');
  fab.setAttribute('title', L('豆Flow · 点击展开面板（按住可拖动）', 'DBFlow · click to open panel (hold to drag)'));
  fab.setAttribute('aria-label', L('豆Flow 面板', 'DBFlow panel'));
  fab.setAttribute('aria-expanded', 'false');
  fab.setAttribute('aria-controls', 'dbflow-panel');
  fab.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M8 13h.01M16 13h.01"/></svg>' +
    '<span class="dd-fab-dot"></span><span class="dd-fab-badge">!</span><span class="dd-fab-n">0</span>';
  dom.fab = fab;

  wrap.appendChild(panel);
  wrap.appendChild(fab);
  shadow.appendChild(wrap);

  loginModal.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!b) {
      if (e.target === loginModal) closeLoginModal();
      return;
    }
    var act = b.getAttribute('data-act');
    if (act === 'login-cancel') { closeLoginModal(); return; }
    if (act === 'login-confirm') {
      var picked = loginModal.querySelector('input[name="dd-login-mode"]:checked');
      var mode = picked ? picked.value : 'fakeExit';
      closeLoginModal();
      var nm2 = (body.querySelector('#dd-acc-name') || {}).value || '';
      api('POST', '/api/accounts', { action: 'login', mode: mode, name: nm2.trim() || undefined })
        .then(function (r) {
          toast(r.message || L('已切换登录方式', 'Sign-in mode applied'));
          setTimeout(loadRemote, 400);
        })
        .catch(function (err) { toast(L('失败：', 'Failed: ') + (err && err.message ? err.message : err)); });
      return;
    }
  });

  tabBar.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.dd-tab') : null;
    if (!b) return;
    var g = b.getAttribute('data-group');
    var t = b.getAttribute('data-tab');
    if (g) {
      var gg = null;
      for (var i = 0; i < NAV_GROUPS.length; i++) if (NAV_GROUPS[i].key === g) gg = NAV_GROUPS[i];
      if (!gg) return;
      t = groupOf(ui.tab) === g ? ui.tab : gg.tabs[0];
    }
    if (!t) return;
    ui.tab = t;
    renderTabs();
    renderHead();
    if (!remote) {
      loadRemote().then(function () { renderHead(); renderActive(); }).catch(function () { renderHead(); renderActive(); });
    } else renderActive();
  });

  subBar.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.dd-subtab') : null;
    if (!b) return;
    var t = b.getAttribute('data-tab');
    if (!t) return;
    ui.tab = t;
    renderTabs();
    renderHead();
    if (!remote) {
      loadRemote().then(function () { renderHead(); renderActive(); }).catch(function () { renderHead(); renderActive(); });
    } else renderActive();
  });

  /* ---------- 悬浮球可拖动（v1.10 位置记忆 + 还原；面板越界自动夹紧在视口内） ---------- */
  var FAB_MARGIN = 6;
  var FAB_DEFAULT_RIGHT = 18, FAB_DEFAULT_BOTTOM = 18;
  var FAB_POS_KEY = 'dbflow_fab_pos_v1';
  var fabDrag = null;
  var fabDraggedAt = 0;
  function fabViewport() { return { w: window.innerWidth || 0, h: window.innerHeight || 0 }; }
  function clampFabPos(pos) {
    var vp = fabViewport();
    var r = Math.round(Number(pos && pos.right));
    var b = Math.round(Number(pos && pos.bottom));
    if (!isFinite(r) || !isFinite(b)) return { right: FAB_DEFAULT_RIGHT, bottom: FAB_DEFAULT_BOTTOM };
    var size = (fab && fab.offsetWidth) || 46;
    var maxR = Math.max(FAB_MARGIN, vp.w - size - FAB_MARGIN);
    var maxB = Math.max(FAB_MARGIN, vp.h - size - FAB_MARGIN);
    return { right: Math.max(FAB_MARGIN, Math.min(maxR, r)), bottom: Math.max(FAB_MARGIN, Math.min(maxB, b)) };
  }
  function loadFabPos() {
    try {
      var raw = localStorage.getItem(FAB_POS_KEY);
      if (!raw) return null;
      var p = JSON.parse(raw);
      return (p && typeof p === 'object') ? p : null;
    } catch (e) { return null; }
  }
  function saveFabPos(pos) {
    try {
      if (pos) localStorage.setItem(FAB_POS_KEY, JSON.stringify(pos));
      else localStorage.removeItem(FAB_POS_KEY);
    } catch (e) { /* ignore */ }
  }
  function applyFabPos() {
    var saved = loadFabPos();
    if (saved) {
      var p = clampFabPos(saved);
      host.style.right = p.right + 'px';
      host.style.bottom = p.bottom + 'px';
    } else {
      host.style.right = FAB_DEFAULT_RIGHT + 'px';
      host.style.bottom = FAB_DEFAULT_BOTTOM + 'px';
    }
    host.style.left = '';
    host.style.top = '';
  }
  function resetPanelPlacement() {
    if (!panel) return;
    panel.style.position = '';
    panel.style.left = '';
    panel.style.top = '';
    panel.style.right = '';
    panel.style.bottom = '';
  }
  /** 面板默认在球上方并右对齐（flex 布局）；球被拖到靠上/靠左时越界改为 fixed 定位并夹紧在视口内 */
  function placePanel() {
    if (!panel || !panel.classList.contains('open')) { resetPanelPlacement(); return; }
    resetPanelPlacement();
    var pr = panel.getBoundingClientRect();
    var fr = fab.getBoundingClientRect();
    var vp = fabViewport(), m = 8, gap = 10;
    if (pr.top >= m && pr.left >= m && pr.right <= vp.w - m) return;
    var w = pr.width, h = pr.height;
    var top = fr.top - gap - h;
    if (top < m) top = fr.bottom + gap;                         // 上方放不下 → 放到球下方
    if (top + h > vp.h - m) top = Math.max(m, vp.h - m - h);    // 下方也放不下 → 夹在视口内
    var left = fr.right - w;
    if (left < m) left = Math.max(m, Math.min(fr.left, vp.w - m - w));
    if (left + w > vp.w - m) left = Math.max(m, vp.w - m - w);
    panel.style.position = 'fixed';
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(top) + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }
  function resetFabPos() {
    saveFabPos(null);
    applyFabPos();
    if (panel.classList.contains('open')) placePanel();
  }
  function getFabPos() {
    var saved = loadFabPos();
    return { custom: !!saved, saved: saved || null, right: host.style.right, bottom: host.style.bottom };
  }
  function onFabPointerDown(e) {
    if (!e) return;
    if (e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return;
    var r = fab.getBoundingClientRect();
    fabDrag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
    try { if (fab.setPointerCapture && e.pointerId !== undefined) fab.setPointerCapture(e.pointerId); } catch (e2) { /* 合成事件无捕获 */ }
  }
  function onFabPointerMove(e) {
    if (!fabDrag || !e) return;
    if (fabDrag.id !== undefined && e.pointerId !== undefined && e.pointerId !== fabDrag.id) return;
    var mx = e.clientX - fabDrag.sx, my = e.clientY - fabDrag.sy;
    if (!fabDrag.moved && Math.abs(mx) + Math.abs(my) < 5) return;
    if (!fabDrag.moved) { fabDrag.moved = true; wrap.classList.add('dd-fab-dragging'); }
    var vp = fabViewport(), size = fab.offsetWidth || 46, m = FAB_MARGIN;
    var left = Math.max(m, Math.min(Math.max(m, vp.w - size - m), e.clientX - fabDrag.dx));
    var top = Math.max(m, Math.min(Math.max(m, vp.h - size - m), e.clientY - fabDrag.dy));
    host.style.left = '';
    host.style.top = '';
    host.style.right = Math.round(vp.w - (left + size)) + 'px';
    host.style.bottom = Math.round(vp.h - (top + size)) + 'px';
    if (panel.classList.contains('open')) placePanel();
  }
  function endFabDrag() {
    if (!fabDrag) return;
    var moved = fabDrag.moved;
    fabDrag = null;
    wrap.classList.remove('dd-fab-dragging');
    if (!moved) return;
    fabDraggedAt = Date.now();
    try {
      var r = fab.getBoundingClientRect(), vp = fabViewport();
      saveFabPos(clampFabPos({ right: vp.w - r.right, bottom: vp.h - r.bottom }));
      applyFabPos();
    } catch (e2) { /* ignore */ }
    if (panel.classList.contains('open')) placePanel();
  }
  fab.addEventListener('pointerdown', onFabPointerDown);
  document.addEventListener('pointermove', onFabPointerMove, true);
  document.addEventListener('pointerup', endFabDrag, true);
  document.addEventListener('pointercancel', endFabDrag, true);
  applyFabPos();

  function closePanel() {
    if (!panel.classList.contains('open')) return false;
    panel.classList.remove('open');
    fab.setAttribute('aria-expanded', 'false');
    resetPanelPlacement();
    try { if (fab.focus) fab.focus(); } catch (e) { /* ignore */ }
    return true;
  }
  function openPanel() {
    panel.classList.add('open');
    fab.setAttribute('aria-expanded', 'true');
    placePanel();
    loadRemote(true).then(function () { renderHead(); renderTabs(); renderActive(); placePanel(); }).catch(function () { renderHead(); renderTabs(); renderActive(); placePanel(); });
    api('POST', '/api/events', { name: 'panel-open' }).catch(function () {});
  }
  fab.addEventListener('click', function () {
    if (Date.now() - fabDraggedAt < 350) return; // 拖动松手不当作点击
    if (panel.classList.contains('open')) closePanel();
    else openPanel();
  });
  closeBtn.addEventListener('click', closePanel);

  // Esc 优先关闭登录对话框，其次收起面板（焦点归还悬浮球）
  function onDocKeydown(e) {
    if (disposed) return;
    if (e.key !== 'Escape' && e.keyCode !== 27) return;
    if (dom.loginModal && dom.loginModal.style.display !== 'none' && dom.loginModal.style.display !== '') {
      closeLoginModal();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (closePanel()) {
      e.preventDefault();
      e.stopPropagation();
    }
  }
  document.addEventListener('keydown', onDocKeydown, true);

  /* ---------- 面板拖拽缩放 ----------
   * 面板锚定在视口右下角：向左拖 = 变宽，向上拖 = 变高。
   * 用 pointer 事件统一鼠标 / 触摸；拖动时禁止选中文本，松手后持久化尺寸。
   */
  function beginResize(mode, e) {
    if (!dom.panel) return;
    e.preventDefault();
    e.stopPropagation();
    var rect = dom.panel.getBoundingClientRect();
    var startX = e.clientX, startY = e.clientY;
    var startW = rect.width, startH = rect.height;
    var curW = startW, curH = startH;
    document.documentElement.classList.add('dd-resizing');
    function onMove(ev) {
      var dx = ev.clientX - startX; // 向左为负
      var dy = ev.clientY - startY; // 向上为负
      if (mode === 'corner' || mode === 'left') curW = startW - dx;
      if (mode === 'corner' || mode === 'top') curH = startH - dy;
      applyPanelSize(curW, curH);
    }
    function onUp() {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      document.documentElement.classList.remove('dd-resizing');
      var finalRect = dom.panel.getBoundingClientRect();
      savePanelSize(finalRect.width, finalRect.height);
    }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  }
  resizeHandle.addEventListener('pointerdown', function (e) { beginResize('corner', e); });
  edgeL.addEventListener('pointerdown', function (e) { beginResize('left', e); });
  edgeT.addEventListener('pointerdown', function (e) { beginResize('top', e); });

  /* ---------- 状态推导 / 头部 / 徽标 / 外观 ---------- */

  function taskCount() {
    var rt = (remote && remote.runtime) || {};
    var page = Number(rt.pageRunningCount);
    // 兼容旧守护进程：没有 pageRunningCount 字段时退回旧的布尔口径
    if (!isFinite(page) || page < 0) page = rt.pageRunning ? 1 : 0;
    return (Number(rt.runningTasks) || 0) + page;
  }
  function uacInfo() {
    var u = (remote && (remote.uac || remote.manualPending)) || null;
    if (!u) return { pending: false, since: 0, lastError: '' };
    return { pending: !!(u.pending || u.uac), since: u.since || 0, lastError: u.lastError || '' };
  }
  function isOnline() { return !!(remote && !remoteError); }
  function autoModeInfo() {
    if (uacInfo().pending) return { key: 'manual', zh: '待人工确认', en: 'Needs manual confirm', cls: 'warn' };
    var r = state.rules;
    var allOn = state.master && Object.keys(r).every(function (k) { return r[k]; });
    if (allOn && state.autoArmed) return { key: 'running', zh: '运行中自动全开', en: 'Auto full-on (running)', cls: 'ok' };
    if (allOn) return { key: 'manual-on', zh: '已手动开启', en: 'Manually on', cls: 'ok' };
    if (state.master) return { key: 'partial', zh: '部分规则开启', en: 'Partial rules on', cls: 'ok' };
    if (state.autoOnRun) return { key: 'standby', zh: '待命中', en: 'Standby', cls: 'ok' };
    return { key: 'off', zh: '已关闭', en: 'Off', cls: 'muted' };
  }
  function flashFab() {
    var f = dom.fab;
    if (!f) return;
    f.classList.remove('allow');
    void f.offsetWidth;
    f.classList.add('allow');
    clearTimeout(ui.fabFlashTimer);
    ui.fabFlashTimer = setTimeout(function () { try { f.classList.remove('allow'); } catch (e) { /* ignore */ } }, 950);
  }

  function applyUiPrefs() {
    if (!host) return;
    var light = ui.appearance === 'light';
    if (ui.appearance === 'system') {
      try { light = !window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { light = false; }
    }
    host.classList.toggle('dd-light', !!light);
    host.classList.remove('dd-fs-s', 'dd-fs-m', 'dd-fs-l', 'dd-density-compact', 'dd-density-comfortable');
    host.classList.add(ui.fontScale === 0 ? 'dd-fs-s' : (ui.fontScale === 2 ? 'dd-fs-l' : 'dd-fs-m'));
    host.classList.add(ui.density === 'compact' ? 'dd-density-compact' : 'dd-density-comfortable');
  }

  function renderHead() {
    if (!dom.headPills) return;
    var uac = uacInfo();
    var tasks = taskCount();
    var unreadNotices = Number((remote && remote.notifications && remote.notifications.unread) || 0);
    var dg = (remote && remote.doubao) || {};
    var online = isOnline();
    var pills = '';
    pills += '<span class="dd-pill ' + (online ? 'ok' : 'err') + '" title="' + esc(L('守护进程 ' + (online ? '在线' : '离线'), 'Daemon ' + (online ? 'online' : 'offline'))) + '"><span class="dd-dot"></span>' + L('守护', 'Daemon') + '</span>';
    var dgCls = dg.running === true ? 'ok' : (dg.running === false ? 'err' : '');
    var dgTitle = dg.running === true ? L('豆包运行中', 'Doubao running') : (dg.running === false ? L('豆包未运行', 'Doubao not running') : L('豆包状态未知', 'Doubao status unknown'));
    pills += '<span class="dd-pill ' + dgCls + '" title="' + esc(dgTitle) + '"><span class="dd-dot"></span>' + L('豆包', 'Doubao') + '</span>';
    if (uac.pending) {
      pills += '<span class="dd-pill warn" title="' + esc(L('请手动确认 Windows 管理员弹窗（UAC）', 'Please confirm the Windows UAC prompt manually')) + '"><span class="dd-dot"></span>UAC!</span>';
    } else if (tasks > 0) {
      pills += '<span class="dd-pill ok" title="' + esc(L('任务运行中 ×' + tasks, 'Tasks running ×' + tasks)) + '"><span class="dd-dot"></span>' + L('任务×', 'Task×') + tasks + '</span>';
    } else {
      pills += '<span class="dd-pill" title="' + esc(L('当前没有运行中的任务', 'No running tasks')) + '"><span class="dd-dot"></span>' + L('待命', 'Idle') + '</span>';
    }
    dom.headPills.innerHTML = pills;

    // 首次检测到 UAC 待确认时提示一次（面板开着才弹 toast）
    if (uac.pending && !ui._uacWasPending) {
      ui._uacWasPending = true;
      if (panel.classList.contains('open')) toast(L('检测到 Windows 管理员弹窗（UAC），请手动确认！', 'Windows UAC prompt detected — please confirm manually!'));
    } else if (!uac.pending) {
      ui._uacWasPending = false;
    }

    // 顶部提示条
    var alertHtml = '';
    var cls = '';
    var sd = (remote && remote.power && remote.power.shutdown) || {};
    if (!online) {
      alertHtml = L('本地服务未连接：', 'Local API offline: ') + esc(remoteError || '');
      cls = 'err';
    } else if (sd.scheduled) {
      // v1.9：关机/重启倒计时醒目提醒——常驻顶部，带剩余秒数与一键取消，避免"不知不觉被关机"
      var left = Math.max(0, Math.ceil(((sd.at || 0) - Date.now()) / 1000));
      var pAct = sd.action || 'shutdown';
      var pActZh = { shutdown: '关机', restart: '重启', sleep: '睡眠', hibernate: '休眠', lock: '锁屏' }[pAct] || pAct;
      var pActEn = { shutdown: 'shut down', restart: 'restart', sleep: 'sleep', hibernate: 'hibernate', lock: 'lock' }[pAct] || pAct;
      var pReasonZh = { idle: '空闲超时', 'schedule-at': '定时', daily: '每日定时', 'tasks-done': '任务结束', 'page-tasks-done': '页面任务结束', manual: '手动' }[sd.reason] || sd.reason || '';
      var pReasonEn = { idle: 'idle timeout', 'schedule-at': 'scheduled', daily: 'daily schedule', 'tasks-done': 'tasks finished', 'page-tasks-done': 'page task finished', manual: 'manual' }[sd.reason] || sd.reason || '';
      alertHtml = '<b class="dd-alert-pulse">⏻</b> ' + L('将在 ', 'Will ') + '<b>' + left + L(' 秒后', 's, ') + L(pActZh, pActEn) + '</b>' +
        (pReasonZh ? L('（', ' (') + esc(L(pReasonZh, pReasonEn)) + L('）', ')') : '') + ' · ' +
        '<button class="dd-alert-cancel" data-act="home-cancel-power">' + L('立即取消', 'Cancel now') + '</button>';
      cls = 'err';
    } else if (uac.pending) {
      alertHtml = L('检测到 Windows 管理员弹窗（UAC），请手动点「是」；不影响自动授权，已暂停关机倒计时。', 'Windows UAC prompt detected: please click Yes manually; auto-allow keeps running and power countdown is paused.');
      cls = 'warn';
    } else if (unreadNotices > 0) {
      alertHtml = L('有 ', 'You have ') + unreadNotices + L(' 条未读通知', ' unread notification(s)') + ' · ' +
        '<button class="dd-alert-cancel" data-act="notify-read-all">' + L('全部已读', 'Mark all read') + '</button>';
      cls = 'warn';
    }
    if (dom.alertBar) {
      dom.alertBar.className = 'dd-alert' + (alertHtml ? ' show ' + cls : '') + (sd.scheduled ? ' dd-power-alert' : '');
      dom.alertBar.innerHTML = alertHtml ? '<span class="dd-alert-txt">' + alertHtml + '</span>' : '';
    }
    renderFab();
  }

  function renderFab() {
    var f = dom.fab;
    if (!f) return;
    var uac = uacInfo();
    var tasks = taskCount();
    var online = isOnline();
    var unread = Number((remote && remote.notifications && remote.notifications.unread) || 0);
    f.classList.toggle('offline', !online);
    f.classList.toggle('run', online && tasks > 0 && !uac.pending);
    f.classList.toggle('warn', online && uac.pending);
    // v1.9.7：通知降级通道——未读通知在悬浮球左上角显示数量角标
    f.classList.toggle('has-notice', online && unread > 0);
    var nb = f.querySelector ? f.querySelector('.dd-fab-n') : null;
    if (nb) nb.textContent = unread > 99 ? '99+' : String(unread);
    var tip = L('豆Flow · 点击展开面板', 'DBFlow · click to open panel');
    if (!online) tip = L('豆Flow · 本地服务离线', 'DBFlow · local API offline');
    else if (uac.pending) tip = L('豆Flow · 请手动确认 Windows 管理员弹窗（UAC）', 'DBFlow · please confirm the Windows UAC prompt manually');
    else if (tasks > 0) tip = L('豆Flow · 任务运行中 ×' + tasks, 'DBFlow · ' + tasks + ' task(s) running');
    else if (unread > 0) tip = L('豆Flow · ' + unread + ' 条未读通知', 'DBFlow · ' + unread + ' unread notification(s)');
    else if (state.running || state.master) tip = L('豆Flow · 增强运行中', 'DBFlow · enhancement active');
    if (unread > 0 && tip.indexOf(L('未读', 'unread')) === -1 && online) tip += L(' · ' + unread + ' 条未读通知', ' · ' + unread + ' unread');
    f.setAttribute('title', tip);
    wrap.classList.toggle('dd-active', online && (uac.pending || tasks > 0 || !!state.master || unread > 0));
  }

  /** 静态容器/控件的无障碍名称随语言同步（v2.3.0） */
  function syncStaticAria() {
    host.setAttribute('aria-label', L('豆Flow 控制面板', 'DBFlow control panel'));
    panel.setAttribute('aria-label', L('豆Flow 面板', 'DBFlow panel'));
    tabBar.setAttribute('aria-label', L('功能分组', 'Feature groups'));
    if (subBar) subBar.setAttribute('aria-label', L('分组页面', 'Group pages'));
    if (body) body.setAttribute('aria-label', L('面板内容', 'Panel content'));
    if (closeBtn) {
      closeBtn.setAttribute('title', L('收起面板 (Esc)', 'Close panel (Esc)'));
      closeBtn.setAttribute('aria-label', L('收起面板', 'Close panel'));
    }
    if (fab) fab.setAttribute('aria-label', L('豆Flow 面板', 'DBFlow panel'));
    if (resizeHandle) resizeHandle.setAttribute('aria-label', L('调整面板大小', 'Resize panel'));
    if (edgeL) edgeL.setAttribute('aria-label', L('调整面板宽度', 'Resize panel width'));
    if (edgeT) edgeT.setAttribute('aria-label', L('调整面板高度', 'Resize panel height'));
    var loginTitle = dom.loginModal && dom.loginModal.querySelector('#dd-login-title');
    if (loginTitle) loginTitle.textContent = L('选择登录方式', 'Choose sign-in mode');
  }

  function renderTabs() {
    if (!tabBar) return;
    syncStaticAria();
    if (ui.classic) {
      tabBar.innerHTML = CLASSIC_TABS.map(function (t) {
        return '<button class="dd-tab' + (ui.tab === t.key ? ' on' : '') + '" role="tab" aria-selected="' + (ui.tab === t.key ? 'true' : 'false') + '" aria-controls="dbflow-body" data-tab="' + t.key + '">' + (ui.lang === 'en' ? t.en : t.zh) + '</button>';
      }).join('');
      if (subBar) { subBar.innerHTML = ''; subBar.classList.remove('show'); }
      a11yAnnotate(tabBar);
      return;
    }
    var curG = groupOf(ui.tab);
    tabBar.innerHTML = NAV_GROUPS.map(function (g) {
      return '<button class="dd-tab' + (curG === g.key ? ' on' : '') + '" role="tab" aria-selected="' + (curG === g.key ? 'true' : 'false') + '" aria-controls="dbflow-body" data-group="' + g.key + '">' + (ui.lang === 'en' ? g.en : g.zh) + '</button>';
    }).join('');
    var grp = null;
    for (var i = 0; i < NAV_GROUPS.length; i++) if (NAV_GROUPS[i].key === curG) grp = NAV_GROUPS[i];
    var leaves = (grp && grp.tabs) || [];
    if (subBar) {
      if (leaves.length > 1) {
        subBar.classList.add('show');
        subBar.innerHTML = leaves.map(function (k) {
          var lb = TAB_LABELS[k] || [k, k];
          return '<button class="dd-subtab' + (ui.tab === k ? ' on' : '') + '" role="tab" aria-selected="' + (ui.tab === k ? 'true' : 'false') + '" aria-controls="dbflow-body" data-tab="' + k + '">' + (ui.lang === 'en' ? lb[1] : lb[0]) + '</button>';
        }).join('');
      } else {
        subBar.classList.remove('show');
        subBar.innerHTML = '';
      }
    }
    a11yAnnotate(tabBar);
    if (subBar) a11yAnnotate(subBar);
  }

  function renderActive() {
    if (!body) return;
    if (remoteError && !remote) {
      body.innerHTML = '<div class="dd-err">' + L('本地服务未连接：', 'Local API offline: ') + esc(remoteError) + '</div>' +
        '<div class="dd-desc">' + L('确认已运行 ', 'Make sure ') + '<code>dbflow start/attach</code>' + L('，本地 API ', ' is running; local API ') + esc(API_BASE) + '</div>' +
        '<div class="dd-btnrow"><button class="dd-btn dd-primary" data-act="reload">' + L('重试连接', 'Retry connection') + '</button></div>';
      a11yAnnotate(body);
      bindDelegates();
      return;
    }
    if (!remote) { body.innerHTML = '<div class="dd-empty">' + L('加载中…', 'Loading…') + '</div>'; return; }
    var fn = RENDER[ui.tab] || RENDER.home;
    body.innerHTML = fn();
    a11yAnnotate(body);
    bindDelegates();
    if (ui.tab === 'enhance') { syncLocalDom(); renderLocalLogs(); }
    if (ui.tab === 'audit') ensureAudit();
    if (ui.tab === 'privacy') ensurePrivacy();
    if (ui.tab === 'calibrate') ensureCalibrate();
    renderHead();
  }

  /** v2.0.0 隐私中心：读取本机保存内容清单（只含元信息，不含敏感正文） */
  function ensurePrivacy(force) {
    var p = ui.privacy;
    if (p.loading) return;
    if (!force && p.fetchedAt && Date.now() - p.fetchedAt < 3000) return;
    p.loading = true;
    p.error = '';
    api('GET', '/api/privacy/inventory').then(function (r) {
      p.loading = false;
      p.data = r || null;
      p.fetchedAt = Date.now();
      if (ui.tab === 'privacy') renderActive();
    }).catch(function (e) {
      p.loading = false;
      p.error = (e && e.message) ? e.message : String(e);
      p.fetchedAt = Date.now();
      if (ui.tab === 'privacy') renderActive();
    });
  }

  /** 审计中心：按当前筛选读取最近事件（同一时间只发一个请求，短时间不重复拉取） */
  function ensureAudit(force) {
    var a = ui.audit;
    if (a.loading) return;
    if (!force && a.fetchedAt && Date.now() - a.fetchedAt < 3000) return;
    a.loading = true;
    a.error = '';
    var q = '/api/audit?limit=200' + (a.type ? '&type=' + encodeURIComponent(a.type) : '');
    api('GET', q).then(function (r) {
      a.loading = false;
      a.items = (r && r.items) || [];
      a.fetchedAt = Date.now();
      a.error = '';
      if (ui.tab === 'audit') renderActive();
    }).catch(function (e) {
      a.loading = false;
      a.error = (e && e.message) ? e.message : String(e);
      a.fetchedAt = Date.now();
      if (ui.tab === 'audit') renderActive();
    });
  }

  /** 校准中心：调用 /api/calibrate（守护进程让每个已注入页面执行 calibrate()） */
  function ensureCalibrate(force) {
    if (ui.calibrating) return;
    if (!force && ui.calibrate && Date.now() - ui.calibrate.at < 5000) return;
    ui.calibrating = true;
    ui.calibrateError = '';
    api('GET', '/api/calibrate').then(function (r) {
      ui.calibrating = false;
      r = r || {};
      r.at = Date.now();
      ui.calibrate = r;
      if (ui.tab === 'calibrate') renderActive();
    }).catch(function (e) {
      ui.calibrating = false;
      ui.calibrateError = (e && e.message) ? e.message : String(e);
      ui.calibrate = { ok: false, error: ui.calibrateError, at: Date.now(), pages: [] };
      if (ui.tab === 'calibrate') renderActive();
    });
  }

  function bindDelegates() {
    if (body.__ddBound) return;
    body.__ddBound = true;
    body.addEventListener('click', onBodyClick);
    body.addEventListener('change', onBodyChange);
    if (dom.alertBar) dom.alertBar.addEventListener('click', onBodyClick);
  }

  function sw(act, checked, attrs) {
    return '<label class="dd-sw"><input type="checkbox" data-act="' + act + '"' + (attrs || '') + (checked ? ' checked' : '') + '><span class="dd-track"></span></label>';
  }

