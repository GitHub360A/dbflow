  /* ============ 运行中自动开启增强（有任务/项目在跑 → 全开；结束 → 还原） ============ */

  function isAllOn() {
    return state.master && Object.keys(state.rules).every(function (k) { return state.rules[k]; });
  }

  function setAllRules(on) {
    state.master = !!on;
    Object.keys(state.rules).forEach(function (k) { state.rules[k] = !!on; });
  }

  /**
   * 判断当前是否有任务/项目在运行，或存在等待授权的弹窗。
   * extRunningTasks：守护进程实时传入的自动化运行数。
   *
   * 关键：豆包在请求工具授权时往往会先停掉生成流（「停止生成」按钮消失），
   * 此时不能再只依赖停止按钮，否则会死锁。因此把「检测到授权弹窗」也视为
   * 需要放行的运行信号——这是本次修复的核心。
   */
  /**
   * 页面自身的运行信号（0/1，不含引擎任务数）：
   * 停止/取消按钮、生成标记、授权待确认弹窗任一出现即视为当前会话有任务在跑。
   * v1.9：从 detectRunning 抽出，供 countRunningTasks 复用，避免与引擎任务数重复计数。
   */
  /**
   * 真机任务运行中（v1.9.6）：最后一条助手消息里的「已处理 X 分 Y 秒」每秒递增；
   * 长任务 / 工具执行等待段停止按钮可能被豆包隐藏，计时递增即说明任务仍在跑。
   * 只在“递增”时刷新时间戳，任务结束后计时停住，6 秒后自动失效。
   */
  /* v1.10.1：解析「已处理 X 小时 Y 分 Z 秒」/「已处理 Y 分 Z 秒」/「已处理 Z 秒」等全部计时写法（真机超过 1 小时后
     会变成「X 小时 Y 分 Z 秒」，旧正则只认「Y 分 Z 秒」→ 长任务被误判停更）。返回秒数，未命中返回 -1。 */
  function parseElapsedSec(text) {
    var m = /已处理\s*((?:\d+\s*(?:小时|时|分钟|分|秒)\s*)+)/.exec(String(text || ''));
    if (!m) return -1;
    var total = 0, hit = false, re = /(\d+)\s*(小时|时|分钟|分|秒)/g, pm;
    while ((pm = re.exec(m[1]))) {
      hit = true;
      var v = Number(pm[1]), u = pm[2];
      if (u === '小时' || u === '时') total += v * 3600;
      else if (u === '分' || u === '分钟') total += v * 60;
      else total += v;
    }
    return hit ? total : -1;
  }
  var _liveTimerSec = -1;
  var _liveTimerAt = 0;
  function liveElapsedTicking() {
    var now = Date.now();
    var sec = -1;
    try {
      var nodes = document.querySelectorAll('[data-message-role], .message-item');
      for (var i = nodes.length - 1; i >= 0; i--) {
        var n = nodes[i];
        if (n.closest && n.closest('#dbflow-host')) continue;
        var role = n.getAttribute('data-message-role') || (n.classList && n.classList.contains('assistant') ? 'assistant' : 'user');
        if (role !== 'assistant') continue;
        var t = String(n.innerText || n.textContent || '');
        sec = parseElapsedSec(t);
        break;
      }
    } catch (e) { sec = -1; }
    if (sec >= 0) {
      if (_liveTimerSec >= 0 && sec > _liveTimerSec) _liveTimerAt = now;
      _liveTimerSec = sec;
    } else {
      _liveTimerSec = -1;
      _liveTimerAt = 0;
    }
    return _liveTimerAt > 0 && now - _liveTimerAt < 6000;
  }

  function pageRunSignal() {
    var btns = document.querySelectorAll('button, [role="button"], [aria-label]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (b.closest && b.closest('#dbflow-host')) continue;
      if (!isVisible(b)) continue;
      var label = labelOf(b) || String(b.getAttribute('aria-label') || '').replace(/\s+/g, '');
      if (label && label.length <= 14 && (STOP_RUN_RE.test(label) || STOP_WITH_RUN_RE.test(label))) return 1;
    }
    // v1.9.6：侧边栏会话项的「生成中/执行中」旋转指示器（真机长任务段停止按钮会隐藏）
    var marks = document.querySelectorAll('[aria-busy="true"], [data-running="true"], [data-streaming="true"], [data-testid="chat_input_local_break_button"], [data-testid="conversation-list-v2-status-loading"], [class*="generating"], [class*="streaming"]');
    for (var j = 0; j < marks.length; j++) {
      if (marks[j].closest && marks[j].closest('#dbflow-host')) continue;
      if (isVisible(marks[j])) return 1;
    }
    if (liveElapsedTicking()) return 1;
    if (probeAuthDialog()) return 1;
    return 0;
  }

  function detectRunning(extRunningTasks) {
    // 1) 外挂自身的自动化任务引擎在跑
    if (typeof extRunningTasks === 'number' && extRunningTasks > 0) return true;
    if (remote && remote.runtime && Number(remote.runtime.runningTasks) > 0) return true;
    // 2) 页面运行信号：停止按钮 / 生成标记 / 授权待确认弹窗
    return pageRunSignal() > 0;
  }

  /**
   * v1.9：统计页面侧运行任务数。原 detectRunning 只返回布尔，导致
   *  ① 开两个任务只显示一个；② 漏判时把"有任务"误判为"空闲"而触发关机。
   * 计数 = 当前会话运行信号(0/1) + 侧边栏其它会话的待确认任务数（挂起等待授权的任务）。
   * 引擎任务数由守护进程单独累加，这里不计入，避免重复。
   */
  /** 侧边栏里正在生成/执行的会话数（v1.9.6：真机长任务段停止按钮隐藏，以 loading 指示器为准） */
  function sidebarLoadingCount() {
    var n = 0, seen = {};
    try {
      var marks = document.querySelectorAll('[data-testid="conversation-list-v2-status-loading"]');
      for (var i = 0; i < marks.length; i++) {
        var el = marks[i];
        if (el.closest && el.closest('#dbflow-host')) continue;
        if (!isVisible(el)) continue;
        var item = el.closest ? (el.closest('[data-testid="conversation-list-v2-item"]') || el.closest('[data-conversation-id]')) : null;
        var id = item ? (item.getAttribute('data-conversation-id') || '') : '';
        if (id) { if (seen[id]) continue; seen[id] = 1; }
        n++;
      }
    } catch (e) { /* ignore */ }
    return n;
  }

  function countRunningTasks() {
    var current = pageRunSignal();
    var loading = sidebarLoadingCount();
    var active = Math.max(current, loading);
    var pending = 0;
    try {
      var marks = document.querySelectorAll(PENDING_BADGE_SEL);
      var hrefs = {};
      for (var i = 0; i < marks.length; i++) {
        var a = marks[i].closest ? marks[i].closest('a[href*="/chat/"]') : null;
        if (!a) continue;
        var href = a.getAttribute('href') || '';
        if (!href || hrefs[href]) continue;
        hrefs[href] = 1; pending++;
      }
    } catch (e) { /* ignore */ }
    return { count: active + pending, current: active, pending: pending, loading: loading };
  }

  /**
   * v1.10：当前会话自身是否在运行（停更自愈判断用，区分「别的会话在跑、当前页其实空闲」）。
   * 依据：① 当前会话计时递增中；② 页面内授权弹窗可见；③ 侧边栏 loading 指示器属于当前会话；
   *      ④ 主区域可见停止按钮 / 生成中标记（不含侧边栏）。
   */
  function currentChatBusy(ticking) {
    if (ticking === true) return true;
    try { if (probeAuthDialog()) return true; } catch (e) { /* ignore */ }
    var href = '';
    try { href = currentChatHref(); } catch (e) { href = ''; }
    try {
      var marks = document.querySelectorAll('[data-testid="conversation-list-v2-status-loading"]');
      for (var i = 0; i < marks.length; i++) {
        var el = marks[i];
        if (el.closest && el.closest('#dbflow-host')) continue;
        if (!isVisible(el)) continue;
        var a = el.closest ? el.closest('a[href*="/chat/"]') : null;
        var item = el.closest ? (el.closest('[data-testid="conversation-list-v2-item"]') || el.closest('[data-conversation-id]')) : null;
        var h = a ? String(a.getAttribute('href') || '') : '';
        var id = item ? String(item.getAttribute('data-conversation-id') || '') : '';
        if (href && ((h && h.indexOf(href) >= 0) || (id && href.indexOf(id) >= 0))) return true;
        if (!href && !h && !id) return true; // 拿不到任何标识时按旧行为保守处理
      }
    } catch (e) { /* ignore */ }
    try {
      var btns = document.querySelectorAll('button, [role="button"], [aria-label]');
      for (var b = 0; b < btns.length; b++) {
        var btn = btns[b];
        if (btn.closest && (btn.closest('#dbflow-host') || btn.closest('aside'))) continue;
        if (!isVisible(btn)) continue;
        var label = labelOf(btn) || String(btn.getAttribute('aria-label') || '').replace(/\s+/g, '');
        if (label && label.length <= 14 && (STOP_RUN_RE.test(label) || STOP_WITH_RUN_RE.test(label))) return true;
      }
      var mm = document.querySelectorAll('[aria-busy="true"], [data-running="true"], [data-streaming="true"], [data-testid="chat_input_local_break_button"], [class*="generating"], [class*="streaming"]');
      for (var j = 0; j < mm.length; j++) {
        var m = mm[j];
        if (m.closest && (m.closest('#dbflow-host') || m.closest('aside'))) continue;
        if (isVisible(m)) return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  /** 用户手动改动总开关/规则时调用：此后不再由自动逻辑接管 */
  function manualOverride() {
    state.autoArmed = false;
    state.prev = null;
    state.autoPaused = false;
    state.pausedAt = 0;
    state.idleTicks = 0;
  }

  /** 用户手动关闭总开关：记住抑制状态，直到用户再次手动开启（授权弹窗不会把它偷偷打开） */
  function markUserOff(off) {
    state.userOff = !!off;
    if (off) {
      state.autoArmed = false;
      state.prev = null;
      state.autoPaused = false;
      state.pausedAt = 0;
    }
  }

  /**
   * 本地模式健康检查（真实豆包 v2.40.x，只读不改豆包存储/事件）：
   * 豆包前端从服务端 actionbar_brief_list 取模式选单；该接口报错（日志 code 710010202）且会话处于
   * 「待确认」时，豆包自己会执行 actionbar_menu_item_empty_clear 清空本地模式配置。
   * 本函数只读取当前模式按钮文案、mode_select_value 缓存与待确认会话数，供 diagnose()/排查使用。
   */
  function localModeHealth() {
    var modeBtn = document.querySelector('[data-testid="chat_input_action_mode"]');
    var modeLabel = modeBtn ? (modeBtn.innerText || modeBtn.textContent || '').replace(/\s+/g, ' ').trim() : '';
    var msValue = null;
    try { msValue = localStorage.getItem('mode_select_value'); } catch (e) { /* ignore */ }
    var pending = 0;
    var convItems = document.querySelectorAll('[data-testid="conversation-list-v2-item"]');
    for (var i = 0; i < convItems.length; i++) {
      var t = '';
      try { t = convItems[i].innerText || ''; } catch (e) { t = ''; }
      if (/待确认/.test(t)) pending++;
    }
    return {
      hasModeButton: !!modeBtn,
      modeLabel: modeLabel,
      modeSelectValue: msValue,
      pendingConfirmChats: pending,
      likelyClearedByDoubao: !modeBtn && pending > 0,
      note: !modeBtn ? '当前页面没有模式切换按钮：豆包可能因待确认卡片或 actionbar 接口异常清空了本地模式配置，请先处理待确认卡片（允许/拒绝）或新建会话后再切换' : ''
    };
  }

  /**
   * 诊断：返回当前放行状态与页面上所有候选按钮的识别情况，便于真实环境校准。
   * 用户可把输出贴回给我，我据此调整关键词/容器判定。
   */
  function diagnose() {
    var scanned = [];
    var btns = collectClickables();
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (isOurPanelNode(b)) continue;
      var label = labelOf(b);
      if (!label) continue;
      var ctx = dialogContext(b);
      scanned.push({
        label: label.slice(0, 30),
        visible: isVisible(b),
        allowScore: allowLabelScore(label),
        inDialog: !!ctx,
        dialogText: ctx ? ctx.text.replace(/\s+/g, ' ').slice(0, 80) : ''
      });
    }
    return {
      version: VERSION,
      master: state.master,
      autoOnRun: state.autoOnRun,
      running: state.running,
      autoArmed: state.autoArmed,
      autoPaused: !!state.autoPaused,
      idleTicks: state.idleTicks || 0,
      autoRescues: state.stats.autoRescues || 0,
      rules: JSON.parse(JSON.stringify(state.rules)),
      probe: probeAuthDialog(),
      localMode: localModeHealth(),
      pendingChats: findPendingConfirmChats({ expand: false }),
      authSignal: authSignalSnapshot(),
      candStillThere: (function () { try { return allowCandidateStillThere(); } catch (e) { return false; } })(),
      allowStuck: state.stats.allowStuck || 0,
      resume: getResumeState(),
      block: state.block.slice(),
      uacPending: uacInfo().pending,
      scanned: scanned.slice(0, 40),
      scannedCount: scanned.length,
      login: probeLoginState(),
      recentLogs: state.logs.slice(-12)
    };
  }

  /* ============ v1.9.5 账号登录态健康检查（页面侧探测 + 401 迹象观察） ============ */

  /**
   * 观察页面 fetch / XHR 的 401 响应（豆包接口在登录态失效时通常返回 401）。
   * 只记录最近 6 条 { at, url }，不拦截、不修改任何请求或响应；包装只安装一次（跨注入复用）。
   * 这是页面内 JS 层面的响应观察，不做进程级/系统级 Hook。
   */
  function installAuthHintHook() {
    try {
      if (window.__dbflow_auth_hook__) return;
      window.__dbflow_auth_hook__ = true;
      if (!Array.isArray(window.__dbflow_auth_hints__)) window.__dbflow_auth_hints__ = [];
      var record = function (url) {
        try {
          var arr = window.__dbflow_auth_hints__ || [];
          arr.push({ at: Date.now(), url: String(url || '').split('?')[0].slice(0, 160) });
          while (arr.length > 6) arr.shift();
          window.__dbflow_auth_hints__ = arr;
        } catch (e) { /* ignore */ }
      };
      if (typeof window.fetch === 'function') {
        var origFetch = window.fetch;
        window.fetch = function () {
          var p = origFetch.apply(this, arguments);
          try {
            if (p && typeof p.then === 'function') {
              p.then(function (res) {
                try { if (res && res.status === 401) record(res.url); } catch (e) { /* ignore */ }
              }, function () { /* ignore */ });
            }
          } catch (e) { /* ignore */ }
          return p;
        };
      }
      if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
        var origOpen = XMLHttpRequest.prototype.open;
        var origSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function (method, url) {
          try { this.__ddUrl = String(url || ''); } catch (e) { /* ignore */ }
          return origOpen.apply(this, arguments);
        };
        XMLHttpRequest.prototype.send = function () {
          try {
            var xhr = this;
            xhr.addEventListener('load', function () {
              try { if (xhr.status === 401) record(xhr.responseURL || xhr.__ddUrl || ''); } catch (e) { /* ignore */ }
            });
          } catch (e) { /* ignore */ }
          return origSend.apply(this, arguments);
        };
      }
    } catch (e) { /* 观察器安装失败不影响页面 */ }
  }

  /** 最近 windowMs 内记录到的 401 迹象（无则 null） */
  function recent401Hint(windowMs) {
    try {
      var arr = Array.isArray(window.__dbflow_auth_hints__) ? window.__dbflow_auth_hints__ : [];
      var cutoff = Date.now() - (windowMs || 180000);
      for (var i = arr.length - 1; i >= 0; i--) {
        if (arr[i] && arr[i].at >= cutoff) return arr[i];
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  var LOGIN_LOST_RE = /(登录已失效|登录状态已失效|登录已过期|请重新登录|重新登录|登录失效)/;
  var LOGIN_PAGE_RE = /(扫码登录|验证码登录|手机号登录|密码登录|一键登录|其他登录方式|登录\/注册|登录或注册)/;

  /**
   * 探测当前页面登录态：{ state: 'ok' | 'expired' | 'unknown', reason, evidence, uid, url, at }
   *   - expired：页面弹出「登录已失效/请重新登录」提示；或打开的是登录页（路径/登录表单）且没有聊天输入框；
   *              或页面无聊天输入框且最近 3 分钟内豆包接口返回过 401
   *   - ok：已进入豆包主界面（能找到聊天输入框）；此时若有 401 记录只作为 evidence 提示，不误判
   *   - unknown：页面结构未知（如后台页面 / 尚未加载完成）
   * 只读取 DOM / localStorage 与观察到的响应状态，不发起任何网络请求。
   */
  function probeLoginState() {
    var out = {
      state: 'unknown', reason: 'no-signal', evidence: '',
      uid: '', url: String(location.href || '').split('?')[0].slice(0, 120), at: Date.now()
    };
    try {
      var els = document.querySelectorAll('[role="dialog"],[role="alertdialog"],[class*="login"],[class*="Login"]');
      for (var i = 0; i < els.length; i++) {
        var e = els[i];
        if (e.closest && e.closest('#dbflow-host')) continue;
        var t = String(e.innerText || e.textContent || '');
        if (t.length > 800) continue;
        if (LOGIN_LOST_RE.test(t)) {
          out.state = 'expired';
          out.reason = 'login-lost-dialog';
          out.evidence = t.replace(/\s+/g, ' ').trim().slice(0, 80);
          return out;
        }
      }
    } catch (e) { /* ignore */ }

    try {
      var cand = ['flow_tea_user_id', 'uid', 'user_id', 'userId', 'doubao_uid'];
      for (var c = 0; c < cand.length; c++) {
        try {
          var v = localStorage.getItem(cand[c]);
          if (v && v.length <= 40) { out.uid = v; break; }
        } catch (e2) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }

    var composer = null;
    try { composer = findComposer(); } catch (e) { composer = null; }
    var path = '';
    try { path = String(location.pathname || ''); } catch (e) { /* ignore */ }
    var bodyText = '';
    try { bodyText = String((document.body && document.body.innerText) || ''); } catch (e) { /* ignore */ }

    if (!composer && /^\/(login|passport|signin|sso|account\/login)/i.test(path)) {
      out.state = 'expired'; out.reason = 'login-page-url';
      out.evidence = ('login page ' + path).slice(0, 80);
      return out;
    }
    if (!composer && LOGIN_PAGE_RE.test(bodyText.slice(0, 20000))) {
      out.state = 'expired'; out.reason = 'login-page-form';
      out.evidence = bodyText.replace(/\s+/g, ' ').trim().slice(0, 80);
      return out;
    }
    var hint = recent401Hint(180000);
    if (composer) {
      out.state = 'ok'; out.reason = 'composer-visible';
      if (hint) { out.evidence = ('401 ' + String(hint.url || '')).trim().slice(0, 100); out.reason = 'composer-visible-401'; }
      return out;
    }
    if (hint) {
      out.state = 'expired'; out.reason = 'http-401';
      out.evidence = ('401 ' + String(hint.url || '')).trim().slice(0, 100);
      return out;
    }
    return out;
  }

  /**
   * 每次轮询调用：状态迁移时自动开关增强。
   * 返回 { running, changed, master, autoArmed }
   */
  /**
   * v1.9.4 页面进展指纹（停更自愈用）：消息区文本剔除「已处理 X 分 Y 秒 / 共用时 X 分 Y 秒」计时器后的长度+哈希。
   * 正常运行时每出现新步骤、新消息、新审批面板指纹都会变；豆包桌面端偶发「仍显示运行中，但聊天流不再更新、
   * 授权审批面板也挂不出来」时指纹长时间不变 —— 守护进程据此重载页面重建会话。
   */
  function pageProgressSig() {
    var sc = null;
    try { sc = document.querySelector('[class*="v_list_scroller"]') || document.querySelector('[data-testid="message-list"]') || document.getElementById('transcript'); } catch (e) { sc = null; }
    if (!sc) return '';
    var txt = '';
    try { txt = String(sc.textContent || ''); } catch (e) { txt = ''; }
    // v1.10.11：剔除豆Flow自己注入的分叉按钮文字（避免按钮异步出现/消失让进展指纹抖动）
    txt = txt.replace(/⑂\s*从此分叉/g, '');
    // v1.10.1：把「已处理/共用时/用时」后面的完整计时串（含「X 小时 Y 分 Z 秒」）整体归一，避免小时数残留或秒数未剔除
    txt = txt.replace(/(已处理|共用时|用时)\s*\d+\s*(?:小时|时|分钟|分|秒)(?:\s*\d+\s*(?:分钟|分|秒))?(?:\s*\d+\s*秒)?/g, '$1#').replace(/\s+/g, ' ');
    var h = 5381;
    for (var i = 0; i < txt.length; i++) h = ((h << 5) + h + txt.charCodeAt(i)) >>> 0;
    return txt.length + ':' + h;
  }

  function autoEnhanceTick(extRunningTasks) {
    var r = detectRunning(extRunningTasks);
    var changed = false;
    var cnt = countRunningTasks();
    // v1.9.4：每轮顺带产出待确认队列快照（供守护进程汇总到 /api/state 与策略判断）；
    // 自动化任务运行中同样视为忙碌 —— 自动切换绝不打断正在生成的会话或正在执行的任务
    var q = scanPendingQueue({ expand: false, throttleDeep: true, busy: pageRunSignal() > 0 || (typeof extRunningTasks === 'number' && extRunningTasks > 0) });
    var ticking = liveElapsedTicking();
    var base = { master: state.master, autoArmed: state.autoArmed, autoPaused: !!state.autoPaused, count: cnt.count, pending: cnt.pending, queue: q.items.slice(0, 20), queueBusy: q.busy, progress: pageProgressSig(), liveTicking: ticking, currentBusy: currentChatBusy(ticking) };
    // v1.10.18：自动还原观察窗（15s）到期自动关闭；窗内若又冒出授权弹窗由 findAllowCandidate 救回放行
    if (state.autoPaused && Date.now() - (state.pausedAt || 0) > 15000) {
      state.autoPaused = false;
      state.pausedAt = 0;
    }
    // v1.10.18 结束滞回：连续 3 轮（约 1.2~1.5s）无运行信号才认定任务结束。
    // 真机长任务工具等待段会出现 2 秒级「停止按钮消失 + 计时停住 + 授权卡尚未渲染」抖动，
    // 旧实现立刻还原 master=false，随后弹出的授权卡片被静默漏放。
    if (!r && state.running) {
      state.idleTicks = (state.idleTicks || 0) + 1;
      if (state.idleTicks < 3) {
        return Object.assign({ running: true, changed: false, holding: true }, base);
      }
    } else if (r) {
      state.idleTicks = 0;
    }
    if (r === state.running) return Object.assign({ running: r, changed: false }, base);
    state.running = r;
    if (r) {
      // 开始运行：自动开关开启、用户未手动关闭、且当前不是全开 → 快照当前设置并全开
      if (state.autoOnRun && !state.userOff && !isAllOn()) {
        state.prev = { master: state.master, rules: {} };
        Object.keys(state.rules).forEach(function (k) { state.prev.rules[k] = state.rules[k]; });
        setAllRules(true);
        state.autoArmed = true;
        state.autoPaused = false;
        state.pausedAt = 0;
        addLog('info', '检测到任务/项目开始运行：已自动开启增强（全自动放行）');
        changed = true;
      }
    } else if (state.autoArmed) {
      // 运行结束且当前全开是自动触发的 → 还原到自动开启前的设置（默认全关）
      var pv = state.prev || { master: false, rules: {} };
      state.master = !!pv.master;
      Object.keys(state.rules).forEach(function (k) { state.rules[k] = !!(pv.rules && pv.rules[k]); });
      state.autoArmed = false;
      state.autoPaused = true;       // v1.10.18：进入放行救援观察窗（非用户手动关闭）
      state.pausedAt = Date.now();
      state.prev = null;
      addLog('info', '任务/项目已结束：已自动还原增强设置');
      changed = true;
    }
    if (changed) {
      persist();
      syncLocalDom();
      if (panel && panel.classList.contains('open') && ui.tab === 'enhance') {
        try { renderActive(); } catch (e) { /* ignore */ }
      }
    }
    // v1.10.18：base 在函数入口构造，状态翻转后必须刷新再返回，
    // 否则守护审计与待确认队列策略拿到的是上一轮的 master（长期误显示 running=true master=false）。
    base.master = state.master;
    base.autoArmed = state.autoArmed;
    base.autoPaused = !!state.autoPaused;
    return Object.assign({ running: r, changed: changed }, base);
  }

  function markAuto(rule, text) {
    state.stats.autoAllowed++;
    state.stats.lastAutoAt = Date.now();
    state.stats.lastAutoText = String(text || '').slice(0, 80);
    addLog('auto', '⚡ 自动放行 [' + rule + ']：' + state.stats.lastAutoText);
    persist();
    syncLocal();
    return true;
  }

  /** 异常中断续接：找「继续生成 / 重试」按钮（带中断/错误上下文） */
  function findContinueCandidate() {
    var btns = document.querySelectorAll('button, [role="button"]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (b.closest('#dbflow-host')) continue;
      if (!isVisible(b)) continue;
      var label = labelOf(b);
      if (!/^(继续|继续生成|重试|重新生成|Continue)$/i.test(label)) continue;
      var r = b.getBoundingClientRect();
      var ctxEl = b.closest('[data-interrupted], .interrupted, .stream-error, [data-error]');
      var text = '';
      if (ctxEl) text = (ctxEl.innerText || '').replace(/\s+/g, ' ').slice(0, 120);
      else {
        var p = b.parentElement;
        if (p) text = (p.innerText || '').replace(/\s+/g, ' ').slice(0, 120);
      }
      if (/interrupted|stream-error|data-error/.test('') && !ctxEl) {
        // 无上下文标记时，只接受「继续生成/重试」文案本身，避免误点普通按钮
      }
      lastContEl = b;
      return {
        label: label, text: text || label,
        background: (typeof document !== 'undefined' && document.visibilityState === 'hidden'),
        x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)
      };
    }
    return null;
  }

  /** 上一次找到的「继续生成」按钮是否还在页面上（用于验证点击是否真的生效） */
  function continueCandidateStillThere() {
    var el = lastContEl;
    if (el && el.isConnected) {
      try { if (isVisible(el)) return true; } catch (e) { /* ignore */ }
    }
    return !!findContinueCandidate();
  }

  /**
   * 直接对「继续生成 / 重试」按钮派发 DOM 点击事件（不依赖坐标与窗口焦点）。
   * 用于页面在后台（非前台/被遮挡/最小化）时 CDP 坐标点击不生效的兜底。
   */
  function clickContinueCandidateDom() {
    var el = lastContEl;
    if (!el || !el.isConnected) return false;
    try { if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* ignore */ }
    try { if (el.focus) el.focus(); } catch (e) { /* ignore */ }
    try { realPointerClick(el); return true; } catch (e) { /* ignore */ }
    try { el.click(); return true; } catch (e) { /* ignore */ }
    return false;
  }

  function markAutoContinue(text) {
    addLog('auto', '↻ 自动续接：' + String(text || '').slice(0, 60));
    return true;
  }

