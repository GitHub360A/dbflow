'use strict';

/**
 * 主题接管：把 WorkDaddy 的「接管主题」搬到豆包。
 * 六种外观：跟随系统 / 浅色 / 深色 / 护眼绿 / 赛博紫 / 毛玻璃
 * 壁纸：预设渐变 / 图片 URL / 视频 URL（MP4/WebM，静音循环）/ 本地文件（v2.2.0，二进制存页面 IndexedDB）
 * 强调色：v2.2.0 起支持自定义主色（面板与页面选中色同步，自动计算对比前景色）
 * 生成一段 CSS，由注入脚本挂到页面 <style id="dbflow-theme"> 上。
 */

const MODES = {
  system: { label: '跟随系统', labelEn: 'Follow system' },
  light: { label: '浅色', labelEn: 'Light' },
  dark: { label: '深色', labelEn: 'Dark' },
  green: { label: '护眼绿', labelEn: 'Eye-care green' },
  purple: { label: '赛博紫', labelEn: 'Cyber purple' },
  glass: { label: '毛玻璃', labelEn: 'Frosted glass' }
};

const WALLPAPER_PRESETS = {
  aurora: { label: '极光', labelEn: 'Aurora', css: 'linear-gradient(135deg,#0f2027 0%,#203a43 45%,#2c5364 100%)' },
  sunset: { label: '落日', labelEn: 'Sunset', css: 'linear-gradient(135deg,#ff9a44 0%,#fc6076 100%)' },
  mint: { label: '薄荷', labelEn: 'Mint', css: 'linear-gradient(135deg,#d4fc79 0%,#96e6a1 100%)' },
  midnight: { label: '午夜', labelEn: 'Midnight', css: 'linear-gradient(135deg,#0f0c29 0%,#302b63 50%,#24243e 100%)' }
};

const ACCENT_PRESETS = {
  coral: { label: '珊瑚红', labelEn: 'Coral', value: '#ff5a5f' },
  ocean: { label: '海蓝', labelEn: 'Ocean', value: '#3b82f6' },
  mint: { label: '薄荷绿', labelEn: 'Mint', value: '#10b981' },
  amber: { label: '琥珀橙', labelEn: 'Amber', value: '#f59e0b' },
  violet: { label: '紫罗兰', labelEn: 'Violet', value: '#8b5cf6' },
  rose: { label: '玫瑰粉', labelEn: 'Rose', value: '#ec4899' }
};

const LOCAL_ID_RE = /^[a-z0-9][a-z0-9_-]{5,47}$/i;

function safeUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^data:image\//i.test(s) || /^data:video\//i.test(s)) return s;
  return '';
}

/** 强调色归一化：接受 #rgb / #rrggbb / 不带 # 的 6 位十六进制；非法返回空串 */
function normalizeAccent(input) {
  let s = String(input == null ? '' : input).trim().toLowerCase();
  if (!s) return '';
  if (s.charAt(0) === '#') s = s.slice(1);
  if (/^[0-9a-f]{3}$/.test(s)) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  if (!/^[0-9a-f]{6}$/.test(s)) return '';
  return '#' + s;
}

function hexToRgb(hex) {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16)
  };
}

function rgbToHex(r, g, b) {
  const h = function (n) {
    const v = Math.max(0, Math.min(255, Math.round(n)));
    return (v < 16 ? '0' : '') + v.toString(16);
  };
  return '#' + h(r) + h(g) + h(b);
}

function mixHex(a, b, t) {
  const x = hexToRgb(a), y = hexToRgb(b);
  return rgbToHex(x.r + (y.r - x.r) * t, x.g + (y.g - x.g) * t, x.b + (y.b - x.b) * t);
}

function relLuminance(hex) {
  const c = hexToRgb(hex);
  const f = function (v) {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

/**
 * 由强调色生成整套变量：accent / accent2（偏亮渐变端）/ accentFg（按对比度自动取深色或白色）/
 * shadow（悬浮球投影）。非法或无强调色返回 null（回退主题内置色）。
 */
function accentPalette(input) {
  const accent = normalizeAccent(input);
  if (!accent) return null;
  const accent2 = mixHex(accent, '#ffffff', 0.18);
  const rgb = hexToRgb(accent);
  return {
    accent: accent,
    accent2: accent2,
    accentFg: relLuminance(accent) > 0.58 ? '#111827' : '#ffffff',
    shadow: 'rgba(' + rgb.r + ',' + rgb.g + ',' + rgb.b + ',.42)'
  };
}

/**
 * 壁纸配置归一化（服务端落库前调用，防畸形/超长/非法协议）：
 *  - preset: 必须命中内置预设
 *  - image / video: 仅 http(s) 或 data:image|video，且 ≤ 4096 字符
 *  - local: 仅保存元信息（id / kind / name / bytes / width / height），二进制在页面 IndexedDB
 * 非法一律降级为 { type:'none', value:'' }。
 */
function normalizeWallpaper(wp) {
  const o = (wp && typeof wp === 'object') ? wp : {};
  const type = String(o.type || 'none');
  if (type === 'preset') {
    const v = String(o.value || '');
    return WALLPAPER_PRESETS[v] ? { type: 'preset', value: v } : { type: 'none', value: '' };
  }
  if (type === 'image' || type === 'video') {
    const u = safeUrl(o.value);
    if (u && u.length <= 4096) return { type: type, value: u };
    return { type: 'none', value: '' };
  }
  if (type === 'local') {
    const id = String(o.value || '').trim();
    if (!LOCAL_ID_RE.test(id)) return { type: 'none', value: '' };
    const kind = o.kind === 'video' ? 'video' : 'image';
    const cleanName = String(o.name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
    const num = function (v, max) {
      const n = Math.floor(Number(v) || 0);
      return Math.max(0, Math.min(max, n));
    };
    return {
      type: 'local',
      value: id,
      kind: kind,
      name: cleanName || ('wallpaper.' + (kind === 'video' ? 'mp4' : 'jpg')),
      bytes: num(o.bytes, 64 * 1024 * 1024),
      width: num(o.width, 20000),
      height: num(o.height, 20000)
    };
  }
  return { type: 'none', value: '' };
}

/** 生成注入 CSS。payload = { takeOver, mode, accent?, wallpaper:{type,value,kind?} } */
function buildThemeCss(theme) {
  theme = theme || {};
  if (!theme.takeOver) return '';
  const mode = MODES[theme.mode] ? theme.mode : 'system';
  const wp = theme.wallpaper || { type: 'none', value: '' };

  const darkVars = '--dd-bg:#0f1319;--dd-fg:#e6e9ef;--dd-surface:#161b24;';
  const lightVars = '--dd-bg:#f7f7f8;--dd-fg:#1c1f24;--dd-surface:#ffffff;';
  const blocks = [];

  function colorBlock(selector, vars) {
    return selector + '{' + vars + '}';
  }

  const rules = [];
  if (mode === 'light') rules.push(colorBlock('html.dd-theme,html.dd-theme body', lightVars + 'background:#f7f7f8 !important;color:#1c1f24 !important;'));
  if (mode === 'dark') rules.push(colorBlock('html.dd-theme,html.dd-theme body', darkVars + 'background:#0f1319 !important;color:#e6e9ef !important;'));
  if (mode === 'green') rules.push(colorBlock('html.dd-theme,html.dd-theme body', '--dd-bg:#e8f5e9;--dd-fg:#1b3a2a;--dd-surface:#f1faf2;background:#e8f5e9 !important;color:#1b3a2a !important;'));
  if (mode === 'purple') rules.push(colorBlock('html.dd-theme,html.dd-theme body', '--dd-bg:#1a0f2e;--dd-fg:#e8dcff;--dd-surface:#261842;background:#1a0f2e !important;color:#e8dcff !important;'));
  if (mode === 'glass') rules.push(colorBlock('html.dd-theme,html.dd-theme body', '--dd-bg:rgba(20,24,32,.55);--dd-fg:#eef2f8;--dd-surface:rgba(28,34,48,.55);backdrop-filter:blur(14px) saturate(140%);-webkit-backdrop-filter:blur(14px) saturate(140%);'));
  if (mode === 'system') {
    rules.push('@media (prefers-color-scheme: light){html.dd-theme,html.dd-theme body{background:#f7f7f8 !important;color:#1c1f24 !important;}}');
    rules.push('@media (prefers-color-scheme: dark){html.dd-theme,html.dd-theme body{background:#0f1319 !important;color:#e6e9ef !important;}}');
  }

  // v2.2.0 自定义强调色：页面选中文字与主题变量（不覆盖豆包原生按钮，避免破坏站点布局）
  const pal = accentPalette(theme.accent);
  if (pal) {
    rules.push('html.dd-theme{--dd-flow-accent:' + pal.accent + ';--dd-flow-accent2:' + pal.accent2 + ';--dd-flow-accent-fg:' + pal.accentFg + ';}');
    rules.push('html.dd-theme ::selection{background:' + pal.accent + ' !important;color:' + pal.accentFg + ' !important;}');
  }

  const isLocal = wp.type === 'local' && LOCAL_ID_RE.test(String(wp.value || ''));
  const localVideo = isLocal && wp.kind === 'video';

  // 壁纸：作用在 body 背景（图片）/ 毛玻璃下加一层渐变；本地文件由页面脚本从 IndexedDB 取出后叠加
  if (wp.type === 'preset' && WALLPAPER_PRESETS[wp.value]) {
    rules.push('html.dd-theme,html.dd-theme body{background:' + WALLPAPER_PRESETS[wp.value].css + ' !important;background-size:cover !important;}');
  } else if (wp.type === 'image' && safeUrl(wp.value)) {
    rules.push('html.dd-theme,html.dd-theme body{background-image:url("' + safeUrl(wp.value).replace(/"/g, '\\"') + '") !important;background-size:cover !important;background-position:center !important;}');
  } else if (wp.type === 'video' && safeUrl(wp.value)) {
    rules.push('html.dd-theme,html.dd-theme body{background:transparent !important;}');
  } else if (isLocal) {
    rules.push('html.dd-theme,html.dd-theme body{background-color:transparent !important;background-image:none !important;}');
  }

  if (mode === 'glass' || wp.type === 'video' || localVideo) {
    rules.push('html.dd-theme #dbflow-wallpaper{display:block;}');
  }

  return rules.join('\n');
}

/** 页面侧需要的壁纸描述（视频 URL 用；图片/预设走 CSS 即可） */
function wallpaperPayload(theme) {
  theme = theme || {};
  const wp = theme.wallpaper || { type: 'none', value: '' };
  if (!theme.takeOver || wp.type !== 'video') return null;
  const u = safeUrl(wp.value);
  return u ? { type: 'video', value: u } : null;
}

/** v2.2.0 本地壁纸元信息（二进制在页面 IndexedDB；这里只下发索引与类型） */
function localWallpaperPayload(theme) {
  theme = theme || {};
  const wp = theme.wallpaper || {};
  if (!theme.takeOver || wp.type !== 'local') return null;
  const id = String(wp.value || '');
  if (!LOCAL_ID_RE.test(id)) return null;
  return { id: id, kind: wp.kind === 'video' ? 'video' : 'image', name: String(wp.name || '').slice(0, 80) };
}

module.exports = {
  MODES: MODES,
  WALLPAPER_PRESETS: WALLPAPER_PRESETS,
  ACCENT_PRESETS: ACCENT_PRESETS,
  LOCAL_ID_RE: LOCAL_ID_RE,
  normalizeAccent: normalizeAccent,
  accentPalette: accentPalette,
  normalizeWallpaper: normalizeWallpaper,
  buildThemeCss: buildThemeCss,
  wallpaperPayload: wallpaperPayload,
  localWallpaperPayload: localWallpaperPayload
};
