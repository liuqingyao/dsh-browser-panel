# dsh-browser-panel

[English](README.md) | 中文

一个给 DeepSeek Harness 右侧栏用的受控 Chromium 面板。Agent 通过 `browser_*` 工具驱动它，你看到的是同一个页面，也可以直接在里面操作。

仓库：<https://github.com/liuqingyao/dsh-browser-panel>

- **Desktop（Electron）：** 面板向宿主申请 guest 租约，嵌入真实的 `<webview>`。渲染、滚动、字体和视频全部由 Chromium 直接输出，行为和内置浏览器一致。
- **Web（没有 Electron 桥）：** 回退到宿主上的无头 Chromium，按面板的实际设备分辨率推流。

## 环境要求

- 原生载体需要 DSH Desktop。Web 载体走流式回退，但机器上需要有 Chrome 系列浏览器。
- 没有运行时依赖，也不需要构建步骤。

## 安装

在 **插件 → 添加插件** 中选择包目录（本地目录安装），或者把已发布的版本写进插件市场索引，再从 Discover 里安装。

安装完成后需要刷新一次页面，让客户端模块编进模块表；然后打开右侧栏，从指南里选 **受控浏览器**。

## 工具

| 工具 | 作用 |
| --- | --- |
| `browser_open` | 打开一个 HTTP(S) 地址并等待页面加载完成。 |
| `browser_read` | 读取页面：可见正文、链接或 HTML。 |
| `browser_click` | 按 CSS 选择器、可见文字或坐标点击。 |
| `browser_type` | 往当前聚焦或指定元素里输入文字，可选提交。 |
| `browser_key` | 发送一次按键，例如 Enter、Tab、Escape、ArrowDown。 |
| `browser_scroll` | 按偏移滚动，或跳到页面顶部／底部。 |
| `browser_history` | 后退、前进或刷新。 |
| `browser_state` | 报告当前地址和标题。 |
| `browser_eval` | 在页面里执行一段 JavaScript 表达式。 |
| `browser_screenshot` | 把页面保存成 PNG 文件（仅流式载体）。 |

## 工作原理

宿主工具与面板之间通过 `127.0.0.1` 上的本地 HTTP 桥连接（端口 47821–47844）：

- 面板上报自身状态，并打开一条 SSE 流；
- 一次工具调用变成该流上的一条 `cmd` 消息；
- 面板在自己的视图里执行命令，再把结果回传。

原生载体下，桥上没有页面像素流。

## 已知限制

- 弹窗、下载和原生对话框遵循 Desktop 的 guest 策略：一律拒绝。
- `browser_screenshot` 无法截取原生 Electron 视图，guest 拒绝 `capturePage`。请改用 `browser_read` 或流式载体。
- 原生载体依赖 Desktop 的 guest 桥（`window.dshDesktop.browser`）。它不属于文档化的插件 API，未来 DSH 版本可能调整；桥不存在时插件会自动降级到流式载体。
- 每个会话一个面板；工具驱动的是当前已连接的那个面板。
- 流式回退会在临时 profile 里保留一个无头 Chromium，因此 cookie 不会跨重启保留。

## 开发

```bash
node --check index.js && node --check client.js
```

宿主侧是 `index.js`（工具、桥、CDP 回退），客户端侧是 `client.js`（右侧栏标签、原生视图、流式视图）。两者都不需要编译。

## 许可证

MIT
