/**
 * Client half of the controlled-browser bundle: a right-Sidebar tab that shows
 * the live Chromium view streamed by the host half and forwards that view's
 * pointer and keyboard input back to it.
 */
window.__ModuleLoader__.load({
  id: 'dsh-browser-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const PANEL_ID = 'dsh-browser-panel'
    const PANEL_KIND = 'browser-panel'
    const NAMESPACE = 'browserPanel'
    const PORT_START = 47821
    const PORT_COUNT = 24
    const PORTS = Array.from({ length: PORT_COUNT }, (_, index) => PORT_START + index)

    let bridgePort = null
    const pendingBeacons = []

    function postBeacon(payload) {
      try {
        void fetch(`http://127.0.0.1:${bridgePort}/beacon`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        }).catch(() => {})
      } catch {}
    }

    // apply() runs before the async port probe settles, so early beacons wait here.
    function beacon(stage, detail) {
      const payload = {
        stage,
        detail: detail === undefined ? '' : String(detail).slice(0, 300),
        plugin: PANEL_ID,
      }
      if (bridgePort === null) { pendingBeacons.push(payload); return }
      postBeacon(payload)
    }

    async function findBridge() {
      for (const port of PORTS) {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/state`, { signal: AbortSignal.timeout(400) })
          if (response.ok) {
            const state = await response.json()
            if (state && typeof state.port === 'number') return port
          }
        } catch {}
      }
      return null
    }

    findBridge().then((port) => {
      bridgePort = port
      if (port === null) return
      for (const payload of pendingBeacons.splice(0)) postBeacon(payload)
      postBeacon({ stage: 'module-loaded', detail: '', plugin: PANEL_ID })
    }).catch(() => {})

    const COPY = {
      en: {
        'type.label': 'Controlled browser',
        'guide.title': 'Controlled browser',
        'guide.description': 'A live Chromium view you and the agent can both drive.',
        'status.probing': 'Locating browser',
        'status.starting': 'Starting browser',
        'status.live': 'Live',
        'status.offline': 'Unavailable',
        'action.back': 'Back',
        'action.forward': 'Forward',
        'action.reload': 'Reload',
        'action.retry': 'Retry',
        'action.go': 'Go',
        'hint.offlineHint': 'The browser engine is not running. Open a session and try again, or press Retry.',
      },
      zh: {
        'type.label': '受控浏览器',
        'guide.title': '受控浏览器',
        'guide.description': '你和 agent 都能操作的实时 Chromium 画面。',
        'status.probing': '正在定位浏览器',
        'status.starting': '正在启动浏览器',
        'status.live': '运行中',
        'status.offline': '不可用',
        'action.back': '后退',
        'action.forward': '前进',
        'action.reload': '刷新',
        'action.retry': '重试',
        'action.go': '打开',
        'hint.offlineHint': '浏览器引擎未运行。请先在会话中打开面板，或点击重试。',
      },
    }

    let translate = (key) => key


    function modifierFlags(event) {
      return (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0)
    }

    function keyText(event) {
      if (event.key === 'Enter') return '\r'
      if (event.key.length === 1) return event.key
      return undefined
    }

    async function probePort() {
      const attempts = PORTS.map(async (port) => {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/state`, { signal: AbortSignal.timeout(700) })
          if (!response.ok) return null
          const state = await response.json()
          if (!state || typeof state.port !== 'number') return null
          return { port, startedAt: Number(state.startedAt) || 0 }
        } catch {
          return null
        }
      })
      const found = (await Promise.all(attempts)).filter(Boolean)
      if (found.length === 0) return null
      // A stale bridge from an earlier plugin load can still be listening;
      // the newest instance is the live one.
      found.sort((left, right) => right.startedAt - left.startedAt || right.port - left.port)
      return found[0].port
    }

    const PANEL_CSS = `
          .bp-root { display: flex; flex: 1 1 auto; flex-direction: column; height: 100%; min-height: 0;
            color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); }
          .bp-toolbar { display: flex; flex: 0 0 auto; gap: 4px; align-items: center; box-sizing: border-box;
            height: 38px; padding: 5px 6px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }
          .bp-tool { display: inline-flex; flex: 0 0 auto; align-items: center; justify-content: center;
            width: 26px; height: 26px; padding: 0; color: var(--dsw-alias-label-secondary);
            background: transparent; border: 0; border-radius: var(--dsw-radius-sm); cursor: pointer;
            font-size: 15px; line-height: 1; }
          .bp-tool:hover:not(:disabled) { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
          .bp-tool:disabled { color: var(--dsw-alias-label-quaternary); cursor: default; }
          .bp-address { flex: 1 1 auto; min-width: 0; height: 26px; box-sizing: border-box;
            padding: 0 9px; color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxs-12);
            background: var(--dsw-alias-bg-layer-1); border: 0.5px solid var(--dsw-alias-border-l2);
            border-radius: var(--dsw-radius-sm); outline: none; }
          .bp-address:focus { border-color: var(--dsw-alias-border-l1); }
          .bp-status { flex: 0 0 auto; padding: 0 4px; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-quaternary);
            white-space: nowrap; }
          .bp-status[data-phase="live"] { color: var(--dsw-alias-state-success-primary, var(--dsw-alias-label-secondary)); }
          .bp-status[data-phase="offline"] { color: var(--dsw-alias-state-error-primary); }
          .bp-view { position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; }
          .bp-canvas { display: block; width: 100%; height: 100%; outline: none;
            cursor: default; background: var(--dsw-alias-bg-layer-1); }
          .bp-view:focus-within .bp-canvas { outline: none; }
          .bp-cover { position: absolute; inset: 0; display: flex; flex-direction: column; gap: 10px;
            align-items: center; justify-content: center; padding: 24px; text-align: center;
            font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-base); }
          .bp-cover p { margin: 0; max-width: 320px; line-height: 1.5; }
          .bp-retry { height: 26px; padding: 0 12px; color: var(--dsw-alias-label-primary);
            background: var(--dsw-alias-bg-layer-1); border: 0.5px solid var(--dsw-alias-border-l2);
            border-radius: var(--dsw-radius-sm); cursor: pointer; font: var(--dsw-font-xxs-12); }
        `

    function ToolButton({ label, glyph, onClick, disabled }) {
      return h('button', {
        type: 'button',
        className: 'bp-tool',
        title: label,
        'aria-label': label,
        disabled,
        onClick,
      }, glyph)
    }

    function StreamPanel() {
      const [port, setPort] = useState(null)
      const [phase, setPhase] = useState('probing')
      const [url, setUrl] = useState('')
      const [title, setTitle] = useState('')
      const [draft, setDraft] = useState('')
      const [focused, setFocused] = useState(false)

      const canvasRef = useRef(null)
      const surfaceRef = useRef(null)
      const frameSizeRef = useRef({ width: 0, height: 0 })
      const portRef = useRef(null)
      const resizeTimer = useRef(null)
      const lastViewport = useRef(null)
      const measureRef = useRef(null)
      const reportedFrame = useRef(0)

      const send = useCallback((path, body) => {
        const active = portRef.current
        if (active === null) return Promise.resolve()
        return fetch(`http://127.0.0.1:${active}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        }).catch(() => {})
      }, [])

      const scan = useCallback(async () => {
        setPhase('probing')
        const found = await probePort()
        portRef.current = found
        setPort(found)
        setPhase(found === null ? 'offline' : 'starting')
      }, [])

      useEffect(() => { void scan() }, [scan])

      useEffect(() => {
        if (port === null) return undefined
        let closed = false
        const source = new EventSource(`http://127.0.0.1:${port}/stream`)

        source.onmessage = (event) => {
          if (closed) return
          let message
          try { message = JSON.parse(event.data) } catch { return }
          if (message.type === 'state') {
            setPhase(message.ready ? 'live' : (message.message === 'crashed' || message.message === 'stopped' ? 'offline' : 'starting'))
            setUrl(String(message.url ?? ''))
            setTitle(String(message.title ?? ''))
            return
          }
          if (message.type === 'frame' && canvasRef.current) {
            const canvas = canvasRef.current
            const bitmap = new Image()
            bitmap.onload = () => {
              if (closed) return
              if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
                canvas.width = bitmap.width
                canvas.height = bitmap.height
                frameSizeRef.current = { width: bitmap.width, height: bitmap.height }
              }
              const context = canvas.getContext('2d')
              if (context) context.drawImage(bitmap, 0, 0)
              if (reportedFrame.current !== bitmap.width) {
                reportedFrame.current = bitmap.width
                beacon('frame', `bitmap ${bitmap.width}x${bitmap.height} → css ${Math.round(canvas.getBoundingClientRect().width)}x${Math.round(canvas.getBoundingClientRect().height)} @${window.devicePixelRatio}x`)
              }
            }
            bitmap.src = `data:${message.media || 'image/jpeg'};base64,${message.data}`
          }
        }
        source.onerror = () => { if (!closed) setPhase('offline') }
        // A reconnected bridge may be a fresh host with default geometry, so
        // re-announce the panel size on every (re)connection.
        source.onopen = () => { if (!closed) measureRef.current?.() }
        void send('/start', {})
        return () => { closed = true; source.close() }
      }, [port, send])

      // Keep the page viewport equal to the panel's CSS box. The canvas gets the
      // measured box size in CSS pixels so the bitmap maps 1:1 onto device
      // pixels; the first measurement usually lands before the port probe
      // settles, so the last value is replayed when the port arrives.
      const measure = useCallback(() => {
        const surface = surfaceRef.current
        const canvas = canvasRef.current
        if (!surface || !canvas) return null
        const rect = surface.getBoundingClientRect()
        const width = Math.max(320, Math.round(rect.width))
        const height = Math.max(240, Math.round(rect.height))
        canvas.style.width = `${width}px`
        canvas.style.height = `${height}px`
        const payload = { width, height, scale: window.devicePixelRatio || 1 }
        lastViewport.current = payload
        void send('/viewport', payload)
        beacon('viewport', `${width}x${height} @${payload.scale}x (canvas box ${canvas.clientWidth}x${canvas.clientHeight})`)
        return payload
      }, [send])

      useEffect(() => {
        const surface = surfaceRef.current
        if (surface === null) return undefined
        const observer = new ResizeObserver(() => {
          if (resizeTimer.current) clearTimeout(resizeTimer.current)
          resizeTimer.current = setTimeout(() => { measure() }, 200)
        })
        observer.observe(surface)
        measure()
        // Dock transitions and first paint settle late; re-measure a few times.
        const timers = [120, 400, 900].map(delay => setTimeout(() => { measure() }, delay))
        measureRef.current = measure
        // Cheap heartbeat: the host ignores unchanged geometry, and this heals
        // any state lost across a bridge restart.
        const heartbeat = setInterval(() => { measureRef.current?.() }, 3000)
        return () => {
          observer.disconnect()
          clearInterval(heartbeat)
          if (resizeTimer.current) clearTimeout(resizeTimer.current)
          for (const timer of timers) clearTimeout(timer)
        }
      }, [measure])

      // Moving the window between displays changes devicePixelRatio without resizing.
      useEffect(() => {
        if (typeof window.matchMedia !== 'function') return undefined
        const query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
        const onChange = () => { measure() }
        query.addEventListener('change', onChange)
        return () => query.removeEventListener('change', onChange)
      }, [measure])

      useEffect(() => {
        if (port === null) return
        const payload = lastViewport.current
        if (payload) void send('/viewport', payload)
      }, [port, send])

      const scale = useCallback(() => {
        const canvas = canvasRef.current
        if (!canvas) return 1
        const rect = canvas.getBoundingClientRect()
        const frame = frameSizeRef.current
        if (rect.width === 0 || frame.width === 0) return 1
        return frame.width / rect.width
      }, [])

      const pointOf = useCallback((event) => {
        const canvas = canvasRef.current
        if (!canvas) return { x: 0, y: 0 }
        const rect = canvas.getBoundingClientRect()
        const factor = scale()
        return { x: (event.clientX - rect.left) * factor, y: (event.clientY - rect.top) * factor }
      }, [scale])

      const onPointerDown = useCallback((event) => {
        event.preventDefault()
        surfaceRef.current?.focus?.()
        const { x, y } = pointOf(event)
        const button = event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left'
        void send('/input', { kind: 'mouse', action: 'press', x, y, button, clickCount: 1, modifiers: modifierFlags(event) })
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }, [pointOf, send])

      const onPointerMove = useCallback((event) => {
        if (event.buttons === 0) return
        const { x, y } = pointOf(event)
        void send('/input', { kind: 'mouse', action: 'move', x, y, buttons: event.buttons, button: 'left', clickCount: 0 })
      }, [pointOf, send])

      const onPointerUp = useCallback((event) => {
        const { x, y } = pointOf(event)
        const button = event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left'
        void send('/input', { kind: 'mouse', action: 'release', x, y, button, clickCount: 1, modifiers: modifierFlags(event) })
        event.currentTarget.releasePointerCapture?.(event.pointerId)
      }, [pointOf, send])

      const onWheel = useCallback((event) => {
        event.preventDefault()
        const { x, y } = pointOf(event)
        void send('/input', {
          kind: 'wheel',
          x,
          y,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          modifiers: modifierFlags(event),
        })
      }, [pointOf, send])

      useEffect(() => {
        const surface = surfaceRef.current
        if (surface === null) return undefined
        const handler = (event) => onWheel(event)
        surface.addEventListener('wheel', handler, { passive: false })
        return () => surface.removeEventListener('wheel', handler)
      }, [onWheel])

      const onKeyDown = useCallback((event) => {
        if (event.metaKey && event.key.toLowerCase() === 'r') return
        event.preventDefault()
        void send('/input', {
          kind: 'key',
          event: 'down',
          key: event.key,
          code: event.code,
          windowsVirtualKeyCode: event.keyCode,
          text: keyText(event),
          modifiers: modifierFlags(event),
        })
      }, [send])

      const onKeyUp = useCallback((event) => {
        event.preventDefault()
        void send('/input', {
          kind: 'key',
          event: 'up',
          key: event.key,
          code: event.code,
          windowsVirtualKeyCode: event.keyCode,
          modifiers: modifierFlags(event),
        })
      }, [send])

      const go = useCallback(() => {
        const target = draft.trim()
        if (target === '') return
        void send('/control', { action: 'goto', url: target })
      }, [draft, send])

      const text = translate
      const status = text(`status.${phase}`)

      return h('div', { className: 'bp-root' },
        h('style', null, PANEL_CSS),
        h('div', { className: 'bp-toolbar' },
          h(ToolButton, { label: text('action.back'), glyph: '‹', onClick: () => void send('/control', { action: 'back' }), disabled: phase !== 'live' }),
          h(ToolButton, { label: text('action.forward'), glyph: '›', onClick: () => void send('/control', { action: 'forward' }), disabled: phase !== 'live' }),
          h(ToolButton, { label: text('action.reload'), glyph: '⟳', onClick: () => void send('/control', { action: 'reload' }), disabled: phase !== 'live' }),
          h('input', {
            className: 'bp-address',
            value: focused ? draft : (url || ''),
            placeholder: 'https://',
            spellCheck: false,
            onFocus: () => { setFocused(true); setDraft(url) },
            onBlur: () => setFocused(false),
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); go() } },
          }),
          h('span', { className: 'bp-status', 'data-phase': phase }, status),
        ),
        h('div', {
          className: 'bp-view',
          ref: surfaceRef,
          tabIndex: 0,
          onPointerDown,
          onPointerMove,
          onPointerUp,
          onKeyDown,
          onKeyUp,
          onContextMenu: (event) => event.preventDefault(),
        },
          h('canvas', { className: 'bp-canvas', ref: canvasRef }),
          phase === 'offline'
            ? h('div', { className: 'bp-cover' },
              h('p', null, text('hint.offlineHint')),
              h('button', { className: 'bp-retry', onClick: () => void scan() }, text('action.retry')),
            )
            : null,
        ),
      )
    }


    /* ── native panel: a leased Electron <webview>, driven over the bridge ── */

    const clickScript = (args) => `(() => {
      let element;
      ${args.selector
        ? `element = document.querySelector(${JSON.stringify(String(args.selector))});
           if (!element) return { error: 'no element matches that selector' };`
        : `const needle = ${JSON.stringify(String(args.text ?? ''))}.trim().toLowerCase();
           if (!needle) return { error: 'text is required' };
           const candidates = [...document.querySelectorAll('a,button,[role="button"],input,textarea,select,summary,label,li,span,div,p,h1,h2,h3,h4,h5,h6')];
           let best;
           for (const candidate of candidates) {
             const label = (candidate.innerText || candidate.textContent || '').replace(/\\s+/g, ' ').trim();
             if (!label) continue;
             const lowered = label.toLowerCase();
             if (!lowered.includes(needle)) continue;
             const rect = candidate.getBoundingClientRect();
             if (rect.width < 2 || rect.height < 2) continue;
             const clickable = candidate.tagName === 'A' || candidate.tagName === 'BUTTON'
               || candidate.getAttribute('role') === 'button';
             const score = (lowered === needle ? 0 : 1000) + label.length - (clickable ? 400 : 0);
             if (!best || score < best.score) best = { element: candidate, score, label };
           }
           if (!best) return { error: 'no visible element contains that text' };
           element = best.element;`}
      element.scrollIntoView({ block: 'center', inline: 'center' });
      if (typeof element.focus === 'function') element.focus();
      if (typeof element.click === 'function') element.click();
      else element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      return { ok: true, label: (element.innerText || element.getAttribute('aria-label') || element.tagName || '').replace(/\\s+/g, ' ').trim().slice(0, 100) };
    })()`

    const typeScript = (args) => `(() => {
      const selector = ${JSON.stringify(args.selector ?? null)};
      const text = ${JSON.stringify(String(args.text ?? ''))};
      const clear = ${args.clear === true ? 'true' : 'false'};
      const element = selector ? document.querySelector(selector) : document.activeElement;
      if (!element) return { error: selector ? 'no element matches that selector' : 'no focused element to type into' };
      if (typeof element.focus === 'function') element.focus();
      const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
      const previous = typeof element.value === 'string' ? element.value : '';
      const next = clear ? text : previous + text;
      if (descriptor && descriptor.set) descriptor.set.call(element, next);
      else element.value = next;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, value: String(element.value ?? '').slice(0, 200), tag: element.tagName };
    })()`

    const submitScript = `(() => {
      const element = document.activeElement;
      if (!element) return { error: 'nothing focused' };
      if (element.form && typeof element.form.requestSubmit === 'function') {
        element.form.requestSubmit();
        return { ok: true, via: 'form' };
      }
      const options = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      element.dispatchEvent(new KeyboardEvent('keydown', options));
      element.dispatchEvent(new KeyboardEvent('keyup', options));
      return { ok: true, via: 'key' };
    })()`

    async function runNativeCommand(element, op, args) {
      const state = () => ({ url: element.getURL(), title: element.getTitle() })
      const settle = async (ms = 900) => { await new Promise((resolve) => setTimeout(resolve, ms)); return state() }
      switch (op) {
        case 'open': {
          await element.loadURL(String(args.url))
          const deadline = Date.now() + 20000
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 150))
            if (!element.isLoading()) break
          }
          await new Promise((resolve) => setTimeout(resolve, 250))
          return state()
        }
        case 'state': return state()
        case 'read': {
          const mode = args.mode || 'text'
          if (mode === 'links') {
            const links = await element.executeJavaScript(`[...document.querySelectorAll('a[href]')].map(a => ({ text: (a.innerText || a.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 120), href: a.href })).filter(link => link.text).slice(0, 120)`)
            return { url: element.getURL(), title: element.getTitle(), links }
          }
          if (mode === 'html') {
            return { url: element.getURL(), title: element.getTitle(), html: await element.executeJavaScript('document.documentElement ? document.documentElement.outerHTML : ""') }
          }
          const text = await element.executeJavaScript('document.body ? document.body.innerText : ""')
          return { url: element.getURL(), title: element.getTitle(), text }
        }
        case 'click': {
          const beforeClick = element.getURL()
          if (!args.selector && !args.text && Number.isFinite(Number(args.x)) && Number.isFinite(Number(args.y))) {
            const x = Math.round(Number(args.x))
            const y = Math.round(Number(args.y))
            element.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
            element.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
            return { ...(await settle(700)), label: `point ${x},${y}` }
          }
          const result = await element.executeJavaScript(clickScript(args), true)
          if (!result || result.error) throw new Error(result?.error ?? 'click failed')
          // A same-tab navigation may land after the click returns; follow it briefly.
          const deadline = Date.now() + 2500
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 100))
            if (element.getURL() !== beforeClick || !element.isLoading()) break
          }
          return { ...(await settle(200)), label: result.label }
        }
        case 'type': {
          const result = await element.executeJavaScript(typeScript(args), true)
          if (!result || result.error) throw new Error(result?.error ?? 'type failed')
          let submitted = false
          if (args.submit) {
            const outcome = await element.executeJavaScript(submitScript, true)
            submitted = !outcome?.error
            await settle(1200)
          }
          return { ...(await settle(200)), submitted, value: result.value }
        }
        case 'key': {
          const table = {
            Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40,
            ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34, ' ': 32,
          }
          const key = String(args.key ?? '')
          const code = table[key]
          if (code === undefined && key.length !== 1) throw new Error(`unsupported key: ${key}`)
          const modifiers = (args.modifiers ?? []).map((name) => ({ Alt: 'alt', Control: 'control', Meta: 'meta', Shift: 'shift' }[name])).filter(Boolean)
          element.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers })
          element.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers })
          return settle(400)
        }
        case 'scroll': {
          const instruction = args.to === 'top' ? 'window.scrollTo(0, 0);'
            : args.to === 'bottom' ? 'window.scrollTo(0, (document.scrollingElement || document.documentElement).scrollHeight);'
              : `window.scrollBy(0, ${Number(args.deltaY) || 600});`
          const value = await element.executeJavaScript(`(() => { ${instruction} const root = document.scrollingElement || document.documentElement; return { y: Math.round(window.scrollY), height: Math.round(root.scrollHeight), viewport: Math.round(window.innerHeight) }; })()`)
          return value
        }
        case 'history': {
          if (args.action === 'back') element.goBack()
          else if (args.action === 'forward') element.goForward()
          else element.reload()
          return settle(1200)
        }
        case 'eval': {
          const value = await element.executeJavaScript(String(args.expression), true)
          return { value: value === undefined ? null : value }
        }
        case 'screenshot': {
          const image = await element.capturePage()
          return { png: image.toPNG().toString('base64') }
        }
        default:
          throw new Error(`unknown command: ${op}`)
      }
    }


    /** A plain Chrome identity: the Electron token is what tripwires anti-bot checks. */
    function cleanUserAgent() {
      const raw = navigator.userAgent || ''
      const match = raw.match(/Chrome\/([\d.]+)/)
      const base = match ? match[1].split('.').slice(0, 3).join('.') : '152.0.0'
      const platform = /Windows/i.test(raw) ? 'Windows NT 10.0; Win64; x64'
        : /Mac OS X/i.test(raw) ? 'Macintosh; Intel Mac OS X 10_15_7'
          : 'X11; Linux x86_64'
      return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${base}.0 Safari/537.36`
    }

    function NativePanel() {
      const hostRef = useRef(null)
      const viewRef = useRef(null)
      const leaseRef = useRef(null)
      const [port, setPort] = useState(null)
      const [state, setState] = useState({ url: '', title: '', ready: false })
      const [fatal, setFatal] = useState(null)
      const [draft, setDraft] = useState('')
      const [focused, setFocused] = useState(false)

      const text = translate

      useEffect(() => {
        let cancelled = false
        findBridge().then((found) => { if (!cancelled) setPort(found) })
        return () => { cancelled = true }
      }, [])

      useEffect(() => {
        const bridge = window.dshDesktop && window.dshDesktop.browser
        if (!bridge) { setFatal('this panel needs the Desktop app'); return undefined }
        let cancelled = false
        void (async () => {
          try {
            const reservation = await bridge.acquire('dsh-browser-panel')
            if (cancelled) { try { await bridge.release(reservation.lease) } catch {} ; return }
            leaseRef.current = reservation.lease
            const element = document.createElement('webview')
            element.className = 'bp-native'
            element.setAttribute('name', reservation.lease)
            element.setAttribute('partition', reservation.partition)
            element.setAttribute('allowpopups', '')
            element.setAttribute('src', 'about:blank#' + reservation.lease)
            element.style.cssText = 'display:flex;width:100%;height:100%;border:0;background:var(--dsw-alias-bg-base);'
            viewRef.current = element
            const sync = () => {
              try { setState({ url: element.getURL() || '', title: element.getTitle() || '', ready: true }) } catch {}
            }
            for (const name of ['did-navigate', 'did-navigate-in-page', 'did-stop-loading', 'page-title-updated', 'did-start-loading']) {
              element.addEventListener(name, sync)
            }
            element.addEventListener('dom-ready', () => {
              // The guest is allowed to take a user agent only after dom-ready.
              try { element.setUserAgent(cleanUserAgent()) } catch {}
              sync()
            })
            element.addEventListener('did-fail-load', (event) => {
              if (event && event.errorCode !== -3) setFatal(`page load failed (${event.errorCode})`)
            })
            if (hostRef.current) hostRef.current.appendChild(element)
            sync()
          } catch (error) {
            setFatal(String(error && error.message ? error.message : error))
          }
        })()
        return () => {
          cancelled = true
          try { viewRef.current?.remove() } catch {}
          viewRef.current = null
          if (leaseRef.current) { try { bridge.release(leaseRef.current) } catch {} ; leaseRef.current = null }
        }
      }, [])

      useEffect(() => {
        if (port === null) return undefined
        const report = () => {
          const element = viewRef.current
          if (!element) return
          let url = ''
          let title = ''
          try { url = element.getURL() || ''; title = element.getTitle() || '' } catch {}
          void fetch(`http://127.0.0.1:${port}/native/state`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url, title, ready: true }),
          }).catch(() => {})
        }
        report()
        const timer = setInterval(report, 1000)
        return () => clearInterval(timer)
      }, [port])

      useEffect(() => {
        if (port === null) return undefined
        const source = new EventSource(`http://127.0.0.1:${port}/stream`)
        source.onmessage = (event) => {
          let message
          try { message = JSON.parse(event.data) } catch { return }
          if (!message || message.type !== 'cmd') return
          const finish = (payload) => {
            void fetch(`http://127.0.0.1:${port}/native/result`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: message.id, ...payload }),
            }).catch(() => {})
          }
          const element = viewRef.current
          if (!element) { finish({ ok: false, error: 'browser view is not ready' }); return }
          runNativeCommand(element, message.op, message.args || {})
            .then((value) => finish({ ok: true, value }))
            .catch((error) => finish({ ok: false, error: String(error && error.message ? error.message : error) }))
        }
        return () => source.close()
      }, [port])

      const go = () => {
        const target = draft.trim()
        const element = viewRef.current
        if (!element || target === '') return
        const url = /^[a-z][a-z0-9+.-]*:/i.test(target) ? target : `https://${target}`
        element.loadURL(url).catch((error) => setFatal(String(error.message || error)))
      }

      return h('div', { className: 'bp-root' },
        h('style', null, PANEL_CSS),
        h('div', { className: 'bp-toolbar' },
          h(ToolButton, { label: text('action.back'), glyph: '‹', onClick: () => viewRef.current?.goBack(), disabled: !state.ready }),
          h(ToolButton, { label: text('action.forward'), glyph: '›', onClick: () => viewRef.current?.goForward(), disabled: !state.ready }),
          h(ToolButton, { label: text('action.reload'), glyph: '⟳', onClick: () => viewRef.current?.reload(), disabled: !state.ready }),
          h('input', {
            className: 'bp-address',
            value: focused ? draft : state.url,
            placeholder: 'https://',
            spellCheck: false,
            onFocus: () => { setFocused(true); setDraft(state.url) },
            onBlur: () => setFocused(false),
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); go() } },
          }),
          h('span', { className: 'bp-status', 'data-phase': fatal ? 'offline' : 'live' }, fatal ? text('status.offline') : text('status.live')),
        ),
        h('div', { className: 'bp-view', ref: hostRef },
          fatal ? h('div', { className: 'bp-cover' }, h('p', null, fatal)) : null,
        ),
      )
    }

    function PanelHost() {
      const bridge = window.dshDesktop && window.dshDesktop.browser
      return bridge ? h(NativePanel) : h(StreamPanel)
    }

    return {
      inject: ['slots', 'locale', 'sidebarRightTabs'],
      apply(ctx) {
        try {
        const t = ctx.locale.bind(NAMESPACE)
        beacon('apply-start')
        translate = (key) => {
          try {
            const value = t(key)
            return typeof value === 'string' ? value : key
          } catch {
            return key
          }
        }
        ctx.effect(() => ctx.locale.register(NAMESPACE, COPY), 'browser-panel.copy')
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: PANEL_ID,
          kind: PANEL_KIND,
          priority: 'extension',
          title: () => t('type.label'),
          guide: [{
            id: 'open',
            order: 34,
            title: () => t('guide.title'),
            description: () => t('guide.description'),
          }],
        }), 'browser-panel.type')
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: PANEL_ID,
          locale: NAMESPACE,
        }, PanelHost)), 'browser-panel.body')
        beacon('apply-done')
        } catch (error) {
          beacon('apply-error', error && error.stack ? error.stack : error)
          throw error
        }
      },
    }
  },
})
