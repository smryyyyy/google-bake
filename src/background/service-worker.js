// service-worker.js —— MV3 Service Worker 入口
// 职责：装配各模块 + 注册顶层监听。不写具体业务逻辑。
import { ensureMenus, rebuildMenus, handleMenuClicked, syncMenuCheckedState } from './context-menu.js';
import { handleActionClicked, syncBadge } from './action.js';
import { getCopyFixEnabled, hasCopyFixState, migrateLegacyState, setCopyFixEnabled } from './state.js';
import { updateIcon } from './copy-fix.js';
import { log } from '../lib/util.js';

/**
 * 初始化：迁移旧状态键 → 必要时写入初始值 → 同步图标与 badge
 */
async function bootstrap() {
  await migrateLegacyState();
  if (!(await hasCopyFixState())) {
    try {
      await setCopyFixEnabled(false);
    } catch (e) {
      log('初始化状态失败：', e);
    }
  }
  await updateIcon(await getCopyFixEnabled());
  await syncBadge();
}

// 初始化串行化，避免顶层调用与 onInstalled 并发
let bootstrapPromise = null;
function runBootstrap() {
  if (!bootstrapPromise) {
    bootstrapPromise = bootstrap()
      .catch((e) => {
        log('初始化失败：', e);
      })
      .finally(() => {
        bootstrapPromise = null;
      });
  }
  return bootstrapPromise;
}

// 菜单操作串行化：顶层 upsert 与 onInstalled/onStartup 的整体重建排队执行，
// 避免两者交叉导致菜单项状态错乱。
let menuChain = Promise.resolve();
function enqueueMenuOp(op) {
  menuChain = menuChain.then(op).catch((e) => {
    log('右键菜单操作失败：', e);
  });
  return menuChain;
}

// 顶层执行：service worker 每次被唤醒都会跑这里。
// 这里只做「幂等 upsert」（存在则更新、不存在则创建），**绝不 removeAll** ——
// 否则唤醒原因恰好是「用户点了某个菜单项」时，菜单项会在点击事件派发前被删掉，
// 表现为「菜单点了没反应」。
enqueueMenuOp(runBootstrap);
enqueueMenuOp(ensureMenus);
enqueueMenuOp(syncMenuCheckedState);

// 左键单击扩展图标：恢复上一个关闭的标签页
chrome.action.onClicked.addListener(() => {
  handleActionClicked();
});

// 右键扩展图标：菜单点击
chrome.contextMenus.onClicked.addListener((info) => {
  handleMenuClicked(info);
});

// 安装 / 更新 / Chrome 升级：整体重建一次右键菜单
chrome.runtime.onInstalled.addListener(() => {
  enqueueMenuOp(runBootstrap);
  enqueueMenuOp(rebuildMenus);
  enqueueMenuOp(syncMenuCheckedState);
});

// 浏览器启动：整体重建一次右键菜单
chrome.runtime.onStartup.addListener(() => {
  enqueueMenuOp(runBootstrap);
  enqueueMenuOp(rebuildMenus);
  enqueueMenuOp(syncMenuCheckedState);
});
