'use strict';

/**
 * v2.3.0 行为级测试：完整双语与无障碍复审
 * （双语提示覆盖、AA 对比度、ARIA 语义、键盘焦点、可叠加 toast、reduced-motion）。
 * 运行：node test/test-v230.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const theme = require('../src/theme');

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }

const rendererDir = path.join(__dirname, '..', 'src', 'renderer');
const files = fs.readdirSync(rendererDir).filter(f => f.endsWith('.js')).sort();
const sources = Object.fromEntries(files.map(f => [f, fs.readFileSync(path.join(rendererDir, f), 'utf8')]));
const allSource = files.map(f => sources[f]).join('\n');
const inject = fs.readFileSync(path.join(__dirname, '..', 'src', 'inject.js'), 'utf8');

/* 1. 主题元数据双语：外观、壁纸预设、强调色均同时提供 label 与 labelEn */
for (const [name, dict] of Object.entries({ modes: theme.MODES, presets: theme.WALLPAPER_PRESETS, accents: theme.ACCENT_PRESETS })) {
  for (const [key, v] of Object.entries(dict)) {
    assert(typeof v.label === 'string' && v.label.trim(), `${name}.${key} 缺少中文标签`);
    assert(typeof v.labelEn === 'string' && /[A-Za-z]/.test(v.labelEn), `${name}.${key} 缺少英文标签`);
  }
}
assert(inject.includes('labelEn'), '注入产物应包含壁纸预设英文标签');
assert(inject.includes('meta.presets[k].labelEn'), '壁纸预设按钮应走双语标签');
ok('双语元数据：外观/壁纸预设/强调色均含中英标签，预设按钮双语渲染');

/* 2. 用户可见文案双语静态审计：toast/done/fail/prompt/confirm/aria-label/title/textContent 中不得残留裸中文 */
{
  const hits = [];
  for (const [f, src] of Object.entries(sources)) {
    src.split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\/\*|\*)/.test(line)) return;
      if (/(toast\(|done\(|fail\(|prompt\(|confirm\(|alert\(|aria-label=|\.title\s*=|setAttribute\('title'|setAttribute\('aria-label'|textContent\s*=)/.test(line)
        && /[\u4e00-\u9fa5]/.test(line) && !/L\(/.test(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepStrictEqual(hits, [], '存在未走 L() 的用户可见中文：\n' + hits.join('\n'));
}
ok('完整双语：交互提示、确认/输入框与无障碍名称 0 处未翻译中文硬编码');

/* 3. AA 对比度：深色与浅色 --dd-dim / --dd-mut 相对背景 ≥ 4.5:1，开关滑块 ≥ 3:1 */
function hexToRgb(h) { return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255); }
function lum(h) {
  const c = hexToRgb(h).map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
const css = sources['00-core.js'];
const darkHost = css.match(/:host\{all:initial;([^']+)\}/);
const lightHost = css.match(/:host\(\.dd-light\)\{([^']+)\}/);
assert(darkHost && lightHost, '应能解析深浅两套 CSS 变量');
function token(str, key) {
  const m = str.match(new RegExp('--dd-' + key + ':(#[0-9a-fA-F]{6})'));
  assert(m, '缺少 CSS 变量 --dd-' + key);
  return m[1];
}
for (const [label, host] of [['深色', darkHost[1]], ['浅色', lightHost[1]]]) {
  const bg = token(host, 'bg'), bg2 = token(host, 'bg2');
  for (const k of ['mut', 'dim', 'txt', 'txt2']) {
    assert(contrast(token(host, k), bg) >= 4.5, `${label} --dd-${k} 相对背景应达 AA 4.5:1`);
    assert(contrast(token(host, k), bg2) >= 4.5, `${label} --dd-${k} 相对卡片背景应达 AA 4.5:1`);
  }
}
const checkedTrack = css.match(/\.dd-sw input:checked\+\.dd-track\{background:linear-gradient\(135deg,(#[0-9a-fA-F]{6})/);
assert(checkedTrack && contrast('#ffffff', checkedTrack[1]) >= 3, '开关勾选态滑块与白色圆点应达非文本 3:1');
ok('无障碍对比度：深浅主题文字色 ≥ 4.5:1（AA）、开关滑块 ≥ 3:1');

/* 4. 焦点与动效：全控件 focus-visible 焦点环、reduced-motion、强调色前景用于徽标 */
assert(css.includes('.dd-alert-cancel:focus-visible') && css.includes('.dd-sw:focus-within .dd-track'));
assert(css.includes('.dd-login-card button:focus-visible') && css.includes('.dd-resize:focus-visible'));
assert(css.includes('@media (prefers-reduced-motion:reduce)'));
assert(css.includes('.dd-fab-n{') && css.includes('color:var(--dd-accent-fg,#fff)'));
ok('焦点与动效：全交互控件可见焦点环、减弱动效媒体查询、徽标前景随强调色对比');

/* 5. toast 可叠加且可被读屏播报，teardown 清理容器 */
assert(css.includes('.dd-toast-stack{') && css.includes('flex-direction:column'));
assert(inject.includes("toastStack.setAttribute('aria-live', 'polite')"));
assert(inject.includes("toastStack.setAttribute('role', 'status')"));
assert(inject.includes('while (items.length > 3) dom.toastStack.removeChild(items[0])'), 'toast 应可叠加并限制最多 3 条');
assert(inject.includes('dom.toastStack.innerHTML = \'\'; dom.toastStack = null;'), 'teardown 应清理 toast 容器');
ok('toast：右上可叠加（≤3 条、2.6s 自动移除）、aria-live 播报、卸载清理');

/* 6. ARIA 语义：宿主/面板/标签栏/标签/开关/模态对话框/悬浮球 */
assert(inject.includes("host.setAttribute('role', 'region')") && inject.includes("host.setAttribute('aria-label'"));
assert(inject.includes("panel.id = 'dbflow-panel'") && inject.includes("body.id = 'dbflow-body'"));
assert(inject.includes("fab.setAttribute('aria-expanded', 'false')") && inject.includes("fab.setAttribute('aria-controls', 'dbflow-panel')"));
assert(inject.includes("tabBar.setAttribute('aria-label'") && inject.includes("subBar.setAttribute('aria-label'"));
assert(inject.includes("role=\"tab\" aria-selected=\"' + (curG === g.key ? 'true' : 'false') + '\" aria-controls=\"dbflow-body\""));
assert(inject.includes('aria-selected="\' + (ui.tab === k ? \'true\' : \'false\') + \'" aria-controls="dbflow-body"'));
assert(inject.includes("loginModal.setAttribute('role', 'dialog')") && inject.includes("loginModal.setAttribute('aria-modal', 'true')"));
assert(inject.includes("loginModal.setAttribute('aria-labelledby', 'dd-login-title')"));
assert(inject.includes("inp.setAttribute('role', 'switch')") && inject.includes("inp.setAttribute('aria-checked'"));
assert(inject.includes('a11yAnnotate(body)') && inject.includes('a11yAnnotate(tabBar)'));
assert(inject.includes('function syncStaticAria()') && sources['06-panel.js'].includes('    syncStaticAria();'), '静态 ARIA 名称应随语言同步');
ok('ARIA 语义：region/tablist/tab/tabpanel/switch/dialog 与动态控件自动命名');

/* 7. 键盘与焦点管理：Esc 先关对话框再收面板、焦点归还悬浮球、打开对话框聚焦首个单选项 */
assert(inject.includes('function openLoginModal()') && inject.includes('function closeLoginModal()'));
assert(inject.includes('lastModalFocus = document.activeElement') && inject.includes('lastModalFocus.focus()'));
assert(inject.includes("loginModal.querySelector('input[name=\"dd-login-mode\"]')"));
assert(inject.includes('if (closePanel()) {'), 'Esc 应走 closePanel 关闭面板');
assert(inject.includes('try { if (fab.focus) fab.focus(); }'), '关闭面板应把焦点还给悬浮球');
assert(inject.includes("if (act === 'acc-login') {\n      if (dom.loginModal) openLoginModal();"));
ok('键盘焦点：Esc 分层关闭、模态框自动聚焦与焦点还原、面板关闭焦点归位');

/* 8. 离线/加载态与分组状态文案双语 */
assert(sources['06-panel.js'].includes("L('本地服务未连接：', 'Local API offline: ')"));
assert(sources['06-panel.js'].includes("L('加载中…', 'Loading…')"));
assert(sources['06-panel.js'].includes("L('将在 ', 'Will ')"));
assert(sources['06-panel.js'].includes('L(pActZh, pActEn)') && sources['06-panel.js'].includes('L(pReasonZh, pReasonEn)'));
assert(sources['06-panel.js'].includes("L('豆Flow · 点击展开面板（按住可拖动）'"));
assert(sources['05-enhance.js'].includes("L('⑂ 从此分叉', '⑂ Fork here')"));
ok('双语补漏：离线/加载/关机倒计时/悬浮球提示/页面增强按钮全部中英对应');

/* 9. 语言热同步：外部改 config.lang 后端轮询探测到变化即重绘标签与内容 */
assert(sources['00-core.js'].includes('var langChanged = prevLang !== ui.lang;'));
assert(sources['00-core.js'].includes('if (!silent || langChanged)'));
assert(sources['00-core.js'].includes('if (langChanged && typeof renderActive === \'function\')'));
assert(sources['09-api.js'].includes('openPanel: function () { openPanel(); return true; }'));
const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
assert(serverSrc.includes('prevLang !== body.lang') && serverSrc.includes('window.__DBFLOW__.refresh'));
ok('语言热同步：config.lang 变化即时 CDP 推送 + 自动重绘标签与面板');

console.log('\n全部通过 ✓（共 ' + passed + ' 项）');
