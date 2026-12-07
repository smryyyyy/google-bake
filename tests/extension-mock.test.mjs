// tests/extension-mock.test.mjs —— 用 mock 的 chrome API 覆盖关键行为（不启动 Chrome）
//
// 跑法：node tests/extension-mock.test.mjs
// 覆盖：sessions 恢复语义（tab / window / 兜底 / 降级）+ 右键菜单 upsert/rebuild/勾选态/点击
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/**
 * 造一个贴近真实的 chrome mock。
 * 关键真实行为：
 *   - contextMenus.removeAll(callback)：callback 异步触发（删除完成后）
 *   - contextMenus.update(id, props, cb)：id 不存在 → callback 收到 runtime.lastError
 *   - contextMenus.create(props, cb)：id 重复 → callback 收到 runtime.lastError
 *   - runtime.lastError 只在 callback 执行期间可读
 */
function createChromeMock(options = {}) {
  const {
    storage: seedStorage = {},
    sync: seedSync = {},
    tabs: seedTabs = [],
    sessions: seedSessions = [],
    menus: seedMenus = [],
    restoreShouldThrow = false
  } = options;

  const state = {
    storage: { ...seedStorage },
    sync: { ...seedSync },
    sessions: [...seedSessions],
    menuItems: new Map(seedMenus.map((m) => [m.id, { ...m }])),
    calls: {
      restore: [],          // sessions.restore 的实参数组
      tabsCreate: [],       // tabs.create 的参数
      tabMessages: [],      // tabs.sendMessage
      runtimeMessages: [],  // runtime.sendMessage
      executeScript: [],    // scripting.executeScript
      creates: [],          // contextMenus.create 的 props
      updates: [],          // contextMenus.update 的 [id, props]
      removeAll: 0          // contextMenus.removeAll 调用次数
    },
    opLog: []               // 时序日志：removeAll / create:<id> / update:<id>
  };

  let lastError = null;
  function withLastError(err, fn) {
    lastError = err;
    try {
      fn();
    } finally {
      lastError = null;
    }
  }

  const chromeMock = {
    __state: state,
    get menuItems() {
      return state.menuItems;
    },
    get calls() {
      return state.calls;
    },
    get opLog() {
      return state.opLog;
    },

    runtime: {
      get lastError() {
        return lastError;
      },
      sendMessage(message, callback) {
        state.calls.runtimeMessages.push(message);
        if (typeof callback === 'function') {
          callback();
        }
      },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener() {} }
    },

    storage: {
      local: {
        async get(keys) {
          const list =
            keys === undefined
              ? Object.keys(state.storage)
              : Array.isArray(keys)
                ? keys
                : [keys];
          const out = {};
          for (const k of list) {
            if (Object.prototype.hasOwnProperty.call(state.storage, k)) {
              out[k] = state.storage[k];
            }
          }
          return out;
        },
        async set(items) {
          Object.assign(state.storage, items);
        },
        async remove(key) {
          delete state.storage[key];
        }
      },
      sync: {
        async get(keys) {
          const list =
            keys === undefined
              ? Object.keys(state.sync)
              : Array.isArray(keys)
                ? keys
                : [keys];
          const out = {};
          for (const k of list) {
            if (Object.prototype.hasOwnProperty.call(state.sync, k)) {
              out[k] = state.sync[k];
            }
          }
          return out;
        },
        async set(items) {
          Object.assign(state.sync, items);
        },
        async remove(key) {
          delete state.sync[key];
        }
      },
      onChanged: { addListener() {} }
    },

    sessions: {
      async getRecentlyClosed(filter) {
        const max = filter && filter.maxResults ? filter.maxResults : state.sessions.length;
        return state.sessions.slice(0, max);
      },
      async restore(...args) {
        state.calls.restore.push(args);
        if (restoreShouldThrow) {
          throw new Error('mock: sessions.restore 失败');
        }
        return { sessionId: args[0] };
      }
    },

    tabs: {
      async create(props) {
        state.calls.tabsCreate.push({ ...props });
        return { id: 900 + state.calls.tabsCreate.length, ...props };
      },
      async query() {
        return seedTabs.map((t) => ({ ...t }));
      },
      sendMessage(tabId, message, callback) {
        state.calls.tabMessages.push({ tabId, message });
        if (typeof callback === 'function') {
          callback();
        }
      }
    },

    scripting: {
      async executeScript(injection) {
        state.calls.executeScript.push({ ...injection });
        return [{ result: true }];
      }
    },

    action: {
      async setBadgeText() {},
      async setBadgeBackgroundColor() {},
      async setIcon() {},
      async setTitle() {}
    },

    contextMenus: {
      create(props, callback) {
        state.opLog.push('create:' + props.id);
        state.calls.creates.push({ ...props });
        const cb = typeof callback === 'function' ? callback : null;
        if (state.menuItems.has(props.id)) {
          withLastError({ message: 'Cannot create item with duplicate id ' + props.id }, () => {
            if (cb) {
              cb();
            }
          });
          return props.id;
        }
        state.menuItems.set(props.id, { ...props });
        if (cb) {
          cb();
        }
        return props.id;
      },
      update(id, props, callback) {
        state.opLog.push('update:' + id);
        state.calls.updates.push({ id, props: { ...props } });
        const cb = typeof callback === 'function' ? callback : null;
        if (!state.menuItems.has(id)) {
          withLastError({ message: 'Cannot find menu item with id ' + id }, () => {
            if (cb) {
              cb();
            }
          });
          return;
        }
        Object.assign(state.menuItems.get(id), props);
        if (cb) {
          cb();
        }
      },
      removeAll(callback) {
        state.opLog.push('removeAll');
        state.calls.removeAll += 1;
        state.menuItems.clear();
        // 真实 API：callback 在删除完成后才触发
        setTimeout(() => {
          state.opLog.push('removeAll:done');
          if (typeof callback === 'function') {
            callback();
          }
        }, 0);
      },
      onClicked: { addListener() {} }
    }
  };

  return chromeMock;
}

function installMock(options) {
  const mock = createChromeMock(options);
  globalThis.chrome = mock;
  return mock;
}

// 被测模块通过全局 chrome 访问 API，先装 mock 再动态 import
const { restoreLastClosedTab } = await import('../src/background/restore.js');
const {
  ensureMenus,
  rebuildMenus,
  handleMenuClicked,
  MENU_ID_HISTORY,
  MENU_ID_COPY_FIX
} = await import('../src/background/context-menu.js');
const { migrateLegacyState } = await import('../src/background/state.js');

const cases = [];
function test(name, fn) {
  cases.push({ name, fn });
}

test('1. tab 类型 session → 调用 chrome.sessions.restore("tab-1")', async () => {
  const mock = installMock({
    // 故意不带 type 字段：真实 Session 没有这个字段
    sessions: [{ tab: { sessionId: 'tab-1', url: 'https://a.example/' }, lastModified: 111 }]
  });
  const result = await restoreLastClosedTab();
  assert.equal(mock.calls.restore.length, 1, 'restore 应被调用一次');
  assert.deepEqual(mock.calls.restore[0], ['tab-1'], '必须用 session.tab.sessionId 恢复');
  assert.equal(result.ok, true);
  assert.equal(result.url, 'https://a.example/');
});

test('2. window 类型 session → 调用 chrome.sessions.restore("win-1")（整窗恢复）', async () => {
  const mock = installMock({
    sessions: [{ window: { sessionId: 'win-1', tabs: [{ sessionId: 't1', url: 'https://b.example/' }] } }]
  });
  const result = await restoreLastClosedTab();
  assert.equal(mock.calls.restore.length, 1, 'restore 应被调用一次');
  assert.deepEqual(mock.calls.restore[0], ['win-1'], '必须用 session.window.sessionId 恢复整个窗口');
  assert.ok(
    !mock.calls.restore[0].includes('t1'),
    '不应恢复窗口内的某个 tab id'
  );
  assert.equal(result.ok, true);
});

test('3. tab 类型但缺 tab.sessionId → 调用无参 chrome.sessions.restore()', async () => {
  const mock = installMock({
    sessions: [{ tab: { url: 'https://a.example/' }, lastModified: 111 }]
  });
  const result = await restoreLastClosedTab();
  assert.equal(mock.calls.restore.length, 1);
  assert.deepEqual(mock.calls.restore[0], [], '必须是无参调用');
  assert.equal(result.ok, true);
});

test('4. restore 抛错 → 降级 chrome.tabs.create({ url, active: true })', async () => {
  // 4a. tab 类型
  let mock = installMock({
    restoreShouldThrow: true,
    sessions: [{ tab: { sessionId: 'tab-1', url: 'https://a.example/' } }]
  });
  let result = await restoreLastClosedTab();
  assert.equal(mock.calls.tabsCreate.length, 1, 'tab 类型应降级新建标签页');
  assert.deepEqual(mock.calls.tabsCreate[0], { url: 'https://a.example/', active: true });
  assert.equal(result.ok, true);

  // 4b. window 类型：降级用 window.tabs 里最后一个有 url 的 tab
  mock = installMock({
    restoreShouldThrow: true,
    sessions: [
      {
        window: {
          sessionId: 'win-1',
          tabs: [{ sessionId: 't1', url: 'https://first.example/' }, { sessionId: 't2', url: 'https://last.example/' }]
        }
      }
    ]
  });
  result = await restoreLastClosedTab();
  assert.equal(mock.calls.tabsCreate.length, 1, 'window 类型应降级新建标签页');
  assert.deepEqual(mock.calls.tabsCreate[0], { url: 'https://last.example/', active: true });
  assert.equal(result.ok, true);
});

test('5. getRecentlyClosed 返回空 → { ok:false, reason:"no-session" }，不调用 restore', async () => {
  const mock = installMock({ sessions: [] });
  const result = await restoreLastClosedTab();
  assert.deepEqual(result, { ok: false, reason: 'no-session' });
  assert.equal(mock.calls.restore.length, 0, '无记录时不得调用 restore');
});

test('6. session 既无 tab 也无 window → { ok:false, reason:"unsupported-session-type" }', async () => {
  const mock = installMock({ sessions: [{ lastModified: 222 }] });
  const result = await restoreLastClosedTab();
  assert.deepEqual(result, { ok: false, reason: 'unsupported-session-type' });
  assert.equal(mock.calls.restore.length, 0);
});

test('7. ensureMenus：菜单项已存在 → 走 update 分支，不 removeAll、不报 duplicate', async () => {
  const mock = installMock({
    storage: { copyFixEnabled: true },
    menus: [
      { id: MENU_ID_HISTORY, title: '历史记录', contexts: ['action'] },
      { id: MENU_ID_COPY_FIX, title: '复制/右键限制解除', type: 'checkbox', checked: false, contexts: ['action'] }
    ]
  });
  await ensureMenus();
  assert.equal(mock.calls.removeAll, 0, 'ensureMenus 绝不允许 removeAll');
  assert.equal(mock.calls.creates.length, 0, '已存在时不得 create');
  assert.equal(mock.calls.updates.length, 2, '两项都应走 update');
  assert.equal(mock.menuItems.get(MENU_ID_COPY_FIX).checked, true, 'checkbox 应同步成真实状态');
});

test('8. ensureMenus：菜单项不存在 → 走 create 分支，创建「历史记录」+「复制/右键限制解除」(checkbox)', async () => {
  const mock = installMock({ storage: { copyFixEnabled: false } });
  await ensureMenus();
  assert.equal(mock.calls.removeAll, 0);
  assert.equal(mock.calls.creates.length, 2, '应创建两项');
  assert.deepEqual(mock.calls.creates.map((c) => c.id), [MENU_ID_HISTORY, MENU_ID_COPY_FIX]);
  assert.equal(mock.calls.creates[0].title, '历史记录');
  assert.equal(mock.calls.creates[1].title, '复制/右键限制解除');
  assert.equal(mock.calls.creates[1].type, 'checkbox');
  assert.equal(mock.menuItems.size, 2);
});

test('9. rebuildMenus：先等 removeAll 的 callback 完成，再 create 两项', async () => {
  const mock = installMock({
    menus: [
      { id: MENU_ID_HISTORY, title: '历史记录', contexts: ['action'] },
      { id: MENU_ID_COPY_FIX, title: '复制/右键限制解除', type: 'checkbox', checked: false, contexts: ['action'] }
    ]
  });
  await rebuildMenus();
  assert.equal(mock.calls.removeAll, 1, '应调用一次 removeAll');
  assert.equal(mock.calls.creates.length, 2, '应重新创建两项');
  const iRemove = mock.opLog.indexOf('removeAll');
  const iRemoveDone = mock.opLog.indexOf('removeAll:done');
  const iCreate = mock.opLog.indexOf('create:' + MENU_ID_HISTORY);
  assert.ok(iRemove !== -1, 'opLog 应记录 removeAll');
  assert.ok(iRemoveDone !== -1, 'removeAll 的 callback 应被等待并触发');
  assert.ok(iCreate !== -1, 'opLog 应记录 create');
  assert.ok(iRemove < iRemoveDone, 'removeAll 的 callback 在删除完成后才触发');
  assert.ok(iRemoveDone < iCreate, '必须等 removeAll 完成后才能 create（否则有竞态）');
});

test('10. 菜单勾选态跟随 storage.copyFixEnabled（true → checked true，false → checked false）', async () => {
  let mock = installMock({ storage: { copyFixEnabled: true } });
  await ensureMenus();
  assert.equal(mock.menuItems.get(MENU_ID_COPY_FIX).checked, true);

  mock = installMock({ storage: { copyFixEnabled: false } });
  await ensureMenus();
  assert.equal(mock.menuItems.get(MENU_ID_COPY_FIX).checked, false);
});

test('11. 点菜单「历史记录」→ chrome.tabs.create({ url: "chrome://history" })', async () => {
  const mock = installMock();
  await handleMenuClicked({ menuItemId: MENU_ID_HISTORY });
  assert.equal(mock.calls.tabsCreate.length, 1);
  assert.deepEqual(mock.calls.tabsCreate[0], { url: 'chrome://history' });
});

test('12. 点「复制/右键限制解除」勾选 → 写入 copyFixEnabled=true 并补注入；取消 → 不再补注入', async () => {
  const mock = installMock({
    storage: { copyFixEnabled: false },
    tabs: [
      { id: 1, url: 'https://example.com/' },
      { id: 2, url: 'chrome://settings' } // 受限页面不应被注入
    ]
  });

  await handleMenuClicked({ menuItemId: MENU_ID_COPY_FIX, checked: true });
  assert.equal(mock.__state.storage.copyFixEnabled, true, '勾选后应写入 copyFixEnabled=true');
  assert.equal(mock.calls.executeScript.length, 2, '勾选后应给普通页面补注入 MAIN world + ISOLATED world 两个脚本');
  assert.equal(mock.calls.executeScript[0].target.tabId, 1);
  assert.equal(mock.calls.executeScript[0].world, 'MAIN', '核心解除脚本必须注入 MAIN world，否则覆写 preventDefault 对页面脚本无效');
  assert.deepEqual(mock.calls.executeScript[0].files, ['src/content/unblock-main.js']);
  assert.equal(mock.calls.executeScript[1].world, undefined, '样式与属性清理脚本留在默认的 ISOLATED world');
  assert.deepEqual(mock.calls.executeScript[1].files, ['src/content/copy-rightclick.js']);

  const injectedBefore = mock.calls.executeScript.length;
  await handleMenuClicked({ menuItemId: MENU_ID_COPY_FIX, checked: false });
  assert.equal(mock.__state.storage.copyFixEnabled, false, '取消勾选后应写入 copyFixEnabled=false');
  assert.equal(mock.calls.executeScript.length, injectedBefore, '取消勾选后不应再补注入');
});

test('13. local 旧键迁移：新键写入 + local 旧键删除', async () => {
  const mock = installMock({ storage: { enabled: true } });
  const migrated = await migrateLegacyState();
  assert.equal(migrated, true, '应发生迁移');
  assert.equal(mock.__state.storage.copyFixEnabled, true, '新键应写入');
  assert.equal('enabled' in mock.__state.storage, false, 'local 旧键必须删除');
});

test('14. sync 旧键迁移：新键写入 + sync 旧键删除', async () => {
  const mock = installMock({ sync: { enabled: true } });
  const migrated = await migrateLegacyState();
  assert.equal(migrated, true, '应发生迁移');
  assert.equal(mock.__state.storage.copyFixEnabled, true, '新键应写入');
  assert.equal('enabled' in mock.__state.sync, false, 'sync 旧键必须删除，否则下次唤醒会用旧值覆盖用户的选择');
});

test('15. 新键已存在时绝不迁移（用户的选择不能被旧值覆盖）', async () => {
  const mock = installMock({ storage: { copyFixEnabled: false }, sync: { enabled: true } });
  const migrated = await migrateLegacyState();
  assert.equal(migrated, false, '已有新键时不应迁移');
  assert.equal(mock.__state.storage.copyFixEnabled, false, '用户关掉的状态不能被 sync 里的旧值覆盖回开启');
  assert.equal('enabled' in mock.__state.sync, true, '不迁移时不应动 sync');
});

test('16. 开关切换后向普通页面广播 updateState（tabMessages）', async () => {
  const mock = installMock({
    storage: { copyFixEnabled: false },
    tabs: [{ id: 1, url: 'https://example.com/' }]
  });
  await handleMenuClicked({ menuItemId: MENU_ID_COPY_FIX, checked: true });
  assert.equal(mock.calls.tabMessages.length, 1, '应向普通页面发一条 updateState');
  assert.deepEqual(mock.calls.tabMessages[0].message, { action: 'updateState', copyFixEnabled: true });
  assert.equal(mock.calls.tabMessages[0].tabId, 1);
});

test('17. 两个 content 脚本的 STATE_EVENT 字面量必须一致', async () => {
  const main = await readFile(new URL('../src/content/unblock-main.js', import.meta.url), 'utf8');
  const iso = await readFile(new URL('../src/content/copy-rightclick.js', import.meta.url), 'utf8');
  const pick = (s) => (s.match(/const STATE_EVENT = '([^']+)'/) || [])[1];
  const a = pick(main);
  const b = pick(iso);
  assert.ok(a, 'unblock-main.js 应定义 STATE_EVENT');
  assert.ok(b, 'copy-rightclick.js 应定义 STATE_EVENT');
  assert.equal(a, b, '事件名不一致会让 MAIN 侧永远收不到状态，用户再也关不掉解除功能');
});

test('18. MAIN world 脚本必须安全默认关闭', async () => {
  const main = await readFile(new URL('../src/content/unblock-main.js', import.meta.url), 'utf8');
  assert.match(
    main,
    /let enabled = false;/,
    'MAIN 侧必须默认关闭：默认开启时，一旦 ISOLATED 注入失败，该页就成了「有补丁、没遥控器」，用户关掉开关也关不掉'
  );
});

let failed = 0;
for (const c of cases) {
  try {
    await c.fn();
    console.log('[PASS] ' + c.name);
  } catch (e) {
    failed += 1;
    console.log('[FAIL] ' + c.name);
    console.log('       ' + (e && e.message ? e.message : String(e)));
  }
}
console.log('');
console.log('共 ' + cases.length + ' 条用例，通过 ' + (cases.length - failed) + ' 条，失败 ' + failed + ' 条');
if (failed > 0) {
  process.exitCode = 1;
}
