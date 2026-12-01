import { availableParallelism, tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { build } from 'vite'
import { fitReplyPreferences, fitReplyWeights, replyWeights, saveReplyRun, summarizeMovement } from './aiReplyExperiment.mjs'
import { fitFocus } from './aiFocusExperiment.mjs'

const modelPath = new URL('../src/game/quickAiModel.json', import.meta.url)
const candidatePath = new URL('../src/game/quickAiBalancedModel.json', import.meta.url)
const combatPath = new URL('../src/game/quickAiCombatModel.json', import.meta.url)
const sequencePath = new URL('../src/game/quickAiSequenceModel.json', import.meta.url)
const routePath = new URL('../src/game/quickAiRouteModel.json', import.meta.url)
const replyPath = new URL('../src/game/quickAiReplyModel.json', import.meta.url)
const preferencePath = new URL('../src/game/quickAiPreferenceModel.json', import.meta.url)
const focusPath = new URL('../src/game/quickAiFocusModel.json', import.meta.url)
const sampleDir = new URL('./ai-data/', import.meta.url)
const mode = process.argv[2]
const generation = mode?.split('-')[1] ?? 'v3'
const train = mode === 'train'
const combat = generation === 'v4'
const paired = mode === 'retrain' || mode === 'train-v4'
const compare = mode?.split('-')[0] === 'compare'
const experiments = {
  train: { count: 24, splits: ['equal-train-v3'], pairings: [['baseline', 'search'], ['search', 'search']] },
  evaluate: { count: 50, splits: ['equal-heldout-v3'], pairings: [['baseline', 'search'], ['baseline', 'learned'], ['search', 'learned']] },
  retrain: { count: 40, splits: ['equal-paired-v3'], pairings: [['search', 'previous']] },
  compare: { count: 50, splits: ['equal-final-v3'], pairings: [['baseline', 'candidate'], ['search', 'candidate'], ['incumbent', 'candidate']] },
  'train-v4': { count: 120, splits: ['combat-train-v4'], pairings: [['search', 'v3']] },
  'compare-v4': { count: 50, splits: ['combat-heldout-a-v4', 'combat-heldout-b-v4'],
    pairings: [['baseline', 'candidate'], ['search', 'candidate'], ['v3', 'candidate']] },
  'train-v5': { count: 120, splits: ['sequence-train-v5'], pairings: [['search', 'v3']] },
  'compare-v5': { count: 50, splits: ['sequence-confirm-a-v5', 'sequence-confirm-b-v5'],
    pairings: [['baseline', 'candidate'], ['search', 'candidate'], ['v3', 'candidate']] },
  'train-v6': { count: 80, splits: ['route-train-v6'], pairings: [['v5', 'v3']] },
  'compare-v6': { count: 50, splits: ['route-confirm-a-v6', 'route-confirm-b-v6'],
    pairings: [['baseline', 'candidate'], ['search', 'candidate'], ['v3', 'candidate'], ['v5', 'candidate']] },
  'train-v7': { count: 64, splits: ['reply-train-v7'], pairings: [['v3', 'candidate']] },
  'compare-v7': { count: 50, splits: ['reply-confirm-a-v7', 'reply-confirm-b-v7'],
    pairings: [['baseline', 'candidate'], ['search', 'candidate'], ['v3', 'candidate'], ['v6', 'candidate']] },
  'train-v8': { count: 120, splits: ['preference-train-v8'], pairings: [['v3', 'v7']] },
  'compare-v8': { count: 50, splits: ['preference-confirm-a-v8', 'preference-confirm-b-v8'],
    pairings: [['baseline', 'candidate'], ['search', 'candidate'], ['v3', 'candidate'], ['v7', 'candidate']] },
  'train-v9': { count: 96, splits: ['focus-train-v9'], pairings: [['v3', 'v8']] },
  'compare-v9': { count: 50, splits: ['focus-confirm-a-v9', 'focus-confirm-b-v9'],
    pairings: [['baseline', 'candidate'], ['search', 'candidate'], ['v3', 'candidate'], ['v8', 'candidate']] },
}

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

function fitPaired(scenes, base) {
  // Equal continuation scores give no ranking label. The offset holds the
  // starting evaluator fixed while fitting the extra feature weights.
  const materialScale = 30
  const reference = base ? 'v3' : 'previous'
  const finisher = base ? 'v3Finish' : 'baselineFinish'
  const positions = scenes.flatMap((scene) => [scene.search.features, scene[reference].features])
  if (!positions.length) throw new Error('No disagreements sampled')
  const scales = rmsScales(positions)
  const rows = []
  let preferences = 0
  for (const scene of scenes) {
    const search = scene.search
    const previous = scene[reference]
    const advantage = (search[finisher] - previous[finisher] + search.searchFinish - previous.searchFinish) / 2
    if (advantage === 0) continue
    preferences++
    const x = search.features.map((value, i) => value - previous.features[i])
    if (base && x.every((v) => v === 0)) continue
    rows.push({
      x, offset: base ? search.baseScore - previous.baseScore : (search.material - previous.material) / materialScale,
      weight: Math.abs(advantage), y: Number(advantage > 0),
    })
  }
  if (!rows.length) throw new Error('No informative training pairs')
  console.log(`${preferences} outcome preferences, ${scenes.length - preferences} equal, ${rows.length} training pairs (${rows.filter((row) => row.y === 1).length} favor search)`)
  const residual = optimize(rows, scales, 0.05)
  if (!base) return { ...residual, materialScale, tacticalPressure: true }
  return { ...base, scales: [...base.scales, ...scales], weights: [...base.weights, ...residual.weights], combatExposure: true }
}

function fitSequences(scenes, base) {
  const pairs = []
  const remainingGain = (branch) => (branch.afterReply.material - branch.beforeReply.material) / base.materialScale
  for (const { branches } of scenes) {
    const count = branches.length * (branches.length - 1) / 2
    for (let i = 0; i < branches.length; i++) for (const right of branches.slice(i + 1)) {
      const left = branches[i]
      pairs.push({ x: left.features.map((v, k) => v - right.features[k]), y: remainingGain(left) - remainingGain(right), weight: 1 / count })
    }
  }
  if (!pairs.some((p) => p.x.some(Boolean))) throw new Error('No informative sequence pairs')
  const scales = rmsScales(pairs.map((p) => p.x))
  // Two-variable ridge regression. Each scene has equal influence regardless
  // of the number of legal alternatives. Shrink the correction towards v3.
  let exchangeSquares = 0.5 * scenes.length
  let siegeSquares = exchangeSquares
  let crossProduct = 0
  let exchangeTarget = 0
  let siegeTarget = 0
  for (const { x, y, weight } of pairs) {
    const exchange = x[0] / scales[0]
    const siege = x[1] / scales[1]
    exchangeSquares += weight * exchange * exchange
    siegeSquares += weight * siege * siege
    crossProduct += weight * exchange * siege
    exchangeTarget += weight * exchange * y
    siegeTarget += weight * siege * y
  }
  const determinant = exchangeSquares * siegeSquares - crossProduct ** 2
  const weights = [
    (siegeSquares * exchangeTarget - crossProduct * siegeTarget) / determinant,
    (exchangeSquares * siegeTarget - crossProduct * exchangeTarget) / determinant,
  ]
  console.log(`${scenes.length} scenes, ${scenes.reduce((n, s) => n + s.branches.length, 0)} continuations, ${pairs.length} sequence pairs`)
  return { ...base, scales: [...base.scales, ...scales], weights: [...base.weights, ...weights], exchangeForecast: true }
}

function fitRoutes(scenes, base, routeGain) {
  const calibrationMap = (s) => Number(s.seed.split('-').at(-1)) % 5 === 0
  const training = scenes.filter((s) => !calibrationMap(s))
  const calibration = scenes.filter(calibrationMap)
  const changedMaps = new Set(training.filter((s) => s.branches.some((b) => b.score !== s.branches[0].score)).map((s) => s.seed))
  if (changedMaps.size < 2) throw new Error('Changing the attack hex did not change outcomes on multiple fitting maps')
  const pairs = []
  for (const { branches } of training) {
    const offset = (b) => Math.min(0, b.replyScore - branches[0].replyScore)
    for (let i = 0; i < branches.length; i++) for (const right of branches.slice(i + 1)) {
      const left = branches[i]
      const advantage = left.score - right.score
      const x = left.features.map((v, k) => v - right.features[k])
      if (advantage && x.some(Boolean)) pairs.push({ x, offset: offset(left) - offset(right),
        y: Number(advantage > 0), weight: Math.abs(advantage) })
    }
  }
  if (!pairs.length || !calibration.length) throw new Error('Insufficient route training or calibration data')
  const fit = optimize(pairs, rmsScales(pairs.map((p) => p.x)), 0.1)
  let bestPoints = -Infinity
  let margin = 0
  const calibrationResults = []
  // Break ties in favor of the larger margin to keep more v5 choices.
  for (const threshold of [0, 0.1, 0.25, 0.5]) {
    let gain = 0, switches = 0
    for (const { branches } of calibration) {
      const original = branches[0]
      let selected = original, best = threshold
      for (const alternative of branches.slice(1)) {
        const value = routeGain(original, alternative, fit)
        if (value > best) { best = value; selected = alternative }
      }
      gain += selected.score - original.score
      switches += Number(selected !== original)
    }
    calibrationResults.push({ margin: threshold, switches, gain })
    if (gain >= bestPoints) { bestPoints = gain; margin = threshold }
  }
  console.table(calibrationResults)
  console.log(`${changedMaps.size} fitting maps with different outcomes, ${pairs.length} informative pairs, ${calibration.length} calibration scenes, margin ${margin}`)
  return { ...base, routes: { ...fit, margin } }
}

function reportCombatScores(games, splits) {
  function tally(opponent, split) {
    const matches = games.filter((g) => g.players.includes(opponent) && (!split || g.seed.startsWith(`quick-ai-${split}-`)))
    const scores = matches.map((g) => g.players[0] === 'candidate' ? g.blueScore : 1 - g.blueScore)
    return {
      opponent, split: split ?? 'all', wins: scores.filter((s) => s === 1).length,
      draws: scores.filter((s) => s === 0.5).length, losses: scores.filter((s) => s === 0).length,
      rate: scores.reduce((sum, score) => sum + score, 0) / scores.length,
    }
  }
  const direct = tally('v3')
  const search = tally('search')
  const baseline = tally('baseline')
  const batches = splits.map((split) => tally('v3', split))
  const previous = ['v5', 'v6', 'v7', 'v8'].filter((p) => games.some((g) => g.players.includes(p))).map((p) => tally(p))
  const scores = [direct, ...batches, ...previous, search, baseline]
  console.table(scores)
  const passed = direct.rate >= 0.55 && batches.every((b) => b.rate > 0.5) && baseline.rate >= 0.55 && search.rate >= 0.5
  console.log(`Candidate match score criteria: ${passed ? 'pass' : 'fail'}`)
  return { scores, passed }
}

function gameRecord({ seed, players, firstFaction, rounds, score, routeChoices, replyChoices, variant, preferences, movement, focus }) {
  return { seed, players, firstFaction, rounds, blueScore: score, routeChoices, replyChoices, variant, preferences, movement, focus }
}

async function main() {
  const experiment = experiments[mode]
  const count = Number(process.argv[3] ?? experiment?.count)
  if (!experiment || !Number.isInteger(count) || count < 1) throw new Error(`Usage: aiExperiment.mjs ${Object.keys(experiments).join('|')} [map count per split]`)
  if (['train-v7', 'train-v8', 'train-v9'].includes(mode) && count < 4) throw new Error('Need at least four maps for disjoint fitting and validation')
  const { splits, pairings } = experiment
  const folder = await mkdtemp(join(tmpdir(), 'min2world-ai-'))
  try {
    await build({ configFile: false, logLevel: 'error', build: { outDir: folder, minify: false,
      lib: { entry: 'scripts/aiArena.ts', formats: ['es'], fileName: () => 'arena.mjs' } } })
    const arena = pathToFileURL(join(folder, 'arena.mjs')).href
    const checkpoint = { v3: candidatePath, v4: combatPath, v5: sequencePath, v6: routePath, v7: replyPath, v8: preferencePath, v9: focusPath }[generation]
    const model = compare ? JSON.parse(await readFile(checkpoint, 'utf8')) : undefined
    const jobs = []
    for (const split of splits) for (let n = 0; n < count; n++) {
      const seed = `quick-ai-${split}-${n}`
      const pairs = train ? [pairings[n % pairings.length]] : pairings
      for (const [a, b] of pairs) for (const players of [[a, b], [b, a]]) {
        if (mode === 'train-v7') replyWeights.forEach((_, variant) => jobs.push({ seed, players, variant }))
        else jobs.push({ seed, players })
      }
    }
    const results = new Array(jobs.length)
    let next = 0
    let completed = 0
    const workers = []
    try {
      const concurrency = Math.min(jobs.length, Math.max(1, availableParallelism() - 2), 8)
      await Promise.all(Array.from({ length: concurrency }, () => new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), {
          workerData: { arena, train, paired, combat, trainSequences: mode === 'train-v5', trainRoutes: mode === 'train-v6',
            trainPreferences: mode === 'train-v8', trainFocus: mode === 'train-v9', monitorMovement: ['compare-v8', 'compare-v9'].includes(mode), model },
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
    if (mode === 'train-v9') {
      if (errors.length) throw new Error(JSON.stringify(errors.slice(0, 10)))
      const { v8Checkpoint, focusFeatures, focusScore } = await import(arena)
      const { model, summary } = fitFocus(results, v8Checkpoint, focusFeatures, focusScore)
      await saveReplyRun('train', results, model, summary, generation, v8Checkpoint)
      await writeFile(checkpoint, JSON.stringify(model, null, 2) + '\n')
      console.log(JSON.stringify(summary))
    } else if (mode === 'train-v8') {
      if (errors.length) throw new Error(JSON.stringify(errors.slice(0, 10)))
      const { v7Checkpoint } = await import(arena)
      const { model, summary } = fitReplyPreferences(results, v7Checkpoint)
      await saveReplyRun('train', results, model, summary, generation, v7Checkpoint)
      await writeFile(checkpoint, JSON.stringify(model, null, 2) + '\n')
      console.log(JSON.stringify(summary))
    } else if (mode === 'train-v7') {
      if (errors.length) throw new Error(JSON.stringify(errors.slice(0, 10)))
      const games = results.map(gameRecord)
      const { model, ...summary } = fitReplyWeights(games, (await import(arena)).v3Checkpoint)
      await saveReplyRun('train', games, model, summary)
      await writeFile(checkpoint, JSON.stringify(model, null, 2) + '\n')
      console.log(JSON.stringify(summary))
    } else if (mode === 'train-v6') {
      if (errors.length) throw new Error(JSON.stringify(errors.slice(0, 10)))
      const scenes = results.flatMap((r) => r.rows)
      await mkdir(sampleDir, { recursive: true })
      await writeFile(new URL('routes-v6.jsonl', sampleDir), scenes.map((s) => JSON.stringify(s)).join('\n') + '\n')
      const { v5Checkpoint, routeGain } = await import(arena)
      const model = fitRoutes(scenes, v5Checkpoint, routeGain)
      await writeFile(checkpoint, JSON.stringify(model, null, 2) + '\n')
    } else if (mode === 'train-v5') {
      if (errors.length) throw new Error(JSON.stringify(errors.slice(0, 10)))
      const scenes = results.flatMap((r) => r.rows)
      const model = fitSequences(scenes, (await import(arena)).v3Checkpoint)
      await mkdir(sampleDir, { recursive: true })
      await writeFile(new URL('sequences-v5.jsonl', sampleDir), scenes.map((s) => JSON.stringify(s)).join('\n') + '\n')
      await writeFile(checkpoint, JSON.stringify(model, null, 2) + '\n')
    } else if (paired) {
      if (errors.length) throw new Error(JSON.stringify(errors))
      const scenes = results.flatMap((r) => r.rows)
      await mkdir(sampleDir, { recursive: true })
      await writeFile(new URL(combat ? 'paired-v4.jsonl' : 'paired-v3.jsonl', sampleDir), scenes.map((scene) => JSON.stringify(scene)).join('\n') + '\n')
      const base = combat ? (await import(arena)).v3Checkpoint : undefined
      const model = fitPaired(scenes, base)
      await writeFile(checkpoint, JSON.stringify(model, null, 2) + '\n')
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
        const games = results.map(gameRecord)
        const summary = generation === 'v3' ? undefined : reportCombatScores(games, splits)
        if (generation === 'v8' || generation === 'v9') {
          const parent = generation === 'v9' ? 'v8' : 'v7'
          summary.movementVsParent = summarizeMovement(games.filter((g) => g.players.includes(parent)))
          if (generation === 'v9') summary.focus = Object.fromEntries(['opportunities', 'eligible', 'protected', 'used', 'kills', 'usedWait', 'usedRetreat']
            .map((key) => [key, games.reduce((n, game) => n + game.focus[key], 0)]))
          await saveReplyRun('evaluation', games, model, summary, generation, (await import(arena))[parent + 'Checkpoint'])
        }
        else if (generation === 'v7') await saveReplyRun('evaluation', games, model, summary)
        else await writeFile(new URL(`evaluation-${generation}.jsonl`, sampleDir), games.map((game) => JSON.stringify(game)).join('\n') + '\n')
      }
    }
  } finally { await rm(folder, { recursive: true, force: true }) }
}

if (isMainThread) await main()
else {
  const { match, disagreements, sequenceGame, routeGame, preferenceGame, focusGame, v3Checkpoint } = await import(workerData.arena)
  parentPort.on('message', ({ job, index }) => {
    try {
      let result
      if (job.variant !== undefined) {
        const model = { ...v3Checkpoint, replies: replyWeights[job.variant] }
        result = { ...match(job.seed, job.players, false, index, model), variant: job.variant }
      } else if (workerData.trainPreferences) result = preferenceGame(job.seed, job.players, index)
      else if (workerData.trainFocus) result = focusGame(job.seed, job.players, index)
      else if (workerData.trainRoutes) result = routeGame(job.seed, job.players, index)
      else if (workerData.trainSequences) result = sequenceGame(job.seed, job.players, index)
      else if (workerData.paired) result = disagreements(job.seed, job.players, index, workerData.combat)
      else result = match(job.seed, job.players, workerData.train, index, workerData.model, workerData.monitorMovement)
      parentPort.postMessage({ index, result })
    } catch (error) {
      parentPort.postMessage({ index, result: { ...job, error: error.message } })
    }
  })
}
