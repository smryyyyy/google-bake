// action.js —— 左键单击扩展图标：恢复上一个关闭的标签页 + badge 反馈
import { getCopyFixEnabled } from './state.js';
import { restoreLastClosedTab } from './restore.js';
import { BADGE_COLOR_ON, BADGE_COLOR_OK, BADGE_COLOR_FAIL, log, warn } from '../lib/util.js';

// 反馈文字的显示时长（毫秒）
const FEEDBACK_MS = 1200;

/**
 * badge 归位：把 badge 恢复成当前真实状态（开启时显示 ON，否则清空）
 */
export async function syncBadge() {
  try {
    const enabled = await getCopyFixEnabled();
    await chrome.action.setBadgeText({ text: enabled ? 'ON' : '' });
    if (enabled) {
      await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR_ON });
    }
  } catch (e) {
    warn('更新 badge 失败：', e);
  }
}

/**
 * 临时显示反馈文字，约 1.2 秒后归位
 */
async function flashBadge(text, color) {
  try {
    await chrome.action.setBadgeText({ text: text });
    await chrome.action.setBadgeBackgroundColor({ color: color });
  } catch (e) {
    warn('显示 badge 反馈失败：', e);
  }
  setTimeout(() => {
    syncBadge();
  }, FEEDBACK_MS);
}

/**
 * 左键单击处理：恢复上一个关闭的标签页
 */
export async function handleActionClicked() {
  // MV3 的 service worker 可能休眠，导致上一次的 setTimeout 没执行，
  // 所以每次动作开始时先把 badge 归位到真实状态。
  await syncBadge();
  const result = await restoreLastClosedTab();
  if (result.ok) {
    flashBadge('OK', BADGE_COLOR_OK);
    log('已恢复上一个关闭的标签页：', result.url);
  } else {
    flashBadge('X', BADGE_COLOR_FAIL);
    log('没有可恢复的标签页：', result.reason);
  }
  return result;
}
