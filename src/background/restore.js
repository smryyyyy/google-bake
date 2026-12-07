// restore.js —— 恢复上一个关闭的标签页
// 用 Chrome 原生的 chrome.sessions API，不自建关闭记录数组。
//
// 【API 事实】Chromium 的 Session 类型定义（chrome/common/extensions/api/sessions.json）只有三个字段：
//   lastModified / tab / window
//   - 没有 `type` 字段，也没有 `sessionId` 字段；
//   - `sessionId` 挂在 `session.tab.sessionId` 和 `session.window.sessionId` 上；
//   - tab 与 window 二选一（官方描述："Either this or Session.window will be set"）。
// 所以判断 session 类型只能看 `session.tab` / `session.window` 是否存在。
import { warn } from '../lib/util.js';

/**
 * 降级路径：sessions.restore 失败时，直接用 URL 新建标签页
 */
async function fallbackCreateTab(tab) {
  const url = tab && tab.url;
  if (!url || url.startsWith('chrome://') || url.startsWith('devtools://') || url.startsWith('chrome-extension://')) {
    return { ok: false, reason: 'no-fallback-url' };
  }
  try {
    await chrome.tabs.create({ url: url, active: true });
    return { ok: true, url: url };
  } catch (e) {
    warn('降级新建标签页失败：', e);
    return { ok: false, reason: 'create-failed' };
  }
}

/**
 * 取窗口里第一个有 url 的标签页（仅用于日志展示）。
 * 注意：window.tabs 的元素是普通 tabs.Tab，不含 lastModified，
 * 因此「挑最后被关闭的那个标签页」在这个数据结构里根本无法实现。
 */
function firstTabWithUrl(window) {
  const tabs = (window && window.tabs) || [];
  for (const t of tabs) {
    if (t && t.url) {
      return t;
    }
  }
  return null;
}

/**
 * 取窗口里最后一个有 url 的标签页（降级新建标签页时用）
 */
function lastTabWithUrl(window) {
  const tabs = (window && window.tabs) || [];
  for (let i = tabs.length - 1; i >= 0; i -= 1) {
    if (tabs[i] && tabs[i].url) {
      return tabs[i];
    }
  }
  return null;
}

/**
 * 恢复「标签页类型」的 session（关闭的是单个标签页）。
 * 用 session.tab.sessionId 调 sessions.restore；
 * 缺 sessionId 时退回无参 restore —— 恢复最近关闭的 session，语义等价于恢复这个标签页。
 */
async function restoreTabSession(tab) {
  const sessionId = tab && tab.sessionId;
  try {
    if (sessionId) {
      await chrome.sessions.restore(sessionId);
    } else {
      await chrome.sessions.restore();
    }
    return { ok: true, url: (tab && tab.url) || '' };
  } catch (e) {
    warn('恢复标签页失败，改用新建标签页：', e);
    return fallbackCreateTab(tab);
  }
}

/**
 * 恢复「窗口类型」的 session —— 恢复整个窗口。
 * Chrome 关单个标签页时记录的是 tab 类型 session；window 类型 session 只在
 * 整个窗口被关闭时出现。因此这里直接恢复整窗，等价于 Chrome 原生 Ctrl+Shift+T，
 * 不会丢掉用户同时关掉的其它页面。
 */
async function restoreWindowSession(window) {
  const sessionId = window && window.sessionId;
  try {
    if (sessionId) {
      await chrome.sessions.restore(sessionId);
    } else {
      await chrome.sessions.restore();
    }
    const first = firstTabWithUrl(window);
    return { ok: true, url: (first && first.url) || '' };
  } catch (e) {
    warn('恢复整个窗口失败，改用新建标签页：', e);
    return fallbackCreateTab(lastTabWithUrl(window));
  }
}

/**
 * 恢复上一个关闭的标签页。
 * 返回 { ok: true, url } 或 { ok: false, reason }
 */
export async function restoreLastClosedTab() {
  let sessions = [];
  try {
    sessions = await chrome.sessions.getRecentlyClosed({ maxResults: 1 });
  } catch (e) {
    warn('读取最近关闭会话失败：', e);
    return { ok: false, reason: 'sessions-api-error' };
  }
  if (!sessions || !sessions.length) {
    return { ok: false, reason: 'no-session' };
  }
  const session = sessions[0];
  if (session && session.tab) {
    return restoreTabSession(session.tab);
  }
  if (session && session.window) {
    return restoreWindowSession(session.window);
  }
  return { ok: false, reason: 'unsupported-session-type' };
}
