// copy-fix.js —— 复制/右键限制解除
// 原 background.js 的 toggleFeature / applyStateToTabs / 图标逻辑迁入，行为保持一致。
import { getCopyFixEnabled, setCopyFixEnabled } from './state.js';
import { isRestricted, warn, error } from '../lib/util.js';
import { syncBadge } from './action.js';

/**
 * 更新扩展图标的提示文字（tooltip）。
 * 主图标恒为「回退箭头」（左键功能的语义），由 manifest 的 icons / action.default_icon 声明，
 * 这里不再调 chrome.action.setIcon —— 它在 MV3 service worker 里按相对路径 fetch 扩展资源，
 * 偶发 Failed to fetch，且一抛错就会把下面的 setTitle 一起跳过，tooltip 停在旧文案。
 * 开关状态改由 badge 呈现。
 */
export async function updateIcon(enabled) {
  try {
    await chrome.action.setTitle({
      title: enabled
        ? '复制/右键限制解除：已开启 ｜ 左键恢复上一个关闭的标签页'
        : '复制/右键限制解除：已关闭 ｜ 右键图标可开启'
    });
  } catch (e) {
    warn('更新图标失败：', e);
  }
}

/**
 * 向单个标签页发消息；没有 content script 时吃掉 lastError，避免控制台报错噪音
 */
function sendToTab(tabId, message) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, () => {
        // 读取 lastError 即视为已处理，不再在控制台抛 Unchecked runtime.lastError
        void chrome.runtime.lastError;
        resolve();
      });
    } catch (e) {
      resolve();
    }
  });
}

/**
 * 把状态应用到所有可注入的标签页。
 * 启用时额外用 chrome.scripting.executeScript 补注入 content script，
 * 覆盖「扩展启用之前就已经打开的标签页」（那些页面没有 content script）。
 * content script 自身幂等，重复注入不会重复安装。
 */
export async function applyStateToTabs(enabled) {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch (e) {
    return;
  }
  // 并行处理，避免标签页多时切换响应变慢
  await Promise.all(
    tabs.map(async (tab) => {
      if (isRestricted(tab.url)) {
        return;
      }
      if (enabled) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id, allFrames: true },
            files: ['src/content/copy-rightclick.js']
          });
        } catch (e) {
          // 标签页正在导航 / 不可注入时忽略
        }
      }
      await sendToTab(tab.id, { action: 'updateState', copyFixEnabled: enabled });
    })
  );
}

/**
 * 广播状态变化（content script 侧还有 storage.onChanged 兜底）
 */
function broadcastState(enabled) {
  try {
    chrome.runtime.sendMessage({ action: 'stateChanged', copyFixEnabled: enabled }, () => {
      void chrome.runtime.lastError;
    });
  } catch (e) {
    // 没有接收方时忽略
  }
}

/**
 * 设定状态，并让所有标签页立即生效
 */
export async function applyCopyFixState(enabled) {
  const next = !!enabled;
  try {
    await setCopyFixEnabled(next);
  } catch (e) {
    error('写入状态失败：', e);
    return null;
  }
  await updateIcon(next);
  await syncBadge(); // 同步角标：开启显示 ON，关闭清空
  await applyStateToTabs(next);
  broadcastState(next);
  return next;
}

/**
 * 切换状态：读 → 取反 → 写回 storage → 更新图标 → 广播给所有标签页
 */
export async function toggleCopyFix() {
  const current = await getCopyFixEnabled();
  const next = await applyCopyFixState(!current);
  return next === null ? current : next;
}
