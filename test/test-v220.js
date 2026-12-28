'use strict';

/**
 * v2.2.0 行为级测试：主题增强（自定义强调色 / 本地壁纸元信息与 IndexedDB 边界 / 面板与页面主题分离）。
 * 运行：node test/test-v220.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const theme = require('../src/theme');

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }

/* 1. 强调色归一化与调色板：格式容错、对比前景色自动选择、非法输入回退 */
assert.strictEqual(theme.normalizeAccent('#ABC'), '#aabbcc');
assert.strictEqual(theme.normalizeAccent('3b82f6'), '#3b82f6');
assert.strictEqual(theme.normalizeAccent('  #FF5A5F '), '#ff5a5f');
for (const bad of ['', 'red', '#12', '#12345', '#gggggg', 'rgb(1,2,3)', null, undefined]) {
  assert.strictEqual(theme.normalizeAccent(bad), '', '非法强调色应返回空串: ' + String(bad));
}
const blue = theme.accentPalette('#3b82f6');
assert.strictEqual(blue.accent, '#3b82f6');
assert(/^#[0-9a-f]{6}$/.test(blue.accent2) && blue.accent2 !== blue.accent, '渐变端 accent2 应为合法的更亮颜色');
assert.strictEqual(blue.accentFg, '#ffffff');
assert(blue.shadow.includes('59,130,246'));
assert.strictEqual(theme.accentPalette('#ffeeaa').accentFg, '#111827', '浅色强调色应使用深色前景保证对比度');
assert.strictEqual(theme.accentPalette('#000000').accentFg, '#ffffff');
assert.strictEqual(theme.accentPalette('zz'), null);
assert.strictEqual(theme.accentPalette(''), null);
ok('强调色：格式归一化、渐变端与对比前景色自动计算、非法输入回退');

/* 2. 主题 CSS：强调色变量/选中色、本地壁纸图片与视频分支、未接管时不输出任何规则 */
const cssDark = theme.buildThemeCss({ takeOver: true, mode: 'dark', accent: '#3b82f6' });
assert(cssDark.includes('html.dd-theme{--dd-flow-accent:#3b82f6;'), '应输出强调色变量');
assert(cssDark.includes('::selection{background:#3b82f6 !important;color:#ffffff !important;}'), '应输出选区强调色与对比前景');
assert(!cssDark.includes('textarea') && !cssDark.includes('button{'), '不得覆盖豆包原生按钮/输入框样式');
assert.strictEqual(theme.buildThemeCss({ takeOver: false, mode: 'dark', accent: '#3b82f6' }), '', '未接管主题时不输出 CSS');
const cssNoAccent = theme.buildThemeCss({ takeOver: true, mode: 'light' });
assert(!cssNoAccent.includes('--dd-flow-accent'), '未设置强调色时不输出变量');

const cssLocalImage = theme.buildThemeCss({ takeOver: true, mode: 'dark', wallpaper: { type: 'local', value: 'w-abc12345', kind: 'image' } });
assert(cssLocalImage.includes('background-color:transparent !important;background-image:none !important;'), '本地图片应清空 body 背景交由页面叠加 blob');
assert(!cssLocalImage.includes('#dbflow-wallpaper{display:block;}'), '本地图片不显示 video 元素');
const cssLocalVideo = theme.buildThemeCss({ takeOver: true, mode: 'dark', wallpaper: { type: 'local', value: 'w-abc12345', kind: 'video' } });
assert(cssLocalVideo.includes('#dbflow-wallpaper{display:block;}'), '本地视频应显示壁纸 video');
assert(cssLocalVideo.includes('background-color:transparent !important;background-image:none !important;'));
const cssPreset = theme.buildThemeCss({ takeOver: true, mode: 'dark', wallpaper: { type: 'preset', value: 'aurora' } });
assert(cssPreset.includes('linear-gradient(135deg,#0f2027'), '预设壁纸仍应正常输出');
ok('主题 CSS：强调色变量与选区、本地图片/视频分支、未接管时零输出、不覆盖原生控件');

/* 3. 壁纸元信息归一化：本地文件只存索引与描述、非法协议/穿越/超长降级 none、数值夹紧 */
const loc = theme.normalizeWallpaper({
  type: 'local', value: 'w-m9x2-ab12cd', kind: 'video', name: 'my\u0000clip.mp4',
  bytes: 999999999999, width: 1919.9, height: -5
});
assert.strictEqual(loc.type, 'local');
assert.strictEqual(loc.value, 'w-m9x2-ab12cd');
assert.strictEqual(loc.kind, 'video');
assert.strictEqual(loc.name, 'myclip.mp4', '文件名应去除控制字符');
assert.strictEqual(loc.bytes, 64 * 1024 * 1024, '字节数应夹紧到上限');
assert.strictEqual(loc.width, 1919);
assert.strictEqual(loc.height, 0);
assert.strictEqual(theme.normalizeWallpaper({ type: 'local', value: '../evil', kind: 'image' }).type, 'none');
assert.strictEqual(theme.normalizeWallpaper({ type: 'local', value: 'short', kind: 'image' }).type, 'none');
assert.strictEqual(theme.normalizeWallpaper({ type: 'local', value: 'w-abc12345' }).kind, 'image', '默认按图片处理');
assert.strictEqual(theme.normalizeWallpaper({ type: 'preset', value: 'not-exist' }).type, 'none');
assert.strictEqual(theme.normalizeWallpaper({ type: 'image', value: 'javascript:alert(1)' }).type, 'none');
assert.strictEqual(theme.normalizeWallpaper({ type: 'image', value: 'https://example.com/a.jpg' }).type, 'image');
assert.strictEqual(theme.normalizeWallpaper({ type: 'image', value: 'data:image/png;base64,' + 'A'.repeat(5000) }).type, 'none', '超长 data URL 应拒绝');
assert.strictEqual(theme.normalizeWallpaper({ type: 'video', value: 'https://example.com/a.mp4' }).type, 'video');
ok('壁纸归一化：本地元信息清洗与夹紧、非法协议/穿越 ID/超长 data URL 一律降级');

/* 4. 页面壁纸载荷：仅接管主题时下发；本地壁纸只下发 id/kind/name，视频 URL 保持原协议 */
assert.deepStrictEqual(theme.localWallpaperPayload({ takeOver: true, wallpaper: { type: 'local', value: 'w-abc12345', kind: 'video', name: 'a.mp4', bytes: 9 } }),
  { id: 'w-abc12345', kind: 'video', name: 'a.mp4' });
assert.strictEqual(theme.localWallpaperPayload({ takeOver: false, wallpaper: { type: 'local', value: 'w-abc12345', kind: 'video' } }), null);
assert.strictEqual(theme.localWallpaperPayload({ takeOver: true, wallpaper: { type: 'preset', value: 'aurora' } }), null);
assert.deepStrictEqual(theme.wallpaperPayload({ takeOver: true, wallpaper: { type: 'video', value: 'https://example.com/a.mp4' } }),
  { type: 'video', value: 'https://example.com/a.mp4' });
assert.strictEqual(theme.wallpaperPayload({ takeOver: true, wallpaper: { type: 'local', value: 'w-abc12345', kind: 'video' } }), null, '本地视频不得走 URL 视频字段');
ok('壁纸载荷：本地壁纸仅下发索引与类型、未接管主题时不下发、与 URL 视频互斥');

/* 5. store 默认值与旧配置迁移：theme.accent 为默认空串，旧 db.json 自动补齐且不破坏已有壁纸 */
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbflow-v220-test-'));
  try {
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({
      theme: { takeOver: true, mode: 'glass', wallpaper: { type: 'preset', value: 'aurora' } }
    }));
    const prev = process.env.DBFLOW_HOME;
    process.env.DBFLOW_HOME = dir;
    delete require.cache[require.resolve('../src/store')];
    const store = require('../src/store');
    const db = store.load();
    if (prev === undefined) delete process.env.DBFLOW_HOME; else process.env.DBFLOW_HOME = prev;
    assert.strictEqual(db.theme.accent, '', '旧配置应自动补齐 accent 默认空串');
    assert.strictEqual(db.theme.mode, 'glass');
    assert.strictEqual(db.theme.wallpaper.value, 'aurora');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
ok('store 兼容：旧 db.json 自动补齐 theme.accent 且保留已有主题与壁纸');

/* 6. 注入源码：强调色与本地壁纸运行时已编入构建产物，且视频壁纸具备隐藏暂停逻辑 */
const inject = fs.readFileSync(path.join(__dirname, '..', 'src', 'inject.js'), 'utf8');
assert(inject.includes('function setAccentVars(') && inject.includes('--dd-accent-fg'));
assert(inject.includes("var WALL_DB = 'dbflow-media'") && inject.includes('function compressWallpaperBlob('));
assert(inject.includes('function syncWallpaperVideo()') && inject.includes("document.addEventListener('visibilitychange', syncWallpaperVideo)"));
assert(inject.includes('data-local') && inject.includes('payload.local'));
assert(inject.includes('面板外观（独立于页面主题）') && inject.includes('壁纸 · 本地文件'));
ok('注入运行时：强调色/本地壁纸压缩/IndexedDB/视频隐藏暂停/面板外观独立均已构建');

console.log('\n全部通过 ✓（共 ' + passed + ' 项）');
