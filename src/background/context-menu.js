// context-menu.js —— 扩展图标的右键菜单（只有两项）
//
// 【API 事实】Chromium 的 context_menus.json：
//   - removeAll(callback)：callback 在删除完成后才触发；removeAll 本身返回 undefined，
//     直接 await 它等于没等，removeAll 与后续 create 之间存在竞态。
//   - create(props, callback)：创建失败（例如 duplicate id）只会在 callback 的
//     chrome.runtime.lastError 里暴露；不传 callback 就静默失败。
//   - update(id, props, callback)：id 不存在时 callback 会收到 lastError，
//     可用它探测菜单项是否存在。
import { getCopyFixEnabled } from './state.js';
import { applyCopyFixState } from './copy-fix.js';
import { warn } from '../lib/util.js';

export const MENU_ID_HISTORY = 'open-history';
export const MENU_ID_COPY_FIX = 'toggle-copy-fix';

/**
 * 读掉并吞掉 runtime.lastError，避免控制台的 Unchecked runtime.lastError 噪音。
 * 注意：lastError 只在 callback 执行期间有效，务必当场读取。
 */
function takeLastError() {
  const err = (chrome.runtime && chrome.runtime.lastError) || null;
  void err;
  return err;
}

/**
 * 两个菜单项的定义（勾选态来自真实状态）
 */
function menuItems(checked) {
  return [
    {
      id: MENU_ID_HISTORY,
      title: '历史记录',
      contexts: ['action']
    },
    {
      id: MENU_ID_COPY_FIX,
      title: '复制/右键限制解除',
      type: 'checkbox',
      checked: !!checked,
      contexts: ['action']
    }
  ];
}

/**
 * update 的入参不能带 id（id 已经是第一个参数），去掉以免被 Chrome 判为非法更新
 */
function updateProps(item) {
  const props = { ...item };
  delete props.id;
  return props;
}

/**
 * 更新菜单项：返回 true 表示菜单项存在且更新成功，false 表示不存在
 */
function updateMenuItem(id, props) {
  return new Promise((resolve) => {
    try {
      chrome.contextMenus.update(id, props, () => {
        resolve(!takeLastError());
      });
    } catch (e) {
      // id 不存在时某些版本会同步抛错
      resolve(false);
    }
  });
}

/**
 * 创建菜单项：返回 true 表示创建成功。
 * duplicate id 之类的错误只会出现在 callback 的 lastError 里，这里吞掉。
 */
function createMenuItem(props) {
  return new Promise((resolve) => {
    try {
      chrome.contextMenus.create(props, () => {
        const err = takeLastError();
        if (err) {
          warn('创建右键菜单项失败（已忽略）：', props.id, err.message || String(err));
        }
        resolve(!err);
      });
    } catch (e) {
      warn('创建右键菜单项异常（已忽略）：', props.id, e);
      resolve(false);
    }
  });
}

/**
 * 幂等 upsert：存在则更新、不存在则创建，**不删除任何菜单项**。
 * service worker 每次唤醒都会调用它；绝不能在这里 removeAll ——
 * 否则唤醒原因恰好是「用户点了某个菜单项」时，菜单项会在点击事件派发前被删掉，
 * 表现为「点了没反应」。
 */
export async function ensureMenus() {
  const enabled = await getCopyFixEnabled();
  for (const item of menuItems(enabled)) {
    const exists = await updateMenuItem(item.id, updateProps(item));
    if (!exists) {
      await createMenuItem(item);
    }
  }
}

/**
 * 整体重建：先等 removeAll 的 callback 完成，再逐项 create。
 * 只在安装/更新（onInstalled）与浏览器启动（onStartup）时调用。
 */
export async function rebuildMenus() {
  await new Promise((resolve) => {
    try {
      // removeAll 的 callback 在删除完成后才触发，必须真的等它
      chrome.contextMenus.removeAll(() => resolve());
    } catch (e) {
      warn('清空右键菜单失败：', e);
      resolve();
    }
  });
  const enabled = await getCopyFixEnabled();
  for (const item of menuItems(enabled)) {
    await createMenuItem(item);
  }
}

/**
 * 把菜单勾选态同步成真实状态。
 * 菜单项还不存在时 update 会报 lastError，这里吞掉即可，不刷屏。
 */
export async function syncMenuCheckedState() {
  try {
    const enabled = await getCopyFixEnabled();
    await updateMenuItem(MENU_ID_COPY_FIX, { checked: enabled });
  } catch (e) {
    // 菜单还没建好时忽略
  }
}

/**
 * 菜单点击处理
 */
export async function handleMenuClicked(info) {
  if (info.menuItemId === MENU_ID_HISTORY) {
    try {
      await chrome.tabs.create({ url: 'chrome://history' });
    } catch (e) {
      warn('打开历史记录失败：', e);
    }
    return;
  }
  if (info.menuItemId === MENU_ID_COPY_FIX) {
    await applyCopyFixState(!!info.checked);
  }
}
