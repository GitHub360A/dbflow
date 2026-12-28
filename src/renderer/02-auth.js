  /* ============ 授权弹窗识别（免打扰） ============ */

  // 当前候选按钮的 DOM 引用（不参与跨进程序列化，仅供点击后确认弹窗是否真的消失）
  var lastCandEl = null;
  var lastCandSig = '';
  var lastContEl = null;

  function isOurPanelNode(el) {
    var n = el;
    while (n) {
      if (n === host || (n.id && n.id === 'dbflow-host')) return true;
      n = n.getRootNode ? n.getRootNode().host : null;
    }
    return false;
  }

  /** 收集页面里所有可点击按钮，穿透 Shadow DOM（豆包/Electron 常用 shadow root 封装弹窗） */
  function collectClickables() {
    var out = [];
    var seen = [];
    function walk(root, depth) {
      if (!root || !root.querySelectorAll || depth > 6) return;
      var nodes;
      try { nodes = root.querySelectorAll('button, [role="button"], [role="menuitem"], [class*="btn"], [class*="button"]'); }
      catch (e) { return; }
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (seen.indexOf(n) !== -1) continue;
        seen.push(n);
        out.push(n);
      }
      // 递归进入所有 shadow root
      var all;
      try { all = root.querySelectorAll('*'); } catch (e) { all = []; }
      for (var j = 0; j < all.length; j++) {
        if (all[j].shadowRoot && seen.indexOf(all[j]) === -1) {
          seen.push(all[j]);
          walk(all[j].shadowRoot, depth + 1);
        }
      }
    }
    walk(document, 0);
    return out;
  }

  /* ============ v1.8.5 授权放行根治：跨会话巡检 / 通用兜底 / 漏检可观测 ============ */

  // 豆包桌面端侧边栏给「有待确认授权」的会话挂的徽标（实测 data-testid）
  var PENDING_BADGE_SEL = '[data-testid="conversation-list-v2-status-pending-confirmation"]';
  // 授权等待信号：只认真正的授权语义，避免普通确认框/侧边栏文字误报
  var AUTH_SIGNAL_RE = /(正在请求.{0,10}授权|等待.{0,6}确认|待确认|是否允许|需要.{0,6}授权|请求.{0,6}授权|授权中|(permission|authorize|allow)[^?？]{0,20}[?？])/i;
  var GENERIC_SKIP_RE = /(拒绝|不同意|不允许|取消|稍后|暂不|关闭|复制|详情|查看|展开|更多|帮助|反馈|deny|reject|cancel|copy|detail|more)/i;

  function currentChatHref() {
    try {
      var m = String(location.href).match(/\/chat\/([a-z0-9_-]+)/i);
      if (m) return '/chat/' + m[1];
    } catch (e) { /* ignore */ }
    return '';
  }

  /**
   * 扫描侧边栏「待确认」会话。豆包桌面端同一时刻只渲染当前会话，
   * 其它会话里的授权卡片不会出现在 DOM 里 —— 这是「授权没自动放行」反复出现的根因。
   * 侧边栏默认折叠项目列表，首次扫描会点「展开更多项目」，下一轮再取徽标。
   */
  var _lastPendingDeepAt = 0;
  var _lastPendingExpandAt = 0;

  /** v1.10.17：向上找会话容器上的 data-conversation-id / data-chat-id（部分版本无 <a href>） */
  function findConversationContainer(node) {
    var cur = node;
    for (var d = 0; cur && d < 8 && cur !== document.body && cur !== document.documentElement; d++) {
      var id = cur.getAttribute && (cur.getAttribute('data-conversation-id') || cur.getAttribute('data-chat-id'));
      if (id && /^[a-z0-9_-]{1,64}$/i.test(id)) return { id: id, node: cur };
      cur = cur.parentElement;
    }
    return null;
  }

  /** 侧边栏「待确认」会话 DOM 扫描（不看总开关；expand 时折叠列表会点一次「展开更多项目」） */
  function scanPendingChatsDom(opts) {
    opts = opts || {};
    var out = { chats: [], expanded: false, current: currentChatHref() };
    var marks = [];
    try { marks = Array.prototype.slice.call(document.querySelectorAll(PENDING_BADGE_SEL)); } catch (e) { marks = []; }
    if (!marks.length) {
      // 版本差异兜底：文本恰为「待确认」且位于会话链接内的小徽标
      // throttleDeep：高频轮询时最多 5 秒做一次文本兜底（innerText 触发布局，避免每轮扫描全部节点）
      var nowDeep = Date.now();
      if (!opts.throttleDeep || nowDeep - _lastPendingDeepAt >= 5000) {
        _lastPendingDeepAt = nowDeep;
        var els = document.querySelectorAll('div, span');
        for (var i = 0; i < els.length && marks.length < 12; i++) {
          var d = els[i];
          if ((d.innerText || '').trim() !== '待确认' || !isVisible(d)) continue;
          if ((d.closest && d.closest('a[href*="/chat/"]')) || findConversationContainer(d)) marks.push(d);
        }
      }
    }
    var seen = {};
    for (var j = 0; j < marks.length; j++) {
      var mark = marks[j];
      var a = mark.closest ? mark.closest('a[href*="/chat/"]') : null;
      var href = '', labelNode = null;
      if (a) {
        href = a.getAttribute('href') || '';
        labelNode = a;
      } else {
        var conv = findConversationContainer(mark);
        if (conv) { href = '/chat/' + conv.id; labelNode = conv.node; }
      }
      if (!href || !/^\/chat\/[a-z0-9_-]{1,64}$/i.test(href) || seen[href]) continue;
      seen[href] = true;
      out.chats.push({
        href: href,
        title: ((labelNode && (labelNode.innerText || labelNode.textContent)) || '').replace(/\s+/g, ' ').replace(/待确认/g, '').trim().slice(0, 80)
      });
    }
    if (!out.chats.length && opts.expand !== false && Date.now() - _lastPendingExpandAt >= 3000) {
      var bs = document.querySelectorAll('button');
      for (var k = 0; k < bs.length; k++) {
        var t = (bs[k].innerText || '').trim();
        if (!/展开更多项目|展开更多|显示更多|查看更多项目/.test(t)) continue;
        _lastPendingExpandAt = Date.now();
        try { realPointerClick(bs[k]); out.expanded = true; }
        catch (e) { try { bs[k].click(); out.expanded = true; } catch (e2) { /* ignore */ } }
        break;
      }
    }
    return out;
  }

  function findPendingConfirmChats(opts) {
    opts = opts || {};
    var enabled = !!state.master;   // 自动行为统一由免打扰总开关控制
    if (!enabled) return { chats: [], expanded: false, current: currentChatHref(), enabled: false };
    var raw = scanPendingChatsDom(opts);
    return { chats: raw.chats, expanded: raw.expanded, current: raw.current, enabled: true };
  }

  /* ============ v1.9.4 多会话待确认队列 ============
   * 侧边栏里挂「待确认」徽标的会话（可能不在当前打开的会话里）：记录首次发现时间 → 已等待时长，
   * 供首页/运行页列出并点击「前往」；自动切换由守护进程按策略执行（默认关闭、限频、不打断生成中会话）。 */
  var pendingQueueSeen = {};           // href -> { since, title }
  var pendingQueueLastExpandAt = 0;

  function scanPendingQueue(opts) {
    opts = opts || {};
    var now = Date.now();
    var expand = !!opts.expand && now - pendingQueueLastExpandAt > 8000;
    var raw = scanPendingChatsDom({ expand: expand, throttleDeep: !!opts.throttleDeep });
    if (raw.expanded) pendingQueueLastExpandAt = now;
    var nextSeen = {};
    var items = [];
    for (var i = 0; i < raw.chats.length; i++) {
      var c = raw.chats[i];
      var prev = pendingQueueSeen[c.href];
      var since = prev ? prev.since : now;
      nextSeen[c.href] = { since: since, title: c.title };
      items.push({
        href: c.href, title: c.title, since: since,
        waitedMs: Math.max(0, now - since),
        current: !!raw.current && c.href === raw.current
      });
    }
    pendingQueueSeen = nextSeen;
    // 等待最久的排前面（先处理等得最久的）
    items.sort(function (a, b) { return b.waitedMs - a.waitedMs; });
    var busy = typeof opts.busy === 'boolean' ? opts.busy : (pageRunSignal() > 0);
    return { items: items, count: items.length, current: raw.current, busy: busy, enabled: !!state.master, at: now };
  }

  /** 真实点击侧边栏里的会话链接（等价用户手动打开），只允许站内会话路径 */
  function openPendingChat(href) {
    var h = String(href || '');
    if (!/^\/chat\/[a-z0-9_-]+$/i.test(h)) return false;
    var as = document.querySelectorAll('a[href]');
    for (var i = 0; i < as.length; i++) {
      if (as[i].getAttribute('href') !== h || !isVisible(as[i])) continue;
      try { realPointerClick(as[i]); } catch (e) { try { as[i].click(); } catch (e2) { return false; } }
      return true;
    }
    // v1.10.17：无 <a href> 的会话列表按 data-conversation-id / data-chat-id 点击容器兜底
    var id = h.slice('/chat/'.length);
    var nodes = document.querySelectorAll('[data-conversation-id], [data-chat-id]');
    for (var j = 0; j < nodes.length; j++) {
      var n = nodes[j];
      var nid = n.getAttribute('data-conversation-id') || n.getAttribute('data-chat-id');
      if (nid !== id || !isVisible(n)) continue;
      try { realPointerClick(n); } catch (e3) { try { n.click(); } catch (e4) { return false; } }
      return true;
    }
    return false;
  }

  /**
   * 通用结构化兜底：不依赖按钮文案白名单、弹窗 role / fixed 定位 / 类名 / 文本长度上限。
   * 只认「授权等待信号 + 成对按钮（一个拒绝 + 一个非拒绝）的紧凑卡片」，
   * 兜住豆包换文案、换 DOM、把整篇脚本塞进卡片等各类新样式。
   */
  function genericAuthCandidate() {
    var btns = collectClickables();
    var deny = null;
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (isOurPanelNode(b) || !isVisible(b)) continue;
      var lb = labelOf(b);
      if (!lb || lb.length > 20) continue;
      if (/^(拒绝|不同意|不允许|取消|稍后|暂不|deny|reject|cancel)/i.test(normLabel(stripShortcutHint(lb)))) { deny = b; break; }
    }
    if (!deny) return null;
    var node = deny.parentElement, ctx = null;
    for (var d = 0; d < 8 && node && node !== document.body && node !== document.documentElement; d++) {
      var tx = (node.innerText || node.textContent || '').trim();
      var cnt = 99;
      try { cnt = node.querySelectorAll('button, [role="button"]').length; } catch (e) { /* ignore */ }
      // v1.10.18：长脚本确认卡正文可达上万字符、容器内消息操作按钮也更多，
      // 旧上限 3000 字符 / 8 按钮会让整张卡被跳过 → 静默漏放行。
      if (tx.length >= 12 && AUTH_SIGNAL_RE.test(tx.slice(0, 20000)) && cnt >= 2 && cnt <= 12) { ctx = { node: node, text: tx }; break; }
      node = node.parentElement;
    }
    if (!ctx || isBlockedText(ctx.text)) return null;
    var inner = [];
    try { inner = Array.prototype.slice.call(ctx.node.querySelectorAll('button, [role="button"]')); } catch (e) { /* ignore */ }
    var best = null, bestScore = 0;
    for (var j = 0; j < inner.length; j++) {
      var c = inner[j];
      if (c === deny || !isVisible(c) || isOurPanelNode(c)) continue;
      var cl = labelOf(c);
      if (!cl || cl.length > 26 || GENERIC_SKIP_RE.test(cl)) continue;
      // 白命中的允许文案优先；否则按「最后一个非拒绝按钮」给兜底分（豆包卡片左拒绝右允许）
      var sc = allowLabelScore(cl) || (1 + j / 100);
      if (sc > bestScore) { bestScore = sc; best = c; }
    }
    if (!best) return null;
    var r = best.getBoundingClientRect();
    return {
      _el: best, rule: 'autoApprove', label: labelOf(best), generic: true,
      text: ctx.text.replace(/\s+/g, ' ').slice(0, 120),
      x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)
    };
  }

  /** 漏检快照：有一张「授权信号 + 拒绝按钮」的紧凑卡片、但识别不出允许按钮时才算漏检 */
  function authSignalSnapshot() {
    var btns = collectClickables(), labels = [], deny = null, allow = null;
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (isOurPanelNode(b) || !isVisible(b)) continue;
      var lb = labelOf(b);
      if (!lb || lb.length > 20) continue;
      if (labels.length < 24) labels.push(lb);
      if (!deny && /^(拒绝|不同意|不允许|deny|reject)/i.test(normLabel(stripShortcutHint(lb)))) deny = b;
      if (!allow && allowLabelScore(lb) > 0 && !isBlockedText(lb)) allow = b;
    }
    var out = { signal: '', buttons: labels, hasDeny: !!deny, hasAllow: !!allow, missed: false, blocked: '', master: !!state.master };
    if (!deny) return out;
    // 只认「含拒绝按钮的紧凑卡片」里的授权信号，避免页面历史文本/黑名单/普通确认框误报
    var node = deny.parentElement, ctx = null;
    for (var d = 0; d < 8 && node && node !== document.body && node !== document.documentElement; d++) {
      var tx = (node.innerText || node.textContent || '').trim();
      var cnt = 99;
      try { cnt = node.querySelectorAll('button, [role="button"]').length; } catch (e) { /* ignore */ }
      if (tx.length >= 12 && AUTH_SIGNAL_RE.test(tx.slice(0, 20000)) && cnt >= 2 && cnt <= 12) { ctx = tx; break; }
      node = node.parentElement;
    }
    if (!ctx) return out;
    var flat = ctx.replace(/\s+/g, ' ');
    var m = flat.slice(0, 20000).match(AUTH_SIGNAL_RE);
    out.signal = m ? flat.slice(Math.max(0, m.index - 40), m.index + 160) : '';
    out.blocked = isBlockedText(ctx);
    // v1.10.18 去静默：总开关处于自动还原窗口时也要把漏检留证，只有用户主动关闭才算「不该放行」
    out.master = !!state.master;
    out.autoPaused = !!state.autoPaused;
    out.missed = !!(m && !out.blocked && !state.userOff && !allow);
    return out;
  }

  function dialogContext(btn) {
    // 下拉菜单项（如授权模式菜单里的「全部允许」、模型菜单）绝不是授权弹窗的确认按钮，
    // 避免用户打开菜单时被误当成 allow 候选自动点击。
    try {
      if (btn && btn.closest && btn.closest('[role="menu"], [role="listbox"], [role="menubar"]')) return null;
    } catch (e) { /* ignore */ }
    var node = btn;
    var inlineCtx = null;
    for (var i = 0; i < 12 && node && node !== document.body && node !== document.documentElement; i++) {
      var text = (node.innerText || node.textContent || '').trim();
      // 上限放宽到 20000：豆包会把整篇脚本/Markdown 文档塞进确认卡（实测 4576 字符，
      // 旧上限 4000 会让整张卡片被跳过，找不到「允许一次」按钮的上下文 → 不自动放行）。
      // 安全性由「紧凑卡片」约束保证：授权问句必须在容器文本开头、且容器内按钮数 1..8。
      if (text.length > 0 && text.length <= 20000 && DIALOG_HINT.test(text)) {
        var role = (node.getAttribute && node.getAttribute('role')) || '';
        var ariaModal = node.getAttribute && node.getAttribute('aria-modal') === 'true';
        var cls = typeof node.className === 'string' ? node.className : '';
        var cs = getComputedStyle(node);
        var topLayer = false;
        try { topLayer = !!node.matches(':modal'); } catch (e) { /* ignore */ }
        var floating = (cs.position === 'fixed' || cs.position === 'absolute') &&
          (parseInt(cs.zIndex || '0', 10) >= 10 || topLayer);
        var namedDialog = /dialog|modal|confirm|permission|alert|popup|overlay|auth|grant|mask|message-box/i.test(role + ' ' + cls);
        if (role === 'dialog' || role === 'alertdialog' || ariaModal || topLayer || floating || namedDialog) {
          return { node: node, text: text };
        }
        // 内联确认卡片（豆包桌面版把「终端」确认卡直接嵌在对话流里：无 dialog role、
        // 不是 fixed 弹层、类名是 CSS Modules 哈希）——取最靠近按钮的、带授权语义的祖先作为上下文。
        // 约束：必须是「问句在卡片头部 + 紧凑卡片」（少量按钮），避免把整页布局容器里的
        // 普通按钮误当弹窗按钮。超长卡片（整篇脚本/文档，可达数千至上万字符）不再因长度被排除：
        // 只取开头 1200 字符判断问句，上下文文本仍保留全文，便于黑名单命中正文里的关键词。
        // v1.10.18：与 genericAuthCandidate 对齐（问句窗口 3000 / 按钮上限 12），
        // 长脚本卡片带消息操作按钮时也能识别为授权上下文；授权语义与黑名单约束不变。
        if (!inlineCtx && text.length >= 16 && AUTH_INTENT_RE.test(text) &&
            AUTH_QUESTION_RE.test(text.slice(0, 3000))) {
          var innerBtn = 0;
          try { innerBtn = node.querySelectorAll('button, [role="button"]').length; } catch (e) { innerBtn = 99; }
          if (innerBtn >= 1 && innerBtn <= 12) inlineCtx = { node: node, text: text };
        }
      }
      node = node.parentElement || (node.getRootNode && node.getRootNode().host);
    }
    return inlineCtx;
  }

  function matchRule(text) {
    var t = String(text || '');
    if (state.rules.autoApprove) return 'autoApprove';
    var keys = Object.keys(KEYWORDS);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (!state.rules[k]) continue;
      var kws = KEYWORDS[k];
      for (var j = 0; j < kws.length; j++) if (t.indexOf(kws[j]) !== -1) return k;
    }
    return null;
  }

  /** 放行黑名单：弹窗上下文命中任一关键词即绝不自动允许（不区分大小写）；返回命中的关键词或 '' */
  function isBlockedText(text) {
    if (!state.block || !state.block.length) return '';
    var t = String(text || '').toLowerCase();
    for (var i = 0; i < state.block.length; i++) {
      var b = String(state.block[i] || '').toLowerCase();
      if (b && t.indexOf(b) !== -1) return state.block[i];
    }
    return '';
  }

  function normLabel(s) {
    return String(s || '').replace(/[\s:：·…]/g, '').toLowerCase();
  }

  /**
   * 去掉按钮文案里的快捷键后缀，例如：
   *   「允许一次 Ctrl+Enter」→「允许一次」
   *   「拒绝 esc」→「拒绝」
   * 真实豆包/Electron 弹窗常在按钮上直接展示快捷键，必须剥掉后再匹配。
   */
  function stripShortcutHint(s) {
    return String(s || '')
      .replace(/[（(]?\s*(ctrl|control|command|cmd|alt|shift|option|⌘|⌥|⇧)?\s*\+\s*(enter|return|space|tab|esc|escape|[a-z0-9])\s*[)）]?/gi, '')
      .replace(/[（(]?\s*(enter|return|esc|escape|tab|space)\s*[)）]?/gi, '')
      .replace(/[\s·•]/g, '');
  }

  /** 计算某个按钮文案作为「允许」按钮的置信分；0 表示不是允许类按钮 */
  function allowLabelScore(label) {
    if (!label || label.length > 26) return 0;
    var raw = String(label);
    if (DENY_RE.test(normLabel(raw))) return 0;
    var clean = stripShortcutHint(raw) || raw;
    var nl = normLabel(clean);
    if (!nl || DENY_RE.test(nl)) return 0;
    var score = 0;
    for (var j = 0; j < ALLOW_LABELS.length; j++) {
      if (nl === normLabel(ALLOW_LABELS[j])) { score = 200 - j; break; }
    }
    // 「始终是允许的」「点击允许访问」这类短语，命中开头的关键字也算
    if (!score && ALLOW_PREFIX.test(clean) && clean.length <= 14) score = 20;
    return score;
  }

  /**
   * 不受 master 开关限制地探测页面上是否存在「授权弹窗」。
   * 用于 detectRunning：只要出现等待确认的授权弹窗，就视为有任务需要放行。
   * 返回 { label, text, x, y } 或 null。
   */
  function probeAuthDialog() {
    var btns = collectClickables();
    var best = null;
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (isOurPanelNode(b)) continue;
      if (!isVisible(b)) continue;
      var label = labelOf(b);
      var score = allowLabelScore(label);
      if (!score) continue;
      var ctx = dialogContext(b);
      if (!ctx) continue;
      // 必须是「授权语义」弹窗，避免把「选择登录方式/是否确定」之类普通确认框误判为需要放行
      if (!AUTH_INTENT_RE.test(ctx.text)) continue;
      if (isBlockedText(ctx.text)) continue; // 黑名单：不视为可自动放行的弹窗
      if (!best || score > best.score) {
        var r = b.getBoundingClientRect();
        best = {
          score: score, rule: 'autoApprove', label: label,
          text: ctx.text.replace(/\s+/g, ' ').slice(0, 120),
          x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)
        };
      }
    }
    if (best) delete best.score;
    if (!best) {
      // 严格识别无结果时走通用结构化兜底（换文案/换 DOM/超长正文仍能识别）
      var gp = genericAuthCandidate();
      if (gp) { delete gp._el; best = gp; }
    }
    return best;
  }

  /** 不依赖总开关的纯识别：供自动还原观察窗内的放行救援复用 */
  function findAllowCandidateRaw() {
    var btns = collectClickables();
    var best = null;
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (isOurPanelNode(b)) continue;
      if (!isVisible(b)) continue;
      var label = labelOf(b);
      var score = allowLabelScore(label);
      if (!score) continue;
      var ctx = dialogContext(b);
      if (!ctx) continue;
      if (isBlockedText(ctx.text) || isBlockedText(label)) continue; // 黑名单：绝不自动允许
      var rule = matchRule(ctx.text);
      if (!rule) continue;
      if (!best || score > best.score) {
        var r = b.getBoundingClientRect();
        best = {
          _el: b,
          score: score, rule: rule, label: label,
          text: ctx.text.replace(/\s+/g, ' ').slice(0, 120),
          x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)
        };
      }
    }
    if (!best) {
      var g = genericAuthCandidate();
      if (g) { delete g.generic; best = g; }   // 保留 _el 供 DOM 兜底点击使用
    }
    if (best) {
      lastCandEl = best._el || null;
      lastCandSig = best.rule + '|' + best.label + '|' + String(best.text || '').slice(0, 60);
      delete best._el;
      delete best.score;
      // 页面处于后台标签 / 窗口最小化（hidden）时，CDP 坐标鼠标点击可能被浏览器丢弃，
      // 由守护进程优先走 DOM 直点，保证非前台也能自动放行。
      best.background = (typeof document !== 'undefined' && document.visibilityState === 'hidden');
    }
    return best;
  }

  /**
   * v1.10.18 放行真空根治：
   * 自动增强还原为「待命」后的 15 秒观察窗内，若页面又出现授权卡片（运行信号抖动导致的假结束），
   * 立即恢复全开并放行，同时记 autoRescues；用户手动关闭总开关（userOff）时绝不救回。
   */
  function findAllowCandidate() {
    if (state.master) return findAllowCandidateRaw();
    if (!state.autoPaused || state.userOff || !state.autoOnRun) return null;
    var rescue = findAllowCandidateRaw();
    if (!rescue) return null;
    setAllRules(true);
    state.autoArmed = true;
    state.prev = { master: false, rules: {} };
    state.autoPaused = false;
    state.pausedAt = 0;
    state.idleTicks = 0;
    state.stats.autoRescues = (state.stats.autoRescues || 0) + 1;
    addLog('info', '自动还原观察窗内检测到授权弹窗：已救回放行');
    rescue.rescued = true;
    return rescue;
  }

  /** 上一次找到的候选允许按钮是否还在页面上（用于验证某次点击是否真的生效） */
  function allowCandidateStillThere(sig) {
    // sig 是守护进程本轮候选的签名。页面侧任何一次 findAllowCandidate()（诊断、探测、下一轮轮询）
    // 都会刷新 lastCandEl；传入 sig 后先按签名重新定位，避免点到另一张卡片。
    if (sig && lastCandSig !== sig) findAllowCandidate();
    var el = lastCandEl;
    if (el && el.isConnected && (!sig || lastCandSig === sig)) {
      try { if (isVisible(el)) return true; } catch (e) { /* ignore */ }
    }
    // 点击可能触发框架重渲染换了节点：重新探测一次，只有「同一张卡片的同一候选」才算还在。
    // 否则连续出现两张授权卡片时，重扫会把 lastCandEl 换成新卡片的按钮，
    // 让本次点击流程的 DOM 兜底误点新卡片、且新卡片不会被记审计。
    var wantSig = sig || lastCandSig;
    var again = findAllowCandidate();
    if (!again || lastCandSig !== wantSig) {
      lastCandEl = el;
      lastCandSig = wantSig;
      return false;
    }
    return true;
  }

  /**
   * 直接对按钮派发完整 DOM 点击事件（不依赖坐标/命中测试）。
   * 用于桌面端「鼠标点不动」或存在透明遮挡层、CDP 坐标点击落空的情况。
   */
  function clickAllowCandidateDom(sig) {
    if (sig && lastCandSig !== sig) findAllowCandidate();
    if (sig && lastCandSig !== sig) return false;
    var el = lastCandEl;
    if (!el || !el.isConnected) return false;
    try { if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* ignore */ }
    try { if (el.focus) el.focus(); } catch (e) { /* ignore */ }
    try { realPointerClick(el); return true; } catch (e) { /* ignore */ }
    try { el.click(); return true; } catch (e) { /* ignore */ }
    return false;
  }

  /** 三种点击方式都失败时调用：记录告警并提示用户（可能是豆包要求手机端确认） */
  function markAllowFailed(text, label) {
    state.stats.allowStuck = (state.stats.allowStuck || 0) + 1;
    state.stats.lastAllowStuckAt = Date.now();
    addLog('warn', '授权弹窗自动点击未生效（可能需手机端确认）：' + String(text || '').slice(0, 60));
    try { toast(L('⚠ 桌面端未响应，请用手机豆包确认授权', '⚠ Desktop did not respond — confirm authorization in mobile Doubao')); } catch (e) { /* ignore */ }
    persist();
    return true;
  }

