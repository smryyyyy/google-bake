// copy-rightclick.js —— 解除网页的复制限制、恢复右键菜单（运行在 ISOLATED world）
// 由 background 补注入，或由 manifest 的 content_scripts 自动注入。
// 本脚本必须幂等：重复注入时直接跳过，避免重复安装。
//
// 【与 MAIN world 的分工】
//   unblock-main.js（world: "MAIN"）负责核心解除：覆写 Event.prototype.preventDefault，
//   让它对 contextmenu / copy / cut 等事件静默失效 —— 网站自己的 handler 照常执行，
//   只是阻止不了浏览器默认行为，所以拖拽上传、粘贴进编辑器、滑块、按钮都不会被破坏。
//
//   本脚本负责剩下两件必须留在 ISOLATED world 的事：
//     1. 注入 user-select 样式，覆盖 CSS 层面的禁选中；
//     2. 清理页面写回的 on* 内联属性，并用 MutationObserver 持续清理。
//
//   这里**不再注册任何 capture 拦截器**：capture 阶段 stopPropagation 会把事件整个切断，
//   实测 8 类事件上网站自己的 handler 全部收不到事件（8/8），
//   拖拽上传、粘贴到富文本编辑器、滑块都会失效。

(function () {
  // 幂等标记：已安装过就直接返回
  const INSTALL_FLAG = '__copyRightClickFixInstalled';
  if (window[INSTALL_FLAG]) {
    return;
  }
  window[INSTALL_FLAG] = true;

  const STYLE_ID = 'copy-enabler-style';

  // 允许自由选中的样式
  const CSS_TEXT = [
    '* {',
    '  -webkit-user-select: auto !important;',
    '  -moz-user-select: auto !important;',
    '  -ms-user-select: auto !important;',
    '  user-select: auto !important;',
    '}'
  ].join('\n');

  // 需要清空的行内事件属性（页面用属性方式注册的处理器）
  const INLINE_HANDLERS = [
    'oncontextmenu',
    'onselectstart',
    'ondragstart',
    'onmousedown',
    'oncut',
    'oncopy',
    'onpaste'
  ];

  // 与 MAIN world 脚本约定的状态通道（DOM 事件跨 world 可见）
  const STATE_EVENT = 'copy-fix-state-change';

  let styleEl = null;
  let observer = null;
  let enabled = false;

  /**
   * 把开关状态通知给 MAIN world 的 unblock-main.js。
   * MAIN world 读不到 chrome.storage，只能靠这个通道。
   */
  function notifyMain(next) {
    try {
      window.dispatchEvent(new CustomEvent(STATE_EVENT, { detail: !!next }));
    } catch (e) {
      // CustomEvent 不可用的极端环境忽略：样式与属性清理仍然生效
    }
  }

  /**
   * 确保样式元素存在。
   * document_start 阶段 document.head 可能还不存在，先挂到 documentElement，
   * 等 head 出现后再迁移过去。
   */
  function ensureStyle() {
    if (styleEl && styleEl.isConnected) {
      if (document.head && styleEl.parentNode !== document.head) {
        document.head.appendChild(styleEl);
      }
      return;
    }
    let el = document.getElementById(STYLE_ID);
    if (!el) {
      el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = CSS_TEXT;
    }
    styleEl = el;
    const host = document.head || document.documentElement;
    if (host) {
      host.appendChild(el);
    }
  }

  /**
   * 移除样式元素
   */
  function removeStyle() {
    if (styleEl) {
      styleEl.remove();
      styleEl = null;
    }
    const stale = document.getElementById(STYLE_ID);
    if (stale) {
      stale.remove();
    }
  }

  /**
   * 清空单个元素上的行内事件处理器（同时处理 IDL 属性与 content 属性两种写法）
   */
  function cleanElement(el) {
    if (!el || el.nodeType !== 1) {
      return;
    }
    for (const name of INLINE_HANDLERS) {
      try {
        if (el[name] !== null && el[name] !== undefined) {
          el[name] = null;
        }
      } catch (e) {
        // 某些元素（如 SVG）可能不允许赋值，忽略
      }
      try {
        if (el.hasAttribute(name)) {
          el.removeAttribute(name);
        }
      } catch (e) {
        // 忽略
      }
    }
  }

  /**
   * 清空 document 与 document.body 上的行内事件处理器
   */
  function cleanDocumentHandlers() {
    for (const name of INLINE_HANDLERS) {
      try {
        document[name] = null;
      } catch (e) {
        // 忽略
      }
    }
    const body = document.body;
    if (body) {
      for (const name of INLINE_HANDLERS) {
        try {
          if (body[name] !== null && body[name] !== undefined) {
            body[name] = null;
          }
          if (body.hasAttribute(name)) {
            body.removeAttribute(name);
          }
        } catch (e) {
          // 忽略
        }
      }
    }
  }

  /**
   * 清理页面中所有元素上的行内事件处理器
   */
  function cleanAllElements() {
    cleanDocumentHandlers();
    const all = document.querySelectorAll ? document.querySelectorAll('*') : [];
    for (const el of all) {
      cleanElement(el);
    }
  }

  /**
   * 开启功能：注入样式、清属性、启动观察器。
   * 事件层面的解除由 MAIN world 的 unblock-main.js 负责，这里不再注册拦截器。
   */
  function enable() {
    if (enabled) {
      ensureStyle();
      cleanDocumentHandlers();
      return;
    }
    enabled = true;
    ensureStyle();
    cleanAllElements();
    startObserver();
  }

  /**
   * 关闭功能：移除样式、断开观察器。
   * 已注册的事件监听器一个都没有 —— 网站行为完全恢复原状。
   */
  function disable() {
    enabled = false;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    removeStyle();
  }

  /**
   * MutationObserver：持续清理新插入元素上的行内事件属性（应对 SPA 动态渲染），
   * 并持续确保样式元素还在。
   */
  function startObserver() {
    if (observer) {
      return;
    }
    observer = new MutationObserver((mutations) => {
      let needClean = false;
      for (const m of mutations) {
        if (m.type === 'childList' && m.addedNodes && m.addedNodes.length) {
          needClean = true;
          for (const node of m.addedNodes) {
            if (node.nodeType === 1) {
              cleanElement(node);
              const descendants = node.querySelectorAll ? node.querySelectorAll('*') : [];
              for (const el of descendants) {
                cleanElement(el);
              }
            }
          }
        } else if (m.type === 'attributes' && m.target) {
          // 页面又给元素写回了 on* 属性，重新清掉
          needClean = true;
          cleanElement(m.target);
        }
      }
      if (needClean) {
        cleanDocumentHandlers();
      }
      ensureStyle();
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: INLINE_HANDLERS
    });
  }

  /**
   * 应用目标状态，并同步通知 MAIN world
   */
  function applyState(next) {
    if (next) {
      enable();
    } else {
      disable();
    }
    notifyMain(!!next);
  }

  // 初始状态：以 chrome.storage.local 为准。
  // MAIN world 脚本在 document_start 最早执行，那时还读不到真实开关状态，
  // 所以它乐观地按「开启」处理，这里读到真实状态后立刻纠正。
  // 之所以可以乐观，是因为「让 preventDefault 失效」完全可逆 —— 纠正成关闭后网站行为完全恢复。
  //
  // 样式注入与属性清理必须等确认开启后再做：on* 属性一旦被清空就恢复不了，
  // 开关明明是关闭的却把网页的内联限制永久解除，是不能接受的。
  notifyMain(true);
  try {
    chrome.storage.local.get('copyFixEnabled', (data) => {
      applyState(!!(data && data.copyFixEnabled));
    });
  } catch (e) {
    console.warn('[copy-rightclick-fix] 读取初始状态失败，保持乐观开启：', e);
  }

  // 兜底：storage 变化时同步（正常路径由 background 广播 updateState 消息）
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes && changes.copyFixEnabled) {
        applyState(!!changes.copyFixEnabled.newValue);
      }
    });
  } catch (e) {
    // 忽略
  }

  // 响应 background 的状态广播
  chrome.runtime.onMessage.addListener((request) => {
    if (request && request.action === 'updateState') {
      applyState(!!request.copyFixEnabled);
    }
  });
})();
