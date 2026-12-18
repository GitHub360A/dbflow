'use strict';

/**
 * 主题接管：把 WorkDaddy 的「接管主题」搬到豆包。
 * 六种外观：跟随系统 / 浅色 / 深色 / 护眼绿 / 赛博紫 / 毛玻璃
 * 壁纸：预设渐变 / 图片 URL / 视频 URL（MP4/WebM，静音循环）
 * 生成一段 CSS，由注入脚本挂到页面 <style id="doubao-daddy-theme"> 上。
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
  aurora: { label: '极光', css: 'linear-gradient(135deg,#0f2027 0%,#203a43 45%,#2c5364 100%)' },
  sunset: { label: '落日', css: 'linear-gradient(135deg,#ff9a44 0%,#fc6076 100%)' },
  mint: { label: '薄荷', css: 'linear-gradient(135deg,#d4fc79 0%,#96e6a1 100%)' },
  midnight: { label: '午夜', css: 'linear-gradient(135deg,#0f0c29 0%,#302b63 50%,#24243e 100%)' }
};

function safeUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^data:image\//i.test(s) || /^data:video\//i.test(s)) return s;
  return '';
}

/** 生成注入 CSS。payload = { takeOver, mode, wallpaper:{type,value} } */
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

  // 壁纸：作用在 body 背景（图片）/ 毛玻璃下加一层渐变
  if (wp.type === 'preset' && WALLPAPER_PRESETS[wp.value]) {
    rules.push('html.dd-theme,html.dd-theme body{background:' + WALLPAPER_PRESETS[wp.value].css + ' !important;background-size:cover !important;}');
  } else if (wp.type === 'image' && safeUrl(wp.value)) {
    rules.push('html.dd-theme,html.dd-theme body{background-image:url("' + safeUrl(wp.value).replace(/"/g, '\\"') + '") !important;background-size:cover !important;background-position:center !important;}');
  } else if (wp.type === 'video' && safeUrl(wp.value)) {
    rules.push('html.dd-theme,html.dd-theme body{background:transparent !important;}');
  }

  if (mode === 'glass' || wp.type === 'video') {
    rules.push('html.dd-theme #doubao-daddy-wallpaper{display:block;}');
  }

  return rules.join('\n');
}

/** 页面侧需要的壁纸描述（视频用；图片/预设走 CSS 即可） */
function wallpaperPayload(theme) {
  theme = theme || {};
  const wp = theme.wallpaper || { type: 'none', value: '' };
  if (!theme.takeOver || wp.type !== 'video') return null;
  const u = safeUrl(wp.value);
  return u ? { type: 'video', value: u } : null;
}

module.exports = { MODES: MODES, WALLPAPER_PRESETS: WALLPAPER_PRESETS, buildThemeCss: buildThemeCss, wallpaperPayload: wallpaperPayload };
