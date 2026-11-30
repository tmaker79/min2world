import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, preview } from 'vite'

const chrome = process.argv[2] || process.env.CHROME_BIN
if (!chrome) throw new Error('Pass the path to Chrome/Chromium or set CHROME_BIN')
const work = await mkdtemp(join(tmpdir(), 'min2world-browser-'))
const outDir = join(work, 'dist')
let browser, server, timer
try {
  await build({ configFile: false, logLevel: 'error', build: { outDir,
    rollupOptions: { input: 'scripts/aiLatency.ts', preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'bench.js' } } } })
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
  console.log(JSON.stringify(report, null, 2))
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
