/**
 * Host half of the controlled-browser bundle.
 *
 * Owns a headless Chrome driven over the DevTools Protocol, a loopback bridge
 * that streams JPEG frames to the right-sidebar panel and forwards that panel's
 * pointer/keyboard input, and the `browser_*` tools the model calls.
 */
import { spawn } from 'node:child_process'
import { createServer as createNetServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const name = 'browser-panel'

/** A regular Chrome identity: headless Chrome is flagged by common gateways. */
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

/** Services this plugin uses. */
export const inject = ['tools', 'clientModules']

const BASE_PORT = 47821
const PORT_COUNT = 24
const NAV_TIMEOUT_MS = 25_000
const FRAME_FLUSH_MS = 50

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function chromeCandidates() {
  if (process.platform === 'darwin') {
    return [
      process.env.DSH_BROWSER_CHROME,
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ].filter(Boolean)
  }
  if (process.platform === 'win32') {
    return [
      process.env.DSH_BROWSER_CHROME,
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    ].filter(Boolean)
  }
  return [
    process.env.DSH_BROWSER_CHROME,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean)
}

function resolveChrome() {
  for (const candidate of chromeCandidates()) {
    try { if (existsSync(candidate)) return candidate } catch {}
  }
  return undefined
}

function normalizeUrl(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') throw new Error('url is required')
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`
  let url
  try { url = new URL(withScheme) } catch { throw new Error(`invalid url: ${text}`) }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`only http and https pages are supported, got ${url.protocol}`)
  }
  return url.href
}

function jsonSafe(value, limit = 20_000) {
  let text
  try { text = JSON.stringify(value) } catch { text = String(value) }
  if (typeof text !== 'string') text = String(text)
  return text.length > limit ? `${text.slice(0, limit)}… (truncated)` : text
}

/** Minimal flattened-session DevTools Protocol client over the global WebSocket. */
class CdpConnection {
  #socket
  #nextId = 1
  #pending = new Map()
  #listeners = new Map()
  closed = false

  constructor(url) {
    this.#socket = new WebSocket(url)
    this.ready = new Promise((resolve, reject) => {
      this.#socket.addEventListener('open', () => resolve(), { once: true })
      this.#socket.addEventListener('error', () => reject(new Error('DevTools socket failed')), { once: true })
    })
    this.#socket.addEventListener('message', event => {
      let message
      try { message = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString()) } catch { return }
      if (message.id !== undefined) {
        const entry = this.#pending.get(message.id)
        if (entry) {
          this.#pending.delete(message.id)
          clearTimeout(entry.timer)
          if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message ?? JSON.stringify(message.error)}`))
          else entry.resolve(message.result)
        }
        return
      }
      const handlers = this.#listeners.get(message.method)
      if (handlers) for (const handler of handlers) { try { handler(message.params, message.sessionId) } catch {} }
    })
    this.#socket.addEventListener('close', () => {
      this.closed = true
      for (const entry of this.#pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('DevTools socket closed')) }
      this.#pending.clear()
    })
  }

  on(method, handler) {
    if (!this.#listeners.has(method)) this.#listeners.set(method, [])
    this.#listeners.get(method).push(handler)
  }

  send(method, params = {}, sessionId, timeoutMs = 20_000) {
    if (this.closed) return Promise.reject(new Error('DevTools socket closed'))
    const id = this.#nextId++
    const payload = { id, method, params }
    if (sessionId) payload.sessionId = sessionId
    this.#socket.send(JSON.stringify(payload))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`${method} timed out`))
      }, timeoutMs)
      this.#pending.set(id, { resolve, reject, timer, method })
    })
  }

  close() {
    try { this.#socket.close() } catch {}
  }
}

/** One headless Chrome, one page target, one frame stream, shared by every session. */
class BrowserRuntime {
  #ctx
  #http
  #clients = new Set()
  #chrome
  #chromePort
  #profileDir
  #cdp
  #sessionId
  #captureTimer
  #captureEpoch = 0
  #captureQueue = Promise.resolve()
  #lastShot
  #captureStats = { ms: 0, frames: 0 }
  #idleTicks = 0
  #starting
  #beacons = []
  #native = { url: '', title: '', at: 0 }
  #pending = new Map()
  #commandId = 0
  #keepAlive
  #disposed = false
  // Default to the usual Retina ratio so text stays sharp before the panel reports its own.
  #viewport = { width: 1100, height: 760, scale: process.platform === 'darwin' ? 2 : 1 }
  #state = { ready: false, url: '', title: '', message: '' }

  constructor(ctx) { this.#ctx = ctx }

  port = 0
  startedAt = Date.now()

  get cdp() { return this.#cdp }
  get sessionId() { return this.#sessionId }

  async start() {
    try {
      this.port = await this.#listen()
      this.#log(`bridge listening on 127.0.0.1:${this.port}`)
    } catch (error) {
      this.#log(`bridge failed: ${error?.message ?? error}`)
    }
  }

  #log(message) {
    try { console.log(`[browser-panel] ${message}`) } catch {}
  }

  #listen() {
    return new Promise((resolve, reject) => {
      const attempt = (offset) => {
        if (offset >= PORT_COUNT) { reject(new Error('no free bridge port')); return }
        const port = BASE_PORT + offset
        const server = createHttpServer((req, res) => { void this.#handle(req, res) })
        server.once('error', () => { try { server.close() } catch {}; attempt(offset + 1) })
        server.listen(port, '127.0.0.1', () => {
          this.#http = server
          resolve(port)
        })
      }
      attempt(0)
    })
  }

  #allowedOrigin(req) {
    const origin = req.headers.origin
    if (typeof origin !== 'string' || origin === '') return '*'
    if (origin === 'null') return 'null'
    if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin)) return origin
    if (/^(dsh-app|file):\/\/\S*$/.test(origin)) return origin
    return undefined
  }

  #cors(req, res) {
    const origin = this.#allowedOrigin(req)
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
    }
    res.setHeader('Access-Control-Allow-Headers', 'content-type')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Cache-Control', 'no-store')
  }

  #readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      req.on('data', chunk => {
        size += chunk.length
        if (size > 1_000_000) { reject(new Error('body too large')); req.destroy(); return }
        chunks.push(chunk)
      })
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString()
        if (text === '') { resolve({}); return }
        try { resolve(JSON.parse(text)) } catch { reject(new Error('invalid JSON body')) }
      })
      req.on('error', reject)
    })
  }

  async #handle(req, res) {
    this.#cors(req, res)
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    try {
      if (req.method === 'GET' && url.pathname === '/state') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ...this.#state, port: this.port, startedAt: this.startedAt }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/stream') { await this.#stream(req, res); return }
      if (req.method === 'GET' && url.pathname === '/debug/graph') {
        const registry = this.#ctx?.clientModules
        const tableIds = registry?.table instanceof Map ? [...registry.table.keys()] : []
        let composeError = null
        let graphIds = []
        try {
          const graph = typeof registry?.compose === 'function' ? registry.compose() : registry?.composed
          graphIds = (graph?.entries ?? []).map(entry => entry.id)
        } catch (error) {
          composeError = String(error?.message ?? error)
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          hasPanel: tableIds.includes('@local/dsh-browser-panel'),
          servedRev: registry?.composed?.rev,
          graphRev: (() => { try { return registry.compose().rev } catch { return null } })(),
          composeError,
          graphHasPanel: graphIds.includes('@local/dsh-browser-panel'),
          graphHasSidebarRight: graphIds.includes('@deepseek-ai/dsh-client-ui-sidebar-right'),
          graphCount: graphIds.length,
          beacons: this.#beacons,
          capture: this.#captureStats,
        }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/debug/electron') {
        let info
        try {
          const electron = await import('electron')
          const contents = electron.webContents?.getAllWebContents?.() ?? []
          info = {
            ok: true,
            processType: process.type ?? 'node',
            count: contents.length,
            list: contents.map(c => ({
              id: c.id,
              type: typeof c.getType === 'function' ? c.getType() : '',
              url: String(c.getURL?.() ?? '').slice(0, 100),
            })),
          }
        } catch (error) {
          info = { ok: false, processType: process.type ?? 'node', error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(info))
        return
      }
      if (req.method === 'POST' && url.pathname === '/native/state') {
        const body = await this.#readBody(req)
        this.#native = { url: String(body?.url ?? ''), title: String(body?.title ?? ''), at: Date.now() }
        // A native panel renders itself; the capture loop would be pure waste.
        this.#stopCapture()
        this.#state = {
          ...this.#state,
          ready: true,
          url: this.#native.url,
          title: this.#native.title,
          message: '',
        }
        res.writeHead(204)
        res.end()
        return
      }
      if (req.method === 'POST' && url.pathname === '/native/result') {
        const body = await this.#readBody(req)
        const entry = this.#pending.get(body?.id)
        if (entry) {
          this.#pending.delete(body.id)
          clearTimeout(entry.timer)
          if (body.ok) entry.resolve(body.value)
          else entry.reject(new Error(String(body.error ?? 'command failed')))
        }
        res.writeHead(204)
        res.end()
        return
      }
      if (req.method === 'POST' && url.pathname === '/beacon') {
        const body = await this.#readBody(req)
        this.#beacons.push({ at: new Date().toISOString(), ...body })
        if (this.#beacons.length > 20) this.#beacons.shift()
        res.writeHead(204)
        res.end()
        return
      }
      if (req.method === 'POST' && url.pathname === '/start') {
        await this.ensurePage()
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, ...this.#state }))
        return
      }
      if (req.method === 'POST' && url.pathname === '/input') {
        const body = await this.#readBody(req)
        await this.#input(body)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      if (req.method === 'POST' && url.pathname === '/viewport') {
        const body = await this.#readBody(req)
        await this.#resize(body)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      if (req.method === 'POST' && url.pathname === '/control') {
        const body = await this.#readBody(req)
        const result = await this.#control(body)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(result))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'not found' }))
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: error?.message ?? String(error) }))
    }
  }

  async #stream(req, res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    })
    res.write('retry: 1000\n\n')
    this.#clients.add(res)
    const drop = () => { this.#clients.delete(res); if (this.#clients.size === 0) this.#stopCapture() }
    req.on('close', drop)
    res.on('close', drop)
    this.#send(res, { type: 'state', ...this.#state })
    // Every new viewer gets a fresh stream: a previous viewer's teardown or a
    // navigation may have left Chrome's own screencast state stale.
    // The streamed fallback starts only when no native panel answered shortly.
    setTimeout(() => {
      if (this.#disposed || this.#clients.size === 0) return
      if (this.nativeAvailable()) return
      void this.#startCapture()
    }, 1500)
    if (!this.#keepAlive) {
      this.#keepAlive = setInterval(() => {
        for (const client of this.#clients) { try { client.write(': keep-alive\n\n') } catch {} }
      }, 20_000)
      this.#keepAlive.unref?.()
    }
  }

  #send(res, payload) {
    try { res.write(`data: ${JSON.stringify(payload)}\n\n`) } catch {}
  }

  #broadcast(payload) {
    for (const client of this.#clients) this.#send(client, payload)
  }

  #publishState(patch) {
    this.#state = { ...this.#state, ...patch }
    this.#broadcast({ type: 'state', ...this.#state })
  }

  async ensureChrome() {
    if (this.#disposed) throw new Error('browser panel is disposed')
    if (this.#cdp && !this.#cdp.closed) return
    if (this.#starting) { await this.#starting; return }

    this.#starting = (async () => {
      const executable = resolveChrome()
      if (!executable) throw new Error('no Chrome-family browser found on this machine')
      this.#chromePort = await freePort()
      this.#profileDir = mkdtempSync(join(tmpdir(), 'dsh-browser-panel-'))
      this.#publishState({ ready: false, message: 'starting' })
      this.#chrome = spawn(executable, [
        '--headless=new',
        `--remote-debugging-port=${this.#chromePort}`,
        `--user-data-dir=${this.#profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--mute-audio',
        `--user-agent=${UA}`,
        '--window-size=1280,900',
        'about:blank',
      ], { stdio: 'ignore' })
      this.#chrome.once('exit', () => {
        this.#cdp = undefined
        this.#chrome = undefined
        this.#sessionId = undefined
        this.#stopCapture()
        if (!this.#disposed) this.#publishState({ ready: false, message: 'stopped' })
      })

      let version
      for (let attempt = 0; attempt < 120; attempt++) {
        if (this.#disposed) throw new Error('browser panel is disposed')
        try {
          const response = await fetch(`http://127.0.0.1:${this.#chromePort}/json/version`, { signal: AbortSignal.timeout(800) })
          if (response.ok) { version = await response.json(); break }
        } catch {}
        await sleep(100)
      }
      if (!version) throw new Error('Chrome did not expose a DevTools endpoint')

      const cdp = new CdpConnection(version.webSocketDebuggerUrl)
      await cdp.ready
      this.#cdp = cdp
      cdp.on('Page.frameNavigated', () => { void this.#syncState() })
      cdp.on('Page.loadEventFired', () => { void this.#syncState() })
      cdp.on('Inspector.targetCrashed', () => {
        this.#sessionId = undefined
        this.#publishState({ ready: false, message: 'crashed' })
      })
      this.#log('chrome ready')
    })()

    try { await this.#starting } finally { this.#starting = undefined }
  }

  async ensurePage() {
    await this.ensureChrome()
    if (this.#sessionId) return this.#sessionId
    const { targetId } = await this.#cdp.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await this.#cdp.send('Target.attachToTarget', { targetId, flatten: true })
    this.#sessionId = sessionId
    await this.#cdp.send('Page.enable', {}, sessionId)
    await this.#cdp.send('Runtime.enable', {}, sessionId)
    await this.#cdp.send('Emulation.setUserAgentOverride', {
      userAgent: UA,
      acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8',
      platform: 'MacIntel',
      userAgentMetadata: {
        brands: [
          { brand: 'Chromium', version: '158' },
          { brand: 'Google Chrome', version: '158' },
          { brand: 'Not?A_Brand', version: '24' },
        ],
        fullVersion: '158.0.0.0',
        platform: 'macOS',
        platformVersion: '15.0.0',
        architecture: 'arm',
        model: '',
        mobile: false,
        bitness: '64',
        wow64: false,
      },
    }, sessionId).catch(() => {})
    await this.#applyViewport()
    await this.#syncState()
    return sessionId
  }

  async #applyViewport() {
    if (!this.#cdp || !this.#sessionId) return
    const { width, height, scale } = this.#viewport
    await this.#cdp.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: scale, mobile: false,
    }, this.#sessionId).catch(() => {})
  }

  /**
   * One capture at a time. Chrome composites the same surface for concurrent
   * `Page.captureScreenshot` calls and can return a tiled, torn image, so the
   * frame loop and one-off screenshots share this queue.
   */
  async screenshot(params, timeoutMs = 8000) {
    const previous = this.#captureQueue
    let release
    this.#captureQueue = new Promise((resolve) => { release = resolve })
    await previous.catch(() => {})
    try {
      return await this.#cdp.send('Page.captureScreenshot', params, this.#sessionId, timeoutMs)
    } finally {
      release()
    }
  }

  /**
   * Capture frames with `Page.captureScreenshot`, not `Page.startScreencast`:
   * the screencast captures CSS pixels and ignores `deviceScaleFactor`, which
   * upscales every frame on a HiDPI display. The screenshot honors the scale,
   * so each frame is a native 1:1 device-pixel image.
   */
  async #startCapture() {
    if (this.#captureTimer) return
    const epoch = ++this.#captureEpoch
    await this.ensurePage().catch(() => {})
    const tick = async () => {
      this.#captureTimer = undefined
      if (epoch !== this.#captureEpoch) return
      if (this.#disposed || this.#clients.size === 0 || !this.#cdp || !this.#sessionId) return
      let delay = 70
      try {
        const startedAt = Date.now()
        const shot = await this.screenshot({
          format: 'png',
          fromSurface: true,
          captureBeyondViewport: false,
          optimizeForSpeed: true,
        }, 5000)
        this.#captureStats = { ms: Date.now() - startedAt, frames: this.#captureStats.frames + 1 }
        if (shot.data !== this.#lastShot) {
          this.#lastShot = shot.data
          this.#idleTicks = 0
          this.#broadcast({
            type: 'frame',
            media: 'image/png',
            data: shot.data,
            width: Math.round(this.#viewport.width * this.#viewport.scale),
            height: Math.round(this.#viewport.height * this.#viewport.scale),
          })
        } else {
          this.#idleTicks += 1
        }
      } catch {
        this.#idleTicks += 1
      }
      // Back off on a still page so an idle panel costs almost nothing.
      if (this.#idleTicks > 24) delay = 400
      if (epoch !== this.#captureEpoch || this.#disposed || this.#clients.size === 0) return
      this.#captureTimer = setTimeout(() => { void tick() }, delay)
      this.#captureTimer.unref?.()
    }
    this.#captureTimer = setTimeout(() => { void tick() }, 0)
    this.#captureTimer.unref?.()
  }

  #stopCapture() {
    this.#captureEpoch += 1
    this.#captureTimer = undefined
    this.#lastShot = undefined
  }

  async evaluate(expression, { awaitPromise = false, timeoutMs = 15_000 } = {}) {
    const sessionId = await this.ensurePage()
    const result = await this.#cdp.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise, userGesture: true,
    }, sessionId, timeoutMs)
    if (result.exceptionDetails) {
      const text = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'evaluation failed'
      throw new Error(String(text).split('\n')[0])
    }
    return result.result?.value
  }

  async waitForIdle(timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const ready = await this.evaluate('document.readyState', { timeoutMs: 3000 })
        if (ready === 'complete') return
      } catch {}
      await sleep(120)
    }
  }

  async #syncState() {
    if (!this.#cdp || !this.#sessionId) return
    try {
      const info = await this.evaluate(`({ url: location.href, title: document.title })`, { timeoutMs: 5000 })
      this.#publishState({ ready: true, message: '', url: String(info?.url ?? ''), title: String(info?.title ?? '') })
    } catch {}
  }

  async #resize(body) {
    const width = Math.max(320, Math.min(2400, Math.round(Number(body?.width) || 0)))
    const height = Math.max(240, Math.min(1600, Math.round(Number(body?.height) || 0)))
    const scale = body?.scale === undefined
      ? this.#viewport.scale
      : Math.max(1, Math.min(3, Number(body.scale) || 1))
    if (!Number.isFinite(width) || !Number.isFinite(height)) return
    if (width === this.#viewport.width && height === this.#viewport.height && scale === this.#viewport.scale) return
    this.#viewport = { width, height, scale }
    if (!this.#cdp || !this.#sessionId) return
    await this.#applyViewport()
    this.#lastShot = undefined
  }

  async #input(body) {
    await this.ensurePage()
    const sessionId = this.#sessionId
    const kind = body?.kind
    if (kind === 'mouse') {
      const map = { press: 'mousePressed', release: 'mouseReleased', move: 'mouseMoved' }
      const type = map[body.action]
      if (!type) return
      await this.#cdp.send('Input.dispatchMouseEvent', {
        type,
        x: Number(body.x) || 0,
        y: Number(body.y) || 0,
        button: body.button ?? (type === 'mouseMoved' ? 'none' : 'left'),
        buttons: body.buttons ?? (type === 'mousePressed' ? 1 : 0),
        clickCount: body.clickCount ?? (type === 'mouseMoved' ? 0 : 1),
        modifiers: body.modifiers ?? 0,
      }, sessionId)
      return
    }
    if (kind === 'wheel') {
      await this.#cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: Number(body.x) || 0,
        y: Number(body.y) || 0,
        deltaX: Number(body.deltaX) || 0,
        deltaY: Number(body.deltaY) || 0,
        modifiers: body.modifiers ?? 0,
      }, sessionId)
      return
    }
    if (kind === 'key') {
      const type = body.event === 'up' ? 'keyUp' : 'keyDown'
      await this.#cdp.send('Input.dispatchKeyEvent', {
        type,
        key: String(body.key ?? ''),
        code: String(body.code ?? ''),
        windowsVirtualKeyCode: Number(body.windowsVirtualKeyCode) || 0,
        nativeVirtualKeyCode: Number(body.windowsVirtualKeyCode) || 0,
        text: type === 'keyDown' ? body.text : undefined,
        unmodifiedText: type === 'keyDown' ? body.text : undefined,
        modifiers: Number(body.modifiers) || 0,
      }, sessionId)
    }
  }

  async #control(body) {
    await this.ensurePage()
    const action = body?.action
    if (action === 'goto') {
      const url = normalizeUrl(body.url)
      await this.navigate(url)
      return { ok: true, ...this.#state }
    }
    if (action === 'back') await this.evaluate('history.back()')
    else if (action === 'forward') await this.evaluate('history.forward()')
    else if (action === 'reload') await this.evaluate('location.reload()')
    await sleep(700)
    await this.#syncState()
    return { ok: true, ...this.#state }
  }

  async navigate(url) {
    await this.ensurePage()
    await this.#cdp.send('Page.navigate', { url }, this.#sessionId, NAV_TIMEOUT_MS)
    const deadline = Date.now() + NAV_TIMEOUT_MS
    while (Date.now() < deadline) {
      await sleep(150)
      try {
        const ready = await this.evaluate('document.readyState', { timeoutMs: 4000 })
        if (ready === 'complete') break
      } catch {}
    }
    await this.#syncState()
    return { ...this.#state }
  }

  /** True while a native panel is attached and reporting. */
  nativeAvailable() {
    return this.#clients.size > 0 && this.#native.at > 0 && Date.now() - this.#native.at < 4000
  }

  /** Run one operation inside the native panel's guest view. */
  native(op, args = {}, timeoutMs = 25_000) {
    if (!this.nativeAvailable()) return Promise.reject(new Error('no native browser panel is connected'))
    const id = `c${++this.#commandId}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`${op} timed out`))
      }, timeoutMs)
      this.#pending.set(id, { resolve, reject, timer })
      this.#broadcast({ type: 'cmd', id, op, args })
    })
  }

  async state() {
    if (this.nativeAvailable()) {
      return { ...this.#state, url: this.#native.url, title: this.#native.title, ready: true, port: this.port, startedAt: this.startedAt }
    }
    if (this.#cdp && this.#sessionId) await this.#syncState()
    return { ...this.#state, port: this.port, startedAt: this.startedAt }
  }

  dispose() {
    this.#disposed = true
    this.#stopCapture()
    for (const client of this.#clients) { try { client.end() } catch {} }
    this.#clients.clear()
    if (this.#keepAlive) clearInterval(this.#keepAlive)
    try { this.#cdp?.close() } catch {}
    try { this.#chrome?.kill('SIGKILL') } catch {}
    try { this.#http?.close() } catch {}
  }
}

/* ─────────────────────────── page helpers ─────────────────────────── */

const RESOLVE_SCRIPT = (payload) => `(() => {
  const payload = ${JSON.stringify(JSON.stringify(payload))};
  const request = JSON.parse(payload);
  let element;
  if (request.selector) {
    try { element = document.querySelector(request.selector) } catch (error) { return { error: 'invalid selector: ' + error.message } }
    if (!element) return { error: 'no element matches selector ' + request.selector };
  } else {
    const needle = String(request.text ?? '').trim().toLowerCase();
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
    if (!best) return { error: 'no visible element contains text ' + request.text };
    element = best.element;
  }
  element.scrollIntoView({ block: 'center', inline: 'center' });
  const rect = element.getBoundingClientRect();
  const label = (element.innerText || element.textContent || element.getAttribute('aria-label') || element.tagName).replace(/\\s+/g, ' ').trim().slice(0, 120);
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, label, zero: rect.width < 1 || rect.height < 1 };
})()`

const KEY_TABLE = {
  Enter: { vk: 13, text: '\r' },
  Tab: { vk: 9 },
  Escape: { vk: 27 },
  Backspace: { vk: 8 },
  Delete: { vk: 46 },
  ArrowUp: { vk: 38 },
  ArrowDown: { vk: 40 },
  ArrowLeft: { vk: 37 },
  ArrowRight: { vk: 39 },
  Home: { vk: 36 },
  End: { vk: 35 },
  PageUp: { vk: 33 },
  PageDown: { vk: 34 },
  ' ': { vk: 32, text: ' ' },
}

function keyDescriptor(key) {
  const entry = KEY_TABLE[key]
  if (entry) return { key, code: key === ' ' ? 'Space' : key, vk: entry.vk, text: entry.text }
  if (key.length === 1) {
    const upper = key.toUpperCase()
    const code = /[A-Z]/.test(upper) ? `Key${upper}` : /[0-9]/.test(upper) ? `Digit${upper}` : ''
    return { key, code, vk: upper.charCodeAt(0), text: key }
  }
  return { key, code: key, vk: 0, text: undefined }
}

async function dispatchKey(runtime, key, modifiers = 0) {
  const descriptor = keyDescriptor(key)
  const base = {
    key: descriptor.key,
    code: descriptor.code,
    windowsVirtualKeyCode: descriptor.vk,
    nativeVirtualKeyCode: descriptor.vk,
    modifiers,
  }
  await runtime.cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyDown', text: descriptor.text, unmodifiedText: descriptor.text }, runtime.sessionId)
  await runtime.cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' }, runtime.sessionId)
}

function clip(text, limit) {
  const value = String(text ?? '')
  return value.length > limit ? `${value.slice(0, limit)}\n… (truncated, ${value.length} characters total)` : value
}

/* ─────────────────────────────── tools ─────────────────────────────── */

const textResult = (text) => ({
  schema: { type: 'object' },
  render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
})

function tool(runtime, spec) {
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    output: textResult(),
    async execute(args) {
      try {
        const text = await spec.run(args ?? {})
        return { text: String(text) }
      } catch (error) {
        return { text: `error: ${error?.message ?? String(error)}` }
      }
    },
  }
}

function buildTools(runtime) {
  const page = () => runtime.ensurePage().then(() => runtime)

  return [
    tool(runtime, {
      name: 'browser_open',
      description: 'Open an HTTP(S) page in the right-sidebar browser and wait for it to load. The page stays visible in the sidebar panel.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Page address; a bare host name is opened over HTTPS.' } },
        required: ['url'],
        additionalProperties: false,
      },
      async run(args) {
        const url = normalizeUrl(args.url)
        if (runtime.nativeAvailable()) {
          const state = await runtime.native('open', { url })
          return `opened ${state.url}\ntitle: ${state.title || '(none)'}`
        }
        const state = await runtime.navigate(url)
        return `opened ${state.url}\ntitle: ${state.title || '(none)'}`
      },
    }),
    tool(runtime, {
      name: 'browser_read',
      description: 'Read the current page as visible text, its links, or its HTML. Use this instead of guessing what a page contains.',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['text', 'links', 'html'], description: 'What to return; defaults to text.' },
          maxChars: { type: 'integer', description: 'Output cap in characters; defaults to 6000.' },
        },
        additionalProperties: false,
      },
      async run(args) {
        const mode = args.mode ?? 'text'
        const maxChars = Math.max(500, Math.min(60_000, Number(args.maxChars) || 6000))
        if (runtime.nativeAvailable()) {
          const result = await runtime.native('read', { mode, maxChars })
          if (mode === 'links') {
            const links = result.links ?? []
            return `url: ${result.url}\n` + links.map(link => `- ${link.text} → ${link.href}`).join('\n')
          }
          if (mode === 'html') return clip(String(result.html ?? ''), maxChars)
          return `url: ${result.url}\ntitle: ${result.title || '(none)'}\n\n`
            + clip(String(result.text ?? '').replace(/\n{3,}/g, '\n\n').trim(), maxChars)
        }
        await runtime.ensurePage()
        if (mode === 'links') {
          const links = await runtime.evaluate(`[...document.querySelectorAll('a[href]')]
            .map(a => ({ text: (a.innerText || a.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 120), href: a.href }))
            .filter(link => link.text)
            .slice(0, 120)`)
          const state = await runtime.state()
          return `url: ${state.url}\n` + links.map(link => `- ${link.text} → ${link.href}`).join('\n')
        }
        if (mode === 'html') {
          const html = await runtime.evaluate('document.documentElement ? document.documentElement.outerHTML : ""')
          return clip(html, maxChars)
        }
        const state = await runtime.state()
        const text = await runtime.evaluate(`document.body ? document.body.innerText : ''`)
        return `url: ${state.url}\ntitle: ${state.title || '(none)'}\n\n` + clip(String(text ?? '').replace(/\n{3,}/g, '\n\n').trim(), maxChars)
      },
    }),
    tool(runtime, {
      name: 'browser_click',
      description: 'Click an element on the current page by CSS selector or by visible text, or click raw viewport coordinates.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of the element to click.' },
          text: { type: 'string', description: 'Visible text of the element to click; the smallest matching element wins.' },
          x: { type: 'number', description: 'Viewport x coordinate when clicking a point.' },
          y: { type: 'number', description: 'Viewport y coordinate when clicking a point.' },
        },
        additionalProperties: false,
      },
      async run(args) {
        if (runtime.nativeAvailable()) {
          const result = await runtime.native('click', args)
          return `clicked ${JSON.stringify(result.label ?? 'target')} in the native view\nurl: ${result.url}\ntitle: ${result.title || '(none)'}`
        }
        await runtime.ensurePage()
        let x = Number(args.x)
        let y = Number(args.y)
        let label = `point ${x},${y}`
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          const point = await runtime.evaluate(RESOLVE_SCRIPT({ selector: args.selector, text: args.text }))
          if (!point || point.error) throw new Error(point?.error ?? 'target not found')
          if (point.zero) {
            if (!args.selector) throw new Error(`the element for text ${JSON.stringify(args.text)} has no clickable box`)
            const selector = JSON.stringify(String(args.selector))
            const clicked = await runtime.evaluate(`(() => {
              const element = document.querySelector(${selector});
              if (!element) return false;
              element.scrollIntoView({ block: 'center' });
              element.click();
              return true;
            })()`)
            if (!clicked) throw new Error('the target element disappeared before it could be clicked')
            await sleep(350)
            await runtime.waitForIdle(6000)
            const settled = await runtime.state()
            return `clicked ${JSON.stringify(point.label)} through the DOM (no layout box)\nurl: ${settled.url}\ntitle: ${settled.title || '(none)'}`
          }
          x = point.x
          y = point.y
          label = point.label
        }
        await runtime.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 }, runtime.sessionId)
        await runtime.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }, runtime.sessionId)
        await runtime.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 }, runtime.sessionId)
        await sleep(350)
        await runtime.waitForIdle(6000)
        const state = await runtime.state()
        return `clicked ${JSON.stringify(label)} at ${Math.round(x)},${Math.round(y)}\nurl: ${state.url}\ntitle: ${state.title || '(none)'}`
      },
    }),
    tool(runtime, {
      name: 'browser_type',
      description: 'Type text into the focused element or into an element chosen by CSS selector, optionally pressing Enter afterwards.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text to type.' },
          selector: { type: 'string', description: 'CSS selector of the target field; omit to type into whatever has focus.' },
          clear: { type: 'boolean', description: 'Replace the field content instead of appending; defaults to false.' },
          submit: { type: 'boolean', description: 'Press Enter after typing; defaults to false.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      async run(args) {
        if (runtime.nativeAvailable()) {
          const result = await runtime.native('type', args)
          return `typed ${String(args.text).length} characters${result.submitted ? ' and submitted' : ''}\nurl: ${result.url}\ntitle: ${result.title || '(none)'}`
        }
        await runtime.ensurePage()
        if (args.selector) {
          const selector = JSON.stringify(String(args.selector))
          const clear = args.clear === true ? 'true' : 'false'
          const focused = await runtime.evaluate(`(() => {
            const element = document.querySelector(${selector});
            if (!element) return { error: 'no element matches selector ' + ${selector} };
            element.scrollIntoView({ block: 'center' });
            element.focus();
            if (${clear}) {
              if (typeof element.select === 'function') element.select();
              else if (typeof element.setSelectionRange === 'function' && typeof element.value === 'string') element.setSelectionRange(0, element.value.length);
            }
            return {
              active: document.activeElement === element,
              tag: element.tagName,
              box: !!(element.offsetWidth || element.offsetHeight),
            };
          })()`)
          if (focused?.error) throw new Error(focused.error)
          if (!focused.box) throw new Error(`the ${focused.tag} matched by ${args.selector} is not visible`)
          if (!focused.active) throw new Error(`could not focus the ${focused.tag} matched by ${args.selector}`)
          await sleep(120)
        }
        if (args.clear && !args.selector) {
          const descriptor = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 }
          const modifiers = process.platform === 'darwin' ? 4 : 2
          await runtime.cdp.send('Input.dispatchKeyEvent', { ...descriptor, type: 'keyDown', modifiers }, runtime.sessionId)
          await runtime.cdp.send('Input.dispatchKeyEvent', { ...descriptor, type: 'keyUp', modifiers }, runtime.sessionId)
          await sleep(60)
        }
        await runtime.cdp.send('Input.insertText', { text: String(args.text) }, runtime.sessionId)
        if (args.submit) {
          await sleep(80)
          await dispatchKey(runtime, 'Enter')
          await sleep(350)
          await runtime.waitForIdle(6000)
        }
        const state = await runtime.state()
        return `typed ${String(args.text).length} characters\nurl: ${state.url}\ntitle: ${state.title || '(none)'}`
      },
    }),
    tool(runtime, {
      name: 'browser_key',
      description: 'Send one key press to the page, for example Enter, Tab, Escape, Backspace, ArrowDown, PageDown, or a single character.',
      parameters: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'Key name such as Enter, Tab, Escape or a single character.' },
          modifiers: { type: 'array', items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] }, description: 'Held modifiers.' },
        },
        required: ['key'],
        additionalProperties: false,
      },
      async run(args) {
        if (runtime.nativeAvailable()) {
          await runtime.native('key', args)
          return `pressed ${args.key}`
        }
        await page()
        const flags = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }
        const modifiers = (args.modifiers ?? []).reduce((sum, name) => sum + (flags[name] ?? 0), 0)
        await dispatchKey(runtime, String(args.key), modifiers)
        await sleep(400)
        return `pressed ${args.key}`
      },
    }),
    tool(runtime, {
      name: 'browser_scroll',
      description: 'Scroll the current page by a pixel offset or jump to its top or bottom.',
      parameters: {
        type: 'object',
        properties: {
          deltaY: { type: 'integer', description: 'Pixels to scroll; positive scrolls down.' },
          to: { type: 'string', enum: ['top', 'bottom'], description: 'Jump to an edge instead of scrolling by an offset.' },
        },
        additionalProperties: false,
      },
      async run(args) {
        if (runtime.nativeAvailable()) {
          const result = await runtime.native('scroll', args)
          return `scrollY ${result.y} of ${result.height} (viewport ${result.viewport})`
        }
        await page()
        const step = Number(args.deltaY) || 600
        const action = args.to === 'top' ? 'window.scrollTo(0, 0);'
          : args.to === 'bottom' ? 'window.scrollTo(0, root.scrollHeight);'
            : `window.scrollBy(0, ${step});`
        const result = await runtime.evaluate(`(() => {
          const root = document.scrollingElement || document.documentElement;
          ${action}
          return { y: Math.round(window.scrollY), height: Math.round(root.scrollHeight), viewport: Math.round(window.innerHeight) };
        })()`)
        return `scrollY ${result.y} of ${result.height} (viewport ${result.viewport})`
      },
    }),
    tool(runtime, {
      name: 'browser_history',
      description: 'Navigate the browser history: go back, go forward, or reload the current page.',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['back', 'forward', 'reload'], description: 'History operation.' } },
        required: ['action'],
        additionalProperties: false,
      },
      async run(args) {
        if (runtime.nativeAvailable()) {
          const state = await runtime.native('history', args)
          return `${args.action}\nurl: ${state.url}\ntitle: ${state.title || '(none)'}`
        }
        await page()
        if (args.action === 'back') await runtime.evaluate('history.back()')
        else if (args.action === 'forward') await runtime.evaluate('history.forward()')
        else await runtime.evaluate('location.reload()')
        await sleep(350)
        await runtime.waitForIdle(6000)
        const state = await runtime.state()
        return `${args.action}\nurl: ${state.url}\ntitle: ${state.title || '(none)'}`
      },
    }),
    tool(runtime, {
      name: 'browser_state',
      description: 'Report the address and title of the page shown in the sidebar browser.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const state = await runtime.state()
        return `url: ${state.url || '(blank)'}\ntitle: ${state.title || '(none)'}\npanel: ${state.ready ? 'live' : state.message || 'idle'}`
      },
    }),
    tool(runtime, {
      name: 'browser_eval',
      description: 'Run a JavaScript expression in the current page and return its JSON value. Use it for page-specific inspection or actions the other tools do not cover.',
      parameters: {
        type: 'object',
        properties: { expression: { type: 'string', description: 'JavaScript expression, may return a promise.' } },
        required: ['expression'],
        additionalProperties: false,
      },
      async run(args) {
        if (runtime.nativeAvailable()) {
          const result = await runtime.native('eval', { expression: String(args.expression) })
          return clip(jsonSafe(result.value), 8000)
        }
        await page()
        const value = await runtime.evaluate(String(args.expression), { awaitPromise: true, timeoutMs: 20_000 })
        return clip(jsonSafe(value), 8000)
      },
    }),
    tool(runtime, {
      name: 'browser_screenshot',
      description: 'Capture the current page as a PNG file and return its path. The native sidebar view cannot be captured; this works only for the streamed fallback view.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        if (runtime.nativeAvailable()) {
          try {
            const result = await runtime.native('screenshot', {}, 15_000)
            const dir = join(tmpdir(), 'dsh-browser-shots')
            mkdirSync(dir, { recursive: true })
            const path = join(dir, `page-${Date.now()}.png`)
            writeFileSync(path, Buffer.from(result.png, 'base64'))
            return `saved ${path}`
          } catch (error) {
            return `error: the native view could not be captured (${error?.message ?? error})`
          }
        }
        await page()
        const shot = await runtime.screenshot({ format: 'png' })
        const dir = join(tmpdir(), 'dsh-browser-shots')
        mkdirSync(dir, { recursive: true })
        const path = join(dir, `page-${Date.now()}.png`)
        writeFileSync(path, Buffer.from(shot.data, 'base64'))
        return `saved ${path}`
      },
    }),
  ]
}

/** Register the bridge and the browser tools for this profile. */
export function apply(ctx) {
  const runtime = new BrowserRuntime(ctx)
  ctx.effect(() => () => runtime.dispose(), 'browser-panel.lifecycle')
  void runtime.start()
  for (const definition of buildTools(runtime)) ctx.tools.register(definition)
}
