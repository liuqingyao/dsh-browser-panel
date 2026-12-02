# dsh-browser-panel

English | [中文](README.zh.md)

A controlled Chromium panel for the DeepSeek Harness right sidebar. The agent
drives it with `browser_*` tools; you watch and interact with the same page.

Repository: <https://github.com/liuqingyao/dsh-browser-panel>

- **Desktop (Electron):** the panel takes a guest lease from the host and embeds a
  real `<webview>`. Rendering, scrolling, fonts and video come from Chromium
  directly, so it behaves like the built-in browser.
- **Web (no Electron bridge):** falls back to a headless Chromium on the Host,
  streaming frames at the panel's exact device resolution.

## Requirements

- DSH Desktop for the native carrier. The Web carrier works through the streamed
  fallback but needs a Chrome-family browser on the machine.
- No runtime dependencies and no build step.

## Install

Add the package directory from **Plugins → Add plugin** (a local directory
install), or list the published version in a plugin market index and install it
from Discover.

After installing, reload the page once so the client module is composed into the
module table, then open the right sidebar and pick **Controlled browser** from the
guide.

## Tools

| Tool | What it does |
| --- | --- |
| `browser_open` | Open an HTTP(S) address and wait for the page to load. |
| `browser_read` | Read the page as visible text, its links, or its HTML. |
| `browser_click` | Click by CSS selector, by visible text, or by coordinates. |
| `browser_type` | Type into the focused field or a selected field, optionally submitting. |
| `browser_key` | Send one key press such as Enter, Tab, Escape or ArrowDown. |
| `browser_scroll` | Scroll by an offset or jump to the top or bottom. |
| `browser_history` | Go back, go forward, or reload. |
| `browser_state` | Report the current address and title. |
| `browser_eval` | Run a JavaScript expression in the page. |
| `browser_screenshot` | Save the page as a PNG file (streamed view only). |

## How it works

A loopback HTTP bridge on `127.0.0.1` (ports 47821-47844) connects the Host tools
to the panel:

- the panel posts its state and opens an SSE stream;
- a tool call becomes a `cmd` message on that stream;
- the panel runs the command inside its own view and posts the result back.

No page pixels cross the bridge in the native carrier.

## Limitations

- Popups, downloads and native dialogs follow the Desktop guest policy: they are
  denied.
- `browser_screenshot` cannot capture the native Electron view; the guest refuses
  `capturePage`. Use `browser_read` or the streamed carrier instead.
- The native carrier relies on the Desktop guest bridge (`window.dshDesktop.browser`).
  It is not part of the documented plugin API, so a future DSH release may change
  it; the plugin degrades to the streamed carrier when the bridge is absent.
- One panel per Session; the tools drive the panel that is currently connected.
- The streamed fallback keeps a headless Chromium in a temporary profile, so
  cookies do not survive a restart.

## Development

```bash
node --check index.js && node --check client.js
```

The host half is `index.js` (tools, bridge, CDP fallback) and the client half is
`client.js` (sidebar tab, native view, streamed view). Neither is compiled.

## License

MIT
