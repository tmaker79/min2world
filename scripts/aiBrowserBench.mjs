import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'

const args = process.argv.slice(2)
const checkpoints = { '--v4': 'quickAiCombatModel.json', '--v5': 'quickAiSequenceModel.json', '--v6': 'quickAiRouteModel.json', '--v7': 'quickAiReplyModel.json', '--v8': 'quickAiPreferenceModel.json', '--v9': 'quickAiFocusModel.json' }
const version = args.find((arg) => Object.hasOwn(checkpoints, arg))
const chrome = args.find((arg) => arg !== version) || process.env.CHROME_BIN
if (!chrome) throw new Error('Pass the path to Chrome/Chromium or set CHROME_BIN')
const work = await mkdtemp(join(tmpdir(), 'min2world-browser-'))
const outDir = join(work, 'dist')
let browser, server, timer
try {
  // Exercise the production worker with the candidate before changing the live default.
  let usedCandidate = false
  const worker = version ? { plugins: () => [{
    name: 'bench-candidate-checkpoint', enforce: 'pre',
    resolveId(id, importer) {
      if (importer?.endsWith('/tacticalSearch.ts') && /^\.\/quickAi\w*Model\.json$/.test(id)) {
        usedCandidate = true
        return fileURLToPath(new URL(`../src/game/${checkpoints[version]}`, import.meta.url)).replaceAll('\\', '/')
      }
    },
  }] } : undefined
  await build({ configFile: false, logLevel: 'error', worker, build: { outDir,
    rollupOptions: { input: 'scripts/aiLatency.ts', preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'bench.js' } } } })
  if (version && !usedCandidate) throw new Error('Candidate checkpoint was not loaded by the worker build')
  await writeFile(join(outDir, 'index.html'), `<!doctype html><script type="module">
    import { benchmark } from './bench.js'
    let result
    try { result = { browser: navigator.userAgent, metrics: await benchmark() } }
    catch (error) { result = { error: String(error) } }
    await fetch('/result', { method: 'POST', body: JSON.stringify(result) })
    </script>`)
  let finish
  const result = new Promise((resolve, reject) => {
    finish = resolve
    timer = setTimeout(() => reject(new Error('Browser benchmark timed out')), 10 * 60_000)
  })
  server = await preview({ configFile: false, logLevel: 'error', build: { outDir },
    preview: { host: '127.0.0.1', port: 0, open: false }, plugins: [{
      name: 'collect-benchmark',
      configurePreviewServer(server) {
        server.middlewares.use('/result', async (req, res) => {
          let data = ''
          for await (const chunk of req) data += chunk
          res.end('ok')
          finish(JSON.parse(data))
        })
      },
    }] })
  browser = spawn(chrome, ['--headless', '--disable-background-timer-throttling', '--no-first-run',
    '--disable-extensions', '--user-data-dir=' + join(work, 'profile'), server.resolvedUrls.local[0]],
    { stdio: 'ignore', windowsHide: true })
  browser.once('error', (error) => finish({ error: error.message }))
  const report = await result
  if (report.error) throw new Error(report.error)
  console.log(JSON.stringify({ checkpoint: version?.slice(2) ?? 'default', ...report }, null, 2))
  if (version && !(report.metrics.learned.p95ms <= 200)) throw new Error('Candidate exceeded the 200 ms worker budget')
} finally {
  clearTimeout(timer)
  if (browser && browser.exitCode === null && browser.pid) {
    const stopped = new Promise((resolve) => browser.once('close', resolve))
    browser.kill()
    await stopped
  }
  await server?.close()
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
