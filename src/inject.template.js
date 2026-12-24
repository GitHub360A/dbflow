'use strict';

/**
 * 页面侧注入脚本（通过 CDP Runtime.evaluate 注入豆包页面）。
 *
 * 重要：pageSide 函数体不能引用 Node 侧的任何变量；配置只能从参数 cfg 拿。
 * 源码结构（v1.10.13）：pageSide 函数体在 src/renderer/*.js（按文件名排序无依赖拼接），本模板只保留外壳；
 * 修改分片后运行 node scripts/build-inject.js（或 npm run build:inject）重新生成 src/inject.js，勿直接改生成物。
 * 它是豆Flow在页面里的全部运行时：
 *  1. 右下角机器人按钮（状态徽标）+ 五组导航面板（首页/运行/资产/自动化/系统，保留经典九标签回退）
 *  2. 授权弹窗识别 + 免打扰规则匹配 + 放行黑名单（真正的点击由守护进程 Input.dispatchMouseEvent 完成）
 *  3. 主题接管（六种外观 + 壁纸）
 *  4. 输入框增强：暂存提示词 / 快捷短语
 *  5. 异常中断自动续接候选、会话分叉按钮、会话/对话读取、模型读取与切换
 *  6. 首页状态台 / 审计中心 / DOM 校准中心 / 更新下载校验与暂存（v1.8）
 */

const VERSION = '1.10.15';

function pageSide(cfg) {
/* @@RENDERER@@ */
}

function buildInjectScript(cfg) {
  return '(' + pageSide.toString() + ')(' + JSON.stringify(cfg || {}) + ')';
}

module.exports = { VERSION: VERSION, buildInjectScript: buildInjectScript, pageSideSource: pageSide.toString() };
