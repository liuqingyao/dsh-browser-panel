import { readFileSync } from 'node:fs'
import { parseMarketIndex } from '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-plugin-market-index/lib/index.js'

const index = JSON.parse(readFileSync(new URL('./index.json', import.meta.url), 'utf8'))
const parsed = parseMarketIndex(index, 'https://example.com/plugins/index.json')
console.log('format:', parsed.format)
console.log('plugins:', parsed.plugins.map((plugin) => `${plugin.name} (${plugin.versions.map((v) => v.version).join(', ')})`).join('\n          '))
console.log('icon resolved:', parsed.plugins[0].icon)
console.log('VALID')
