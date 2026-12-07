// unblock-main.js —— 运行在页面自己的 JS 环境（world: "MAIN"）
//
// 【为什么必须是 MAIN world】
// ISOLATED world 有独立的 JS 环境（独立的原型链与全局对象），
// content script 在那里覆写 Event.prototype.preventDefault，对页面自己的脚本毫无影响。
// 只有注入到 MAIN world 才能真正改变网站脚本的行为。
//
// 【做法】覆写 Event.prototype.preventDefault，让它对目标事件静默失效：
//   - 网站自己的 handler 照常执行 —— 拖拽上传、粘贴进富文本编辑器、滑块、按钮全部正常
//   - 只是它们调用的 preventDefault 不再生效 → 浏览器默认行为保留
//     （原生右键菜单、复制、剪切、选中）
//
// 这是对「capture 阶段 stopPropagation 拦截」的根本改进：后者会把事件整个切断，
// 实测 8 类事件上网站自己的 handler 全部收不到（8/8），网页功能被误伤。

(function () {
  // 幂等标记：MAIN world 里重复注入直接跳过（幂等标记本身不触发任何限制解除动作）
  const FLAG = '__copyFixMainInstalled';
  if (window[FLAG]) {
    return;
  }
  window[FLAG] = true;

  // 这些事件上的 preventDefault 一律失效
  const NEUTRALIZE = new Set([
    'contextmenu',
    'copy',
    'cut',
    'paste',
    'select',
    'selectstart',
    'mousedown',
    'dragstart'
  ]);

  // 与 ISOLATED world 脚本约定的状态通道（DOM 事件跨 world 可见）
  const STATE_EVENT = 'copy-fix-state-change';

  // 安全默认关闭：MAIN world 在 document_start 最早执行，此时还读不到真实开关状态。
  // 若默认开启，一旦 ISOLATED 脚本注入失败（sandboxed iframe、标签页正在关闭等），
  // 该页面就成了「有补丁、没遥控器」—— 用户关掉开关后它仍处于解除状态，只能刷新。
  // 默认关闭 + 由 ISOLATED 显式通知开启，可保证「关不掉」永远不会发生。
  let enabled = false;

  const originalPreventDefault = Event.prototype.preventDefault;
  Event.prototype.preventDefault = function () {
    if (enabled && NEUTRALIZE.has(this.type)) {
      return; // 静默失效：网站 handler 照常跑完，只是阻止不了默认行为
    }
    return originalPreventDefault.apply(this, arguments);
  };

  // 旧式写法 e.returnValue = false 也等价于 preventDefault，一并让它失效
  const returnValueDesc = Object.getOwnPropertyDescriptor(Event.prototype, 'returnValue');
  if (returnValueDesc && returnValueDesc.set) {
    Object.defineProperty(Event.prototype, 'returnValue', {
      configurable: true,
      enumerable: returnValueDesc.enumerable,
      get: returnValueDesc.get,
      set(value) {
        if (enabled && NEUTRALIZE.has(this.type)) {
          return;
        }
        return returnValueDesc.set.call(this, value);
      }
    });
  }

  // 【固有限制】ISOLATED world 无法直接调用 MAIN world 的函数（两个 world 的全局对象隔离），
  // 而 MAIN world 脚本又读不到 chrome.storage，所以状态只能走 DOM 事件通道。
  // 代价是页面脚本也能伪造这个事件把 enabled 打开 —— 但它自己本来就能 preventDefault，
  // 强制打开伤的只是它自己的页面，收益为零；用户刷新页面即可恢复。
  // 真正的根治要放弃 MAIN world、退回 capture 拦截，代价是误伤网站功能（8/8 类事件被切断）。
  // 配合上面「安全默认关闭」，最坏情况是某页被页面脚本打开，用户仍可刷新或重新关一次。
  //
  // 用 capture 阶段接收，确保早于页面自己的监听器
  window.addEventListener(STATE_EVENT, function (event) {
    enabled = !!(event && event.detail);
  }, true);
})();
