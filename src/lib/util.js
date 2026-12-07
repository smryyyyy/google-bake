// util.js —— 常量与通用小工具（被 background 各模块共用）

// 日志前缀，方便在扩展控制台里识别本扩展的输出
export const LOG_PREFIX = '[restore-tab-copy-fix]';

// 状态键名：唯一真相源是 chrome.storage.local
export const STATE_KEY = 'copyFixEnabled';
// 旧状态键名，只在一次性迁移里出现
export const LEGACY_STATE_KEY = 'enabled';

// 主图标：回退箭头（四个尺寸）
export const ICON_MAIN = {
  16: 'icons/icon-16.png',
  32: 'icons/icon-32.png',
  48: 'icons/icon-48.png',
  128: 'icons/icon-128.png'
};

// 保留的旧两套鼠标指针图标（存档备用，主图标不再随开关切换）
export const ICON_OFF = {
  16: 'icons/icon-off-16.png',
  32: 'icons/icon-off-32.png',
  48: 'icons/icon-off-48.png',
  128: 'icons/icon-off-128.png'
};
export const ICON_ON = {
  16: 'icons/icon-on-16.png',
  32: 'icons/icon-on-32.png',
  48: 'icons/icon-on-48.png',
  128: 'icons/icon-on-128.png'
};

// badge 颜色
export const BADGE_COLOR_ON = '#2F6FED';    // 复制限制解除：已开启
export const BADGE_COLOR_OK = '#2E9E4F';    // 恢复成功
export const BADGE_COLOR_FAIL = '#D64545';  // 没有可恢复的内容

// 受限页面：既不注入 content script，也不发消息
export const RESTRICTED_SCHEMES = ['chrome://', 'devtools://', 'chrome-extension://'];
export const RESTRICTED_HOSTS = ['chromewebstore.google.com'];

/**
 * 判断 URL 是否为受限页面
 */
export function isRestricted(url) {
  if (!url) {
    return true;
  }
  for (const scheme of RESTRICTED_SCHEMES) {
    if (url.startsWith(scheme)) {
      return true;
    }
  }
  for (const host of RESTRICTED_HOSTS) {
    if (url.includes(host)) {
      return true;
    }
  }
  return false;
}

export function log(...args) {
  console.log(LOG_PREFIX, ...args);
}

export function warn(...args) {
  console.warn(LOG_PREFIX, ...args);
}

export function error(...args) {
  console.error(LOG_PREFIX, ...args);
}
