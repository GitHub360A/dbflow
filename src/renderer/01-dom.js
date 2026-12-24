  /* ============ 页面侧 DOM 工具 ============ */

  function isVisible(e) {
    if (!e || !e.isConnected) return false;
    var r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    var s = getComputedStyle(e);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    return true;
  }
  function labelOf(e) { return (e.innerText || e.textContent || '').replace(/\s+/g, ''); }

  // 真实豆包（v2.40.x）输入框：div[data-testid="chat_input_input"] 内的 tiptap ProseMirror contenteditable
  var COMPOSER_SELECTORS = [
    '[data-testid="chat_input_input"] [contenteditable="true"]',
    '[data-testid="chat_input_input"][contenteditable="true"]',
    'textarea', '[contenteditable="true"]', 'input[type="text"]'
  ];
  function findComposer() {
    for (var i = 0; i < COMPOSER_SELECTORS.length; i++) {
      var list = document.querySelectorAll(COMPOSER_SELECTORS[i]);
      for (var j = 0; j < list.length; j++) {
        if (list[j].closest('#dbflow-host')) continue;
        if (isVisible(list[j])) return list[j];
      }
    }
    return null;
  }

  function getComposerText() {
    var c = findComposer();
    if (!c) return '';
    return c.tagName === 'TEXTAREA' || c.tagName === 'INPUT' ? c.value : (c.innerText || '');
  }

  function setComposerText(text) {
    var c = findComposer();
    if (!c) return false;
    text = String(text == null ? '' : text);
    if (c.tagName === 'TEXTAREA' || c.tagName === 'INPUT') {
      var proto = c.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(c, text); else c.value = text;
      c.dispatchEvent(new Event('input', { bubbles: true }));
      c.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      c.focus();
      try {
        var range = document.createRange();
        range.selectNodeContents(c);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        if (!document.execCommand('insertText', false, text)) c.textContent = text;
      } catch (e) { c.textContent = text; }
      c.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  }

  function clearComposer() {
    var c = findComposer();
    if (!c) return false;
    if (c.tagName === 'TEXTAREA' || c.tagName === 'INPUT') {
      var proto = c.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(c, ''); else c.value = '';
      c.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      c.textContent = '';
      c.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  }

  /**
   * 真实豆包（v2.40.x）发送按钮：[data-testid="chat_input_send_button"]（aria-label=发送）。
   * 输入框为空时按钮尺寸 0×0 且 disabled；输入文字后才变成 36×36 可点击。
   */
  function findSendButton() {
    var real = document.querySelector('[data-testid="chat_input_send_button"]');
    if (real && !real.closest('#dbflow-host') && isVisible(real) &&
        !real.disabled && real.getAttribute('aria-disabled') !== 'true') return real;
    var btns = document.querySelectorAll('button, [role="button"]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (b.closest('#dbflow-host')) continue;
      if (b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
      if (!isVisible(b)) continue;
      var t = labelOf(b);
      if (/^(发送|send)$/i.test(t) || /^(发送|send)$/i.test(b.getAttribute('aria-label') || '')) return b;
    }
    return null;
  }

  function pressEnterToSend(c) {
    try {
      c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      c.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    } catch (e) { /* ignore */ }
  }

  function sendMessage(text) {
    if (!setComposerText(text)) return { ok: false, error: '找不到输入框' };
    var btn = findSendButton();
    if (btn) { btn.click(); return { ok: true, via: 'button' }; }
    var c = findComposer();
    // 真实豆包：ProseMirror 收到文字后 React 才异步渲染出发送按钮（[data-testid="chat_input"] 存在即走等待逻辑）
    if (document.querySelector('[data-testid="chat_input"], [data-testid="chat_input_send_button"]')) {
      return new Promise(function (resolve) {
        var tries = 0;
        var timer = setInterval(function () {
          tries++;
          var b = findSendButton();
          if (b) {
            clearInterval(timer);
            b.click();
            resolve({ ok: true, via: 'button', waitedMs: tries * 80 });
            return;
          }
          if (tries >= 15) {
            clearInterval(timer);
            var cc = findComposer();
            if (cc) { pressEnterToSend(cc); resolve({ ok: true, via: 'enter' }); }
            else resolve({ ok: false, error: '找不到发送按钮' });
          }
        }, 80);
      });
    }
    if (c) {
      pressEnterToSend(c);
      return { ok: true, via: 'enter' };
    }
    return { ok: false, error: '找不到发送按钮' };
  }

  /** 真实豆包会话列表项（v2.40.x）：[data-testid="conversation-list-v2-item"][data-conversation-id]，
   *  标题有多个可见/隐藏重复 span（内层真实标题 + aria-hidden 的滚动副本），innerText 首行即干净标题。 */
  function conversationTitleOf(n) {
    var firstLine = '';
    try {
      firstLine = String(n.innerText || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean)[0] || '';
    } catch (e) { /* ignore */ }
    firstLine = firstLine.replace(/\s*(待确认|运行中|已完成|生成中|进行中)\s*$/, '').trim();
    if (firstLine) return firstLine;
    // 兜底：取可见的、aria-hidden 不为 true 的叶子 span 文本
    var spans = n.querySelectorAll('span');
    var best = '';
    for (var i = 0; i < spans.length; i++) {
      var s = spans[i];
      if (s.children.length) continue;
      if (s.getAttribute('aria-hidden') === 'true') continue;
      if (!isVisible(s)) continue;
      var t = (s.textContent || '').trim();
      if (t && !best) best = t;
    }
    return best.replace(/\s*(待确认|运行中|已完成|生成中|进行中)\s*$/, '').trim();
  }

  function listConversations() {
    var out = [];
    var seen = {};
    var nodes = document.querySelectorAll('[data-testid="conversation-list-v2-item"], [data-conversation-id], [data-conv-id], .conversation-item, nav [role="listitem"]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.closest('#dbflow-host')) continue;
      var id = n.getAttribute('data-conv-id') || n.getAttribute('data-conversation-id') || n.getAttribute('data-id') || '';
      if (!id) {
        var a = n.querySelector && n.querySelector('a[id^="conversation_"]');
        if (a) id = a.id.replace(/^conversation_/, '');
      }
      var realItem = n.getAttribute('data-testid') === 'conversation-list-v2-item' || n.hasAttribute('data-conversation-id');
      var title = realItem ? conversationTitleOf(n) : (n.getAttribute('data-conv-title') || n.textContent || '').trim().replace(/\s+/g, ' ');
      if (!title) continue;
      if (!id) id = 'conv-' + title.slice(0, 12);
      if (seen[id]) continue;
      seen[id] = 1;
      out.push({ id: id, title: title.slice(0, 80) });
    }
    return out;
  }

  function getTranscript() {
    var out = [];
    var nodes = document.querySelectorAll('[data-message-role], .message-item');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.closest('#dbflow-host')) continue;
      var role = n.getAttribute('data-message-role') || (n.classList.contains('assistant') ? 'assistant' : 'user');
      var text = (n.innerText || n.textContent || '').trim();
      if (text) out.push({ role: role, text: text.slice(0, 4000) });
    }
    return out;
  }

  /* ---------- 模型选择：兼容模拟页（[data-model-trigger]）与真实豆包 v2.40.x（Radix 下拉） ---------- */

  function normModel(s) { return String(s || '').replace(/[\s·•]+/g, '').toLowerCase(); }

  /** 合成完整鼠标指针序列（真实豆包 Radix 下拉只响应 pointerdown，单靠 el.click() 打不开） */
  function realPointerClick(el) {
    var r = el.getBoundingClientRect();
    var base = {
      bubbles: true, cancelable: true, view: window,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
      button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true
    };
    try { el.dispatchEvent(new PointerEvent('pointerdown', base)); } catch (e) { /* ignore */ }
    el.dispatchEvent(new MouseEvent('mousedown', base));
    try { el.dispatchEvent(new PointerEvent('pointerup', base)); } catch (e) { /* ignore */ }
    el.dispatchEvent(new MouseEvent('mouseup', base));
    el.dispatchEvent(new MouseEvent('click', base));
  }

  /** 展开中的模型菜单项（真实豆包：role=menu 内 role=menuitem[data-slot=dropdown-menu-item]，排除子菜单入口） */
  function visibleModelMenuItems() {
    var menus = document.querySelectorAll('[role="menu"]');
    var out = [];
    for (var i = 0; i < menus.length; i++) {
      var m = menus[i];
      if (m.closest('#dbflow-host')) continue;
      if (!isVisible(m)) continue;
      var items = m.querySelectorAll('[role="menuitem"], [role="option"]');
      for (var j = 0; j < items.length; j++) {
        var it = items[j];
        if (it.getAttribute('data-slot') === 'dropdown-menu-sub-trigger') continue;
        if (it.getAttribute('aria-haspopup') === 'menu') continue; // 「推理强度 自动」等二级入口不是模型
        if (isVisible(it)) out.push(it);
      }
    }
    return out;
  }

  /** 模型项显示名：真实豆包把名字放在 div.w-max.whitespace-nowrap，右侧是「限时优惠 0.05x / 更新」徽标 */
  function modelMenuItemName(it) {
    if (!it || it.nodeType !== 1) return '';
    var el = it.querySelector && it.querySelector('.w-max.whitespace-nowrap');
    if (el && (el.textContent || '').trim()) return el.textContent.trim();
    var named = it.getAttribute('data-model-name') || it.getAttribute('data-model');
    if (named) return named;
    var t = (it.innerText || it.textContent || '').replace(/\s+/g, ' ').trim();
    return t.replace(/\s+[\d.]+\s*x\s*$/i, '').replace(/\s+\d{2,4}\s*更新\s*$/i, '').replace(/\s*(限时优惠|更新)\s*$/, '').trim();
  }

  function readModelMenuNames() {
    var items = visibleModelMenuItems();
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var n = modelMenuItemName(items[i]);
      if (n && out.indexOf(n) === -1) out.push(n);
    }
    return out;
  }

  function closeRealMenu() {
    try {
      var items = visibleModelMenuItems();
      var ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true });
      if (items[0]) items[0].dispatchEvent(ev);
      document.dispatchEvent(ev);
    } catch (e) { /* ignore */ }
    try {
      var bd = document.body || document.documentElement;
      var base = { bubbles: true, cancelable: true, clientX: 5, clientY: 400, button: 0 };
      try { bd.dispatchEvent(new PointerEvent('pointerdown', base)); } catch (e) { bd.dispatchEvent(new MouseEvent('pointerdown', base)); }
      bd.dispatchEvent(new MouseEvent('mousedown', base));
    } catch (e) { /* ignore */ }
  }

  function scanModels() {
    // 1) 已展开的真实豆包菜单
    var fromMenu = readModelMenuNames();
    if (fromMenu.length) return fromMenu;
    // 2) 旧式 / 模拟页：静态 DOM 列表（[data-model-name]）
    var out = [];
    var seen = {};
    var nodes = document.querySelectorAll('[data-model-name], [role="option"][data-model]');
    for (var i = 0; i < nodes.length; i++) {
      var n = modelMenuItemName(nodes[i]);
      if (n && !seen[n]) { seen[n] = 1; out.push(n); }
    }
    if (out.length) return out;
    // 3) 真实豆包：临时展开模型下拉读取后关闭（异步）
    var realTrigger = document.querySelector('[data-testid="chat_input_action_model"]');
    if (realTrigger) {
      return new Promise(function (resolve) {
        var start = Date.now();
        realPointerClick(realTrigger);
        var timer = setInterval(function () {
          var names = readModelMenuNames();
          if (names.length) {
            clearInterval(timer);
            closeRealMenu();
            resolve(names);
            return;
          }
          if (Date.now() - start > 1600) {
            clearInterval(timer);
            closeRealMenu();
            var t = (realTrigger.innerText || '').replace(/\s+/g, ' ').trim();
            resolve(t ? [t] : []);
          }
        }, 80);
      });
    }
    var sel = document.querySelector('[data-model-trigger], [class*="model-switch"]');
    if (sel) out.push((sel.textContent || '').trim());
    return out;
  }

  function switchModelReal(trigger, name, want) {
    return new Promise(function (resolve) {
      var start = Date.now();
      var done = false;
      function finish(r) { if (!done) { done = true; resolve(r); } }
      function pickFromMenu() {
        var items = visibleModelMenuItems();
        if (!items.length) return false;
        var names = items.map(modelMenuItemName);
        var exact = null, fuzzy = null;
        for (var i = 0; i < items.length; i++) {
          var nm = normModel(modelMenuItemName(items[i]));
          if (!nm) continue;
          if (nm === want && !exact) exact = items[i];
          else if (!fuzzy && (nm.indexOf(want) !== -1 || want.indexOf(nm) !== -1)) fuzzy = items[i];
        }
        var hit = exact || fuzzy;
        if (!hit) {
          closeRealMenu();
          finish({ ok: false, error: '模型列表里没有「' + name + '」', found: names });
          return true;
        }
        if (hit.getAttribute('data-model-selected') === 'true') {
          closeRealMenu();
          finish({ ok: true, already: true, picked: modelMenuItemName(hit) });
          return true;
        }
        var picked = modelMenuItemName(hit);
        realPointerClick(hit);
        setTimeout(function () {
          finish({ ok: true, picked: picked, trigger: (trigger.innerText || '').replace(/\s+/g, ' ').trim() });
        }, 260);
        return true;
      }
      if (pickFromMenu()) return;
      realPointerClick(trigger);
      var timer = setInterval(function () {
        if (pickFromMenu()) { clearInterval(timer); return; }
        if (Date.now() - start > 1800) {
          clearInterval(timer);
          closeRealMenu();
          finish({ ok: false, error: '模型菜单没有展开（真实豆包需按实际 DOM 校准）', found: readModelMenuNames() });
        }
      }, 80);
    });
  }

  function switchModel(name) {
    if (!name) return { ok: false, error: '缺少模型名' };
    var want = normModel(name);
    var realTrigger = document.querySelector('[data-testid="chat_input_action_model"]');
    if (realTrigger) return switchModelReal(realTrigger, name, want);
    var trigger = document.querySelector('[data-model-trigger]');
    if (!trigger) return { ok: false, error: '页面上没有模型选择器（真实豆包需按实际 DOM 校准）', found: scanModels() };
    if (normModel(labelOf(trigger)).indexOf(want) !== -1) return { ok: true, already: true };
    trigger.click();
    var nodes = document.querySelectorAll('[data-model-name], [role="option"]');
    var names = [];
    var exact = null;
    for (var i = 0; i < nodes.length; i++) {
      var label = modelMenuItemName(nodes[i]);
      names.push(label);
      if (normModel(label) === want && !exact) exact = nodes[i];
    }
    if (exact) { exact.click(); return { ok: true, picked: modelMenuItemName(exact) }; }
    for (var j = 0; j < nodes.length; j++) {
      var lb = modelMenuItemName(nodes[j]);
      if (normModel(lb).indexOf(want) !== -1 || want.indexOf(normModel(lb)) !== -1) {
        nodes[j].click();
        return { ok: true, picked: lb };
      }
    }
    return { ok: false, error: '模型列表里没有「' + name + '」', found: names };
  }

  /** 真实豆包「新对话」按钮文案带快捷键后缀（如「新对话 Ctrl Shift K」），剥掉快捷键后再匹配 */
  function isNewChatLabel(raw) {
    var lb = String(raw || '').replace(/\s+/g, '');
    return /^(新对话|新建对话|开启新对话|新建会话|newchat)(ctrl|control|command|cmd|shift|alt|option|win|⌃|⌘|⇧|⌥|[+]|[a-z0-9])*$/i.test(lb);
  }

  function findNewChatButton() {
    // 真实豆包 v2.40.x：data-testid="create_conversation_button" 内 role="button"
    var pref = document.querySelector('[data-testid="create_conversation_button"] [role="button"]') ||
      document.querySelector('[data-testid="create_conversation_button"]');
    if (pref && !pref.closest('#dbflow-host') && isVisible(pref)) return pref;
    var btns = document.querySelectorAll('button, [role="button"], a');
    for (var i = 0; i < btns.length; i++) {
      if (btns[i].closest('#dbflow-host')) continue;
      if (!isVisible(btns[i])) continue;
      if (isNewChatLabel(labelOf(btns[i]))) return btns[i];
    }
    return null;
  }

  function startNewChatWith(text) {
    var newBtn = findNewChatButton();
    if (newBtn) newBtn.click();
    return new Promise(function (resolve) {
      setTimeout(function () {
        Promise.resolve(sendMessage(text)).then(function (r) {
          resolve(r && r.ok ? { ok: true } : (r || { ok: false, error: '发送失败' }));
        });
      }, 160);
    });
  }

