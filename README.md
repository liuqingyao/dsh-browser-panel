# dsh-browser-panel

English | [中文](README.zh.md)

**Let the AI browse for you from the chat box: open pages, click, search, read, and hand you the result.**

The right sidebar shows the page it is looking at in real time. You can take over at any moment.

## Typical use

> **You**: Search "AI Agent" on BOSS Zhipin and turn the tech requirements of the first five jobs into a list.
>
> **AI**: opens the site, searches, opens each posting, reads the JD, writes the list.

> **You**: Open this link, tell me what the article says, and summarize it in 200 words.
>
> **AI**: reads the body, summarizes.

You see every step: which page it opened, where it clicked, what it read.

## How to use

1. Open the right sidebar and pick **Controlled browser** from the guide.
2. Tell the chat box what you want done.
3. To drive it yourself, click around the panel — you and the AI share the same browser.

## What it can do

| Capability | Detail |
| --- | --- |
| Open a page | Give it a URL; it waits for the load. |
| Read the page | Visible text, links or HTML, ready to analyze. |
| Click | By visible text, CSS selector or coordinates. |
| Type | Into search boxes and forms, with optional submit. |
| Scroll and page | Scroll by offset, jump to top or bottom. |
| Run scripts | Execute JavaScript in the page for tricky sites. |
| Screenshot | Save the page as an image (streamed mode only). |

## Install

**Step 1** — copy this address:

```
https://github.com/liuqingyao/dsh-browser-panel.git
```

**Step 2** — open **Plugins → Add plugin** in DSH, paste the address, and confirm.

<img src="docs/images/install-1-add-plugin.png" width="720" alt="Pasting the GitHub address into the Add plugin dialog, then confirming">

**Step 3** — then open the right sidebar → guide → **Controlled browser**.

<img src="docs/images/install-2-guide.png" width="420" alt="The Controlled browser entry in the sidebar guide">

**Step 4** — say what you want to search in the chat box; the AI drives the browser on the right and hands you the result.

<img src="docs/images/install-4-search.png" width="720" alt="A search request in the chat, with the right-side browser showing the results">

If **Controlled browser** is not there, check these in order:

- **The sidebar is showing another page** — click `+` in the tab strip to open the guide, then pick Controlled browser.
- **The page has not picked up the plugin yet** — reload the page (`Cmd+R`); if the window ignores it, restart DSH.
- **The plugin is not enabled** — open **Plugins** and make sure `dsh-browser-panel` is switched on.

## Requirements

- **DSH Desktop**: the browser is embedded natively, so scrolling and text rendering match Chrome (recommended).
- **DSH Web**: without the Electron bridge it falls back to streamed frames and needs a Chrome-family browser on the machine.

## Limitations

- Popups and downloads are blocked by the DSH guest policy.
- Screenshots work only in the streamed (Web) mode.
- One panel per Session; the tools drive the panel that is currently open.

## License

MIT
