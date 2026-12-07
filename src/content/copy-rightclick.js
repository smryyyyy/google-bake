// content.js —— 解除网页的复制限制、恢复右键菜单
// 由 background.js 补注入，或由 manifest 的 content_scripts 自动注入。
// 本脚本必须幂等：重复注入时直接跳过，避免重复安装。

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

  // 需要在 capture 阶段拦截的事件：阻止网站自己的 handler 重新禁用功能
  const BLOCK_EVENTS = [
    'contextmenu',
    'copy',
    'cut',
    'paste',
    'select',
    'selectstart',
    'mousedown',
    'dragstart'
  ];

  let styleEl = null;
  let observer = null;
  let enabled = false;
  const listeners = []; // 已注册的拦截器，关闭时按引用移除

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
   * 拦截器：在 capture 阶段阻断事件继续传播，网站自己的 handler 拿不到事件
   */
  function blockHandler(e) {
    e.stopPropagation();
    e.stopImmediatePropagation();
  }

  /**
   * 开启功能：注入样式、清属性、注册拦截器、启动观察器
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
    for (const type of BLOCK_EVENTS) {
      document.addEventListener(type, blockHandler, true);
      listeners.push([type, blockHandler]);
    }
    startObserver();
  }

  /**
   * 关闭功能：移除样式、断开观察器、注销拦截器，恢复页面初始行为
   */
  function disable() {
    enabled = false;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    for (const pair of listeners) {
      document.removeEventListener(pair[0], pair[1], true);
    }
    listeners.length = 0;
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
   * 应用目标状态
   */
  function applyState(next) {
    if (next) {
      enable();
    } else {
      disable();
    }
  }

  // 初始状态：以 chrome.storage.local 为准。
  // 但拦截器必须同步装上 —— document_start 阶段页面脚本可能先于 storage 的异步回调执行，
  // 若等回调回来再装，网站的 oncontextmenu / oncopy 会先跑一遍并把功能重新禁掉。
  // 所以先同步启用，再异步读状态做校正；读取失败时保持已启用，不主动关闭。
  enable();
  try {
    chrome.storage.local.get('copyFixEnabled', (data) => {
      applyState(!!(data && data.copyFixEnabled));
    });
  } catch (e) {
    console.warn('[copy-rightclick-fix] 读取初始状态失败，保持已启用：', e);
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
