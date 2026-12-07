// state.js —— chrome.storage.local 状态封装
// 状态唯一真相源：chrome.storage.local 的 copyFixEnabled 键。
// 绝不使用模块级变量当状态源：MV3 Service Worker 空闲约 30 秒会被回收，内存状态会丢。
import { STATE_KEY, LEGACY_STATE_KEY, log, warn } from '../lib/util.js';

/**
 * 读取当前状态（唯一真相源）
 */
export async function getCopyFixEnabled() {
  try {
    const data = await chrome.storage.local.get(STATE_KEY);
    return !!(data && data[STATE_KEY]);
  } catch (e) {
    warn('读取状态失败：', e);
    return false;
  }
}

/**
 * 写入状态
 */
export async function setCopyFixEnabled(value) {
  const next = !!value;
  await chrome.storage.local.set({ [STATE_KEY]: next });
  return next;
}

/**
 * 是否已经存在状态键（首次初始化时判断用）
 */
export async function hasCopyFixState() {
  try {
    const data = await chrome.storage.local.get(STATE_KEY);
    return !!(data && typeof data[STATE_KEY] === 'boolean');
  } catch (e) {
    return false;
  }
}

/**
 * 旧键迁移：把旧键 enabled 搬到新键 copyFixEnabled，并删掉旧键，
 * 保证用户原有的开关状态不丢。
 * local 里读不到时，再去 sync 空间找老版本留下的 enabled（读不到就保持未启用）。
 */
export async function migrateLegacyState() {
  // 新键已经存在就绝不迁移 —— 旧格式状态永远不能覆盖新格式的真相源。
  // 否则用户手动关掉开关后，每次 service worker 唤醒都会重跑迁移，
  // 把旧值再写回去，表现为「开关自己弹回开启」。
  if (await hasCopyFixState()) {
    return false;
  }
  let local = {};
  try {
    local = await chrome.storage.local.get(LEGACY_STATE_KEY);
  } catch (e) {
    return false;
  }
  if (local && typeof local[LEGACY_STATE_KEY] === 'boolean') {
    try {
      await chrome.storage.local.set({ [STATE_KEY]: local[LEGACY_STATE_KEY] });
      await chrome.storage.local.remove(LEGACY_STATE_KEY);
      log('已迁移旧状态键 enabled → copyFixEnabled：', local[LEGACY_STATE_KEY]);
      return true;
    } catch (e) {
      warn('迁移旧状态键失败：', e);
      return false;
    }
  }
  try {
    const sync = await chrome.storage.sync.get(LEGACY_STATE_KEY);
    if (sync && typeof sync[LEGACY_STATE_KEY] === 'boolean') {
      await chrome.storage.local.set({ [STATE_KEY]: sync[LEGACY_STATE_KEY] });
      // sync 里的旧键必须一并删掉：漏删会导致下次唤醒又走到这里，
      // 用旧值覆盖用户后来做出的选择（与 local 分支保持对称）。
      await chrome.storage.sync.remove(LEGACY_STATE_KEY);
      log('已从 sync 空间迁移旧状态：', sync[LEGACY_STATE_KEY]);
      return true;
    }
  } catch (e) {
    // sync 不可用（未登录 Google 账号等）时静默忽略
  }
  return false;
}
