<h1 align="center">恢复关闭标签页 · 复制右键解除 v3.0.0</h1>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?style=flat-square&logo=googlechrome&logoColor=white" alt="Manifest V3">
  <img src="https://img.shields.io/badge/Service%20Worker-ESM-F7DF1E?style=flat-square&logo=javascript&logoColor=black" alt="Service Worker ESM">
  <img src="https://img.shields.io/badge/Node.js-22+-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/Chrome%20API-sessions%20%7C%20contextMenus-607D8B?style=flat-square&logo=googlechrome&logoColor=white" alt="Chrome API">
  <img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT License">
</p>

<p align="center">
  Chrome 扩展：<b>左键单击图标恢复上一个关闭的标签页</b>，<b>右键图标打开菜单</b>（历史记录 / 复制·右键限制解除开关）。<br>
  <b>零依赖、零构建、零打包 —— clone 下来直接「加载已解压的扩展程序」即可使用。</b>
</p>

---

## 功能特点

### 恢复关闭标签页

- **左键单击扩展图标** → 恢复上一个关闭的标签页
- 用 Chrome 原生 `chrome.sessions` API 实现（`chrome.sessions.getRecentlyClosed({ maxResults: 1 })`）:
  - 最近关闭的是**标签页** → 恢复**该标签页**（`chrome.sessions.restore(session.tab.sessionId)`）
  - 最近关闭的是**整个窗口** → 恢复**整个窗口**（`chrome.sessions.restore(session.window.sessionId)`）
  - 与 Chrome 原生 **`Ctrl+Shift+T`** 行为一致，不会丢掉同时关掉的其它页面
  - `sessions.restore` 失败 → 降级为 `chrome.tabs.create({ url, active: true })` 新建标签页
  - 根本没有任何可恢复的记录 → 图标角标闪红色 `X`
- 恢复成功时角标闪绿色 `OK`

> 实现依据：Chromium 的 `Session` 对象只有 `lastModified` / `tab` / `window` 三个字段，**既没有 `type` 字段，也没有 `sessionId` 字段**；`sessionId` 挂在 `session.tab.sessionId` 与 `session.window.sessionId` 上，且 `tab` 与 `window` 二选一（官方描述："Either this or Session.window will be set"）。因此类型判断只能看 `session.tab` / `session.window` 是否存在。

### 复制 / 右键限制解除

分两个 world 协作：

- **MAIN world**（`src/content/unblock-main.js`）—— 核心解除。覆写 `Event.prototype.preventDefault` 与 `returnValue` setter，让它们对 `contextmenu / copy / cut / paste / select / selectstart / mousedown / dragstart` 静默失效。**网站自己的 handler 照常执行**，只是阻止不了浏览器默认行为
- **ISOLATED world**（`src/content/copy-rightclick.js`）—— 注入 `user-select: auto !important` 样式覆盖 CSS 层面的禁选中，并用 `MutationObserver` 持续清理页面写回的 `on*` 内联事件属性

效果：

- 解除网页的复制限制，可以自由选中并复制文本
- 恢复浏览器原生右键菜单
- 覆盖 iframe 内部内容（`all_frames: true` + `match_about_blank: true`）
- **开关即时生效**：勾选/取消后立即对所有标签页生效，并自动补注入 content script
- **不误伤网站功能**：拖拽上传、粘贴进富文本编辑器、滑块、按钮点击全部照常工作

> **为什么不用 capture 阶段拦截**：那种做法（`stopPropagation`）会把事件整个切断 —— 实测 8 类事件上网站自己的 handler **全部收不到事件（8/8）**，拖拽上传、粘贴到编辑器、滑块都会失效。覆写 `preventDefault` 则是「让阻止失效」而不是「让事件消失」，网站功能不受影响。
>
> **为什么必须在 MAIN world**：ISOLATED world 有独立的原型链与全局对象，在那里覆写 `Event.prototype` 对页面自己的脚本毫无影响。

### 右键菜单（只有两项）

| 菜单项 | 行为 |
|--------|------|
| 历史记录 | 打开 Chrome 自带历史记录页 `chrome://history` |
| 复制/右键限制解除 | **勾选项**，勾上/取消后立即对所有标签页生效 |

### 角标（badge）反馈

| 角标 | 含义 |
|------|------|
| 蓝色 `ON` | 复制/右键限制解除**已开启** |
| 无 | 复制/右键限制解除**已关闭** |
| 绿色 `OK` | 刚刚成功恢复了关闭的标签页（约 1.2 秒后自动恢复成 `ON` 或空白） |
| 红色 `X` | 没有可恢复的标签页（约 1.2 秒后自动恢复成 `ON` 或空白） |

### 工程细节

- **状态唯一真相源是 `chrome.storage.local`**：绝不用模块级变量当状态源 —— MV3 Service Worker 空闲约 30 秒会被回收，内存状态会丢
- **右键菜单「幂等 upsert」**：service worker 每次唤醒只做「菜单项存在则 `update`、不存在则 `create`、**不删除任何菜单项**」；只在安装/更新（`onInstalled`）与浏览器启动（`onStartup`）时整体重建（先等 `removeAll` 的回调真正完成，再逐项 `create`）。顶层绝不做「删除重建」，是为了避免「唤醒原因恰好是用户点了某个菜单项」时菜单项在点击事件派发前被删掉，表现为**菜单点了没反应**
- **菜单操作串行化**：顶层 upsert 与整体重建排队执行，避免两者交叉导致菜单项状态错乱
- **旧版本状态自动迁移**：旧键 `enabled` → 新键 `copyFixEnabled`，迁移后旧键被删除，升级不丢开关状态

---

## 快速开始

### 1、克隆仓库

```bash
git clone https://github.com/smryyyyy/google-bake.git
cd google-bake
```

### 2、加载扩展

1. 打开 Chrome，地址栏输入 `chrome://extensions`，回车
2. 右上角打开「**开发者模式**」
3. 点左上角「**加载已解压的扩展程序**」
4. 选择 `google-bake` **这个目录本身**（不是它的子目录）
5. 扩展列表里会出现「恢复关闭标签页 · 复制右键解除」（版本 3.0.0）

### 3、从 v1.3.0 升级

- **若扩展目录路径没变** → 扩展 ID 不变，Chrome 里的已加载扩展直接点「**重新加载**」即可，不需要重新添加、不需要卸载
- **若换了目录**（例如从本地旧目录换成 clone 出来的 `google-bake`）→ 扩展 ID 会变，需要在 `chrome://extensions` 里删掉旧扩展、重新「加载已解压的扩展程序」；开关状态随扩展 ID 存储，需重新勾选一次
- 旧的开关状态会自动迁移（`enabled` → `copyFixEnabled`），**原来的开关状态不丢**
- 菜单里的勾选态、角标都会在重新加载后按真实状态刷新

> **注意**：解压版扩展不会自动更新，改动后需要在 `chrome://extensions` 里点「重新加载」。

---

## 使用说明

| 操作 | 说明 |
|------|------|
| 左键单击图标 | 恢复上一个关闭的标签页（关的是整窗就恢复整窗） |
| 右键单击图标 | 打开菜单：历史记录 / 复制·右键限制解除开关 |
| 菜单 → 历史记录 | 打开 `chrome://history` |
| 菜单 → 复制/右键限制解除 | 勾选即开启，取消即关闭，立即对所有标签页生效 |
| 蓝色 `ON` 角标 | 限制解除已开启 |
| 绿色 `OK` 角标 | 刚刚恢复成功 |
| 红色 `X` 角标 | 没有可恢复的标签页 |

### 跑测试

```bash
cd google-bake
node tests/extension-mock.test.mjs
```

用 mock 的 `chrome` API（`storage` / `sessions` / `tabs` / `contextMenus` / `action` / `scripting` / `runtime`）覆盖这些行为，逐条打印 `PASS` / `FAIL`，全部通过时退出码为 0：

- session 类型判断：`tab` 类型 → `sessions.restore(tab.sessionId)`；`window` 类型 → `sessions.restore(window.sessionId)`（**整窗恢复**）；缺 `sessionId` → 无参 `restore()`；两者皆无 → `unsupported-session-type`
- `sessions.restore` 抛错 → 降级 `chrome.tabs.create({ url, active: true })`；无记录 → `no-session`
- 菜单：`ensureMenus()` 走 upsert（**不调用 `removeAll`**）、`rebuildMenus()` 必须等 `removeAll` 的回调完成再 `create`、勾选态跟随 `storage.copyFixEnabled`
- 菜单点击：打开 `chrome://history`、勾选开关写入状态并补注入 content script

只依赖 Node 内置模块，**不用装任何依赖、不用启动 Chrome**（Node ≥ 22 即可，`src/` 下的 ESM 由 Node 的模块语法检测直接加载）。

### 重新生成主图标

现役流程分两步：**AI 出主图 → 脚本处理成四个尺寸**。

**第 1 步 · AI 主图。** 模型输出不了真正的 alpha 通道，所谓的「透明背景」会被画成棋盘格图案，所以提示词里要求底板是**不透明的纯色方块**：

```text
1:1 正方形；整块深色 #1E2430 方块铺满四边、四角为直角、无棋盘格背景；
中央一个白色回转箭头（圆弧绕约 270°、末端收出实心三角箭头指向左下、线宽约画布 11%）；
扁平化，无阴影、无渐变、无文字。
```

**第 2 步 · 脚本处理**（依赖 Pillow + numpy + scipy）：

```bash
python3 scripts/make_icon.py --master /path/to/master.png --out icons
```

脚本只做几何处理，**不改箭头造型**：

1. 连通域精确取出白色箭头（排除噪点与底色高光），量出包围盒
2. 把箭头放大到占画布 62% 并居中贴回纯色底板（模型给的箭头偏小、也不一定居中）
3. LANCZOS 缩放到 16/32/48/128（`reducing_gap=3.0` 保证大比例降采样的边缘质量）
4. 叠**按尺寸重算**的圆角遮罩（半径 = 边长 × 22%，内缩 0.4px）→ 四角严格透明

> 圆角必须按尺寸重算：AI 图里的圆角只有边长的约 5%，直接缩到 16px 会塌成方角。

跑完会自检并打印每个尺寸的四角 alpha、箭头包围盒与占比：

```text
  icon-16  四角alpha=[0, 0, 0, 0] 中心alpha=255 OK 箭头bbox=(4,4)-(12,11) 占宽 56%
  icon-128 四角alpha=[0, 0, 0, 0] 中心alpha=255 OK 箭头bbox=(26,29)-(101,98) 占宽 59%
```

旧版纯标准库矢量脚本 `scripts/make_icons.py`（生成「回退箭头」样式）保留作存档，已不再是主流程。

---

## 项目结构

```bash
google-bake/
├── manifest.json                     # MV3 清单（无 default_popup；两个 content_scripts 分别跑 MAIN / ISOLATED world）
├── src/
│   ├── background/
│   │   ├── service-worker.js         # 入口：装配各模块、注册顶层监听
│   │   ├── state.js                  # storage 封装（copyFixEnabled + 旧键 enabled 迁移）
│   │   ├── action.js                 # 左键单击处理 + badge 归位与反馈
│   │   ├── context-menu.js           # ensureMenus（幂等 upsert）+ rebuildMenus（整体重建）+ 菜单点击处理 + 勾选态同步
│   │   ├── restore.js                # sessions 取最近关闭并恢复（含降级路径）
│   │   └── copy-fix.js               # 复制限制解除：状态切换、补注入、图标标题
│   ├── content/
│   │   ├── unblock-main.js           # MAIN world：覆写 preventDefault，解除事件层面的限制
│   │   └── copy-rightclick.js        # ISOLATED world：注入 user-select 样式 + 清理 on* 内联属性
│   └── lib/
│       └── util.js                   # 常量与小工具
├── tests/
│   └── extension-mock.test.mjs       # mock 版 chrome API 单元测试（不启动 Chrome、不装依赖）
├── icons/
│   └── icon-16/32/48/128.png         # 主图标（回转箭头）
├── scripts/
│   ├── make_icon.py                  # 现役：AI 主图 → 多尺寸 PNG（放大居中 / 按尺寸重算圆角）
│   └── make_icons.py                 # 旧版：纯标准库矢量生成「回退箭头」图标（存档）
├── .gitignore
├── LICENSE
└── README.md
```

---

## 技术栈

| 组件 | 用途 |
|------|------|
| Chrome Manifest V3 | 扩展清单 / 权限 / content script 注入 |
| Service Worker（ESM，`type: module`） | 后台逻辑：菜单、状态、恢复 |
| `chrome.sessions` | 读取并恢复最近关闭的标签页 / 窗口 |
| `chrome.contextMenus` | 右键图标菜单 |
| `chrome.storage.local` | 开关状态持久化（唯一真相源） |
| `chrome.scripting` | 开关切换后向已打开标签页补注入 content script |
| `chrome.action` | 图标角标（badge）与标题 |
| MAIN world Content Script | 覆写 `Event.prototype.preventDefault` / `returnValue`，让阻止默认行为对目标事件失效 |
| ISOLATED world Content Script + `MutationObserver` | 注入 `user-select` 样式 + 持续清理 `on*` 内联属性 |
| Node.js 22+（仅测试） | 纯 `node:assert/strict` 手写用例 + mock chrome API，零依赖、不用测试框架 |
| Python 3 + Pillow / numpy / scipy（仅图标脚本） | 连通域提取、缩放、圆角遮罩 |

---

## 常见问题

### 右键菜单点了没反应

这正是「顶层删除重建」会踩的坑：本扩展的 service worker **每次唤醒只做幂等 upsert、绝不 `removeAll`**，只在安装/更新与浏览器启动时整体重建。若你自行改过菜单逻辑并出现了这个症状，先确认唤醒路径里没有 `removeAll`。

### 扩展重新加载后，之前打开的页面没生效

Chrome 不会把新版 content script 重新注入到已打开的页面，旧版本的拦截器会一直残留到该页面刷新为止（新旧脚本的幂等标记是同一个，双实例会互相打架）。**刷新一次页面**即可，不需要改脚本。

### 恢复失败、只闪红色 `X`

- 当前浏览器会话里没有任何可恢复的记录
- 恢复的页面是 `chrome://`、`devtools://`、`chrome-extension://` 这类内部页面 —— 降级新建也会失败
- `chrome.sessions` 受「继续上次浏览 / 关闭标签页后清除历史记录」等 Chrome 自身设置影响，记录已被清除时只能新建标签页兜底

### 复制限制没被解除

限制解除只覆盖**普通网页**：`chrome://`、`devtools://`、`chrome-extension://` 以及 Chrome 应用商店页面不注入 content script。另外确认菜单里的「复制/右键限制解除」是勾选状态，且角标显示蓝色 `ON`。

### 开了开关后，网页的拖拽上传 / 粘贴 / 滑块坏了

不会。本扩展**不再注册任何事件拦截器** —— 开关开启时网站自己的 handler 全部照常执行，被改变的只有「它们调用的 `preventDefault` 不再生效」。如果你在别的扩展或老版本上遇到过拖拽上传、粘贴进富文本编辑器失效，那正是 capture 阶段 `stopPropagation` 拦截造成的，本实现没有这个问题。

### 开关是关的，但网页的内联限制好像也没了

不会。ISOLATED world 的样式注入与 `on*` 属性清理**只在确认开关开启后才执行**；MAIN world 那边**默认关闭**，要等 ISOLATED 读到真实状态后显式通知才开启。所以「开关关着、网页限制却被解除」这种状态不会出现 —— 即便 ISOLATED 脚本注入失败（sandboxed iframe、标签页正在关闭），该页也只是解除失效，而不是「关不掉」。

### 恢复的是整个窗口而不是单个标签页

这是预期行为，与 Chrome 原生 `Ctrl+Shift+T` 一致：最近关闭的那一项是整个窗口时，就恢复整个窗口。

### 图标四角是方角

AI 主图里的圆角只有边长的约 5%，直接缩到 16px 会塌成方角。必须用 `scripts/make_icon.py` 的**按尺寸重算**圆角遮罩（半径 = 边长 × 22%，内缩 0.4px）重新生成。

---

## 许可证

MIT License

---

*本软件由 AI 辅助编写。*
