import { availableParallelism, tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { build } from 'vite'

const modelPath = new URL('../src/game/quickAiModel.json', import.meta.url)
const candidatePath = new URL('../src/game/quickAiBalancedModel.json', import.meta.url)
const sampleDir = new URL('./ai-data/', import.meta.url)
const mode = process.argv[2]
const train = mode === 'train'
const paired = mode === 'retrain'
const compare = mode === 'compare'
const count = Number(process.argv[3] ?? (train ? 24 : paired ? 40 : 50))

function rmsScales(positions) {
  return positions[0].map((_, i) => {
    const sumSquares = positions.reduce((sum, position) => sum + position[i] ** 2, 0)
    return Math.sqrt(sumSquares / positions.length) || 1
  })
}

function fit(games) {
  // Paired, opposite-perspective samples have zero mean and zero intercept.
  const rows = games.flatMap(({ positions, score }) => positions.flatMap((x) => [
    { x, y: score }, { x: x.map((v) => -v), y: 1 - score },
  ]))
  if (!rows.length) throw new Error('Empty training set')
  return optimize(rows, rmsScales(rows.map(({ x }) => x)), 0.005)
}

function optimize(rows, scales, penalty) {
  for (const row of rows) row.x = row.x.map((value, i) => value / scales[i])
  const weights = scales.map(() => 0)
  for (let epoch = 0; epoch < 200; epoch++) {
    const gradient = weights.map(() => 0)
    for (const { x, y, offset = 0, weight = 1 } of rows) {
      const logit = weights.reduce((v, w, i) => v + w * x[i], offset)
      const error = weight * (y - 1 / (1 + Math.exp(-logit)))
      x.forEach((v, i) => { gradient[i] += error * v })
    }
    weights.forEach((w, i) => { weights[i] += 0.2 * (gradient[i] / rows.length - penalty * w) })
  }
  return { scales, weights }
}

function fitPaired(scenes) {
  // Fit a correction to the search evaluator. Equal continuation scores give
  // no ranking label; opposite indications from the two finishers cancel.
  const materialScale = 30
  const positions = scenes.flatMap((scene) => [scene.search.features, scene.previous.features])
  if (!positions.length) throw new Error('No disagreements sampled')
  const scales = rmsScales(positions)
  const rows = []
  for (const { search, previous } of scenes) {
    const advantage = (search.baselineFinish - previous.baselineFinish + search.searchFinish - previous.searchFinish) / 2
    if (advantage === 0) continue
    rows.push({
      x: search.features.map((value, i) => value - previous.features[i]),
      offset: (search.material - previous.material) / materialScale,
      weight: Math.abs(advantage), y: Number(advantage > 0),
    })
  }
  if (!rows.length) throw new Error('No outcome preferences')
  console.log(`Search preferred: ${rows.filter((row) => row.y === 1).length}; previous preferred: ${rows.filter((row) => row.y === 0).length}; equal: ${scenes.length - rows.length}`)
  return { ...optimize(rows, scales, 0.05), materialScale, tacticalPressure: true }
}

async function main() {
  if (!['train', 'evaluate', 'retrain', 'compare'].includes(mode) || !Number.isInteger(count) || count < 1) throw new Error('Usage: aiExperiment.mjs train|evaluate|retrain|compare [map count]')
  const folder = await mkdtemp(join(tmpdir(), 'min2world-ai-'))
  try {
    await build({ configFile: false, logLevel: 'error', build: { outDir: folder, minify: false,
      lib: { entry: 'scripts/aiArena.ts', formats: ['es'], fileName: () => 'arena.mjs' } } })
    const pairings = {
      train: [['baseline', 'search'], ['search', 'search']],
      evaluate: [['baseline', 'search'], ['baseline', 'learned'], ['search', 'learned']],
      retrain: [['search', 'previous']],
      compare: [['baseline', 'candidate'], ['search', 'candidate'], ['incumbent', 'candidate']],
    }[mode]
    const model = compare ? JSON.parse(await readFile(candidatePath, 'utf8')) : undefined
    const split = { train: 'equal-train-v3', evaluate: 'equal-heldout-v3', retrain: 'equal-paired-v3', compare: 'equal-final-v3' }[mode]
    const jobs = []
    for (let n = 0; n < count; n++) {
      const seed = `quick-ai-${split}-${n}`
      const pairs = train ? [pairings[n % pairings.length]] : pairings
      for (const [a, b] of pairs) for (const players of [[a, b], [b, a]]) jobs.push({ seed, players })
    }
    const results = new Array(jobs.length)
    let next = 0
    let completed = 0
    const workers = []
    try {
      const concurrency = Math.min(jobs.length, Math.max(1, availableParallelism() - 2), 8)
      await Promise.all(Array.from({ length: concurrency }, () => new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), {
          workerData: { arena: pathToFileURL(join(folder, 'arena.mjs')).href, train, paired, model },
        })
        workers.push(worker)
        const send = () => {
          if (next === jobs.length) { resolve(); return }
          worker.postMessage({ job: jobs[next], index: next++ })
        }
        worker.on('message', ({ index, result }) => {
          results[index] = result
          completed++
          if (completed % 10 === 0 || completed === jobs.length) console.log(`${completed}/${jobs.length} games`)
          send()
        })
        worker.on('error', reject)
        send()
      })))
    } finally { await Promise.all(workers.map((worker) => worker.terminate())) }
    const errors = results.filter((r) => r.error)
    if (paired) {
      if (errors.length) throw new Error(JSON.stringify(errors))
      const scenes = results.flatMap((r) => r.rows)
      const model = fitPaired(scenes)
      await mkdir(sampleDir, { recursive: true })
      await writeFile(new URL('paired-v3.jsonl', sampleDir), scenes.map((scene) => JSON.stringify(scene)).join('\n') + '\n')
      await writeFile(candidatePath, JSON.stringify(model, null, 2) + '\n')
      console.log(`${results.reduce((n, r) => n + r.seen, 0)} disagreements, ${scenes.length} sampled, ${scenes.length * 4} branch continuations`)
    } else if (train) {
      if (errors.length) throw new Error(JSON.stringify(errors))
      const model = fit(results)
      await writeFile(modelPath, JSON.stringify(model, null, 2) + '\n')
      console.log(`Fitted on ${results.length} games, ${results.reduce((n, r) => n + r.positions.length, 0)} positions per perspective`)
    } else {
      const summary = []
      for (const [a, b] of pairings) for (const side of [0, 1]) {
        const games = results.filter((r) => r.players[side] === b && r.players[1 - side] === a)
        const scores = games.filter((r) => !r.error).map((r) => side === 0 ? r.score : 1 - r.score)
        summary.push({ policy: b, against: a, faction: side === 0 ? 'blue' : 'red', wins: scores.filter((v) => v === 1).length,
          draws: scores.filter((v) => v === 0.5).length, losses: scores.filter((v) => v === 0).length, errors: games.length - scores.length })
      }
      console.table(summary)
      if (errors.length) throw new Error(JSON.stringify(errors.slice(0, 10)))
      if (compare) {
        await mkdir(sampleDir, { recursive: true })
        const games = results.map(({ seed, players, firstFaction, rounds, score }) => ({ seed, players, firstFaction, rounds, blueScore: score }))
        await writeFile(new URL('evaluation-v3.jsonl', sampleDir), games.map((game) => JSON.stringify(game)).join('\n') + '\n')
      }
    }
  } finally { await rm(folder, { recursive: true, force: true }) }
}

if (isMainThread) await main()
else {
  const { match, disagreements } = await import(workerData.arena)
  parentPort.on('message', ({ job, index }) => {
    try {
      const result = workerData.paired
        ? disagreements(job.seed, job.players, index)
        : match(job.seed, job.players, workerData.train, index, workerData.model)
      parentPort.postMessage({ index, result })
    } catch (error) {
      parentPort.postMessage({ index, result: { ...job, error: error.message } })
    }
  })
}
