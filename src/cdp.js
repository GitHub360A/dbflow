'use strict';

/**
 * 极简 Chrome DevTools Protocol 客户端（零依赖，Node 22+ 内置 WebSocket）。
 *
 * 豆包桌面端是 Chromium 内核，用 --remote-debugging-port 启动后可从这里连进去。
 * 注意：Node 内置 WebSocket 不会自动携带 Origin 头（豆包会拒绝带 Origin 的握手），
 * 所以不要给 WebSocket 加任何自定义 headers（也不要开 --remote-allow-origins=*）。
 */

const DEFAULT_TIMEOUT = 8000;

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.closed = false;
  }

  connect() {
    if (typeof WebSocket === 'undefined') {
      return Promise.reject(new Error('需要 Node.js 22+（内置 WebSocket）。当前 Node: ' + process.version));
    }
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch (e) { /* ignore */ }
        reject(new Error('CDP WebSocket 连接超时'));
      }, DEFAULT_TIMEOUT);

      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(this);
      }, { once: true });

      ws.addEventListener('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('CDP WebSocket 连接失败（该页面 target 可能已关闭）'));
      }, { once: true });

      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
        } catch (e) { return; }
        if (msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        }
      });

      ws.addEventListener('close', () => {
        this.closed = true;
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('CDP 连接已关闭'));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params) {
    params = params || {};
    if (this.closed || !this.ws) return Promise.reject(new Error('CDP 未连接'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP 调用超时: ' + method));
      }, DEFAULT_TIMEOUT);
      this.pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      try {
        this.ws.send(JSON.stringify({ id: id, method: method, params: params }));
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression: expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true
    });
    if (r && r.exceptionDetails) {
      const ex = r.exceptionDetails.exception;
      throw new Error((ex && (ex.description || ex.value)) || r.exceptionDetails.text || '页面脚本执行异常');
    }
    return r && r.result ? r.result.value : undefined;
  }

  /** 真实鼠标点击（一般 JS .click() 也能用，但对部分豆包控件必须走 Input 事件） */
  async clickAt(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x, y: y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x, y: y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x, y: y, button: 'left', clickCount: 1 });
  }

  /**
   * 发送 Ctrl+Enter 快捷键（modifiers: 2 = Ctrl）。
   * 有些确认弹窗（例如豆包「终端」卡片）按钮上标注了「允许一次 Ctrl+Enter」，
   * 鼠标点击无响应时可走这个快捷键兜底。
   */
  async pressCtrlEnter() {
    const k = { modifiers: 2, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, k));
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, k));
  }

  close() {
    this.closed = true;
    try { if (this.ws) this.ws.close(); } catch (e) { /* ignore */ }
  }
}

/** 列出调试端口下所有可注入的页面 target（host 默认本机回环，可指向容器/另一台机器） */
async function listTargets(port, host) {
  // v1.8.8：加超时，避免调试端口半开/无响应时 fetch 永久挂起，
  // 把 daemon.tickBusy 锁死导致整个守护循环（含豆包自愈）停摆。
  const res = await fetch('http://' + (host || '127.0.0.1') + ':' + port + '/json/list', { signal: AbortSignal.timeout(1500) });
  if (!res.ok) throw new Error('调试端口返回 HTTP ' + res.status);
  const arr = await res.json();
  if (!Array.isArray(arr)) return [];
  return arr.filter(function (t) {
    return t.type === 'page' &&
      t.webSocketDebuggerUrl &&
      t.url &&
      !/^(about:|devtools:|chrome-extension:|chrome:|edge:|file:)/i.test(t.url);
  });
}

/** 轮询等待调试端口就绪 */
async function waitForPort(port, timeoutMs, onTick, host) {
  const start = Date.now();
  timeoutMs = timeoutMs || 20000;
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch('http://' + (host || '127.0.0.1') + ':' + port + '/json/version');
      if (res.ok) {
        const info = await res.json();
        return info;
      }
    } catch (e) { /* 端口还没起来 */ }
    if (onTick) onTick(Math.round((Date.now() - start) / 1000));
    await sleep(500);
  }
  throw new Error('等待调试端口 ' + port + ' 超时（' + Math.round(timeoutMs / 1000) + 's）');
}

module.exports = { CDP: CDP, listTargets: listTargets, waitForPort: waitForPort, sleep: sleep };
