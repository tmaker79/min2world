import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Field battles and attacks on the capital can warrant different amounts of
// caution. Select weights by whole-game results with opposite seats per map.
export const replyWeights = [
  { field: 0, capital: 1 },
  { field: 0.35, capital: 0.35 },
  { field: 0.35, capital: 1 },
  { field: 1, capital: 1 },
]

export function fitReplyWeights(games, base) {
  const counts = () => ({ wins: 0, draws: 0, losses: 0, points: 0 })
  const trials = replyWeights.map((weights, index) => ({ index, weights, fit: counts(), validation: counts() }))
  for (const game of games) {
    const validation = Number(game.seed.split('-').at(-1)) % 4 === 3
    const record = validation ? trials[game.variant].validation : trials[game.variant].fit
    const score = game.players[0] === 'candidate' ? game.blueScore : 1 - game.blueScore
    if (score === 1) record.wins++
    else if (score === 0) record.losses++
    else record.draws++
    record.points += score
  }
  const finalists = [...trials].sort((a, b) => b.fit.points - a.fit.points || a.index - b.index).slice(0, 2)
  finalists.sort((a, b) => b.validation.points - a.validation.points || b.fit.points - a.fit.points || a.index - b.index)
  const selected = finalists[0]
  return { model: { ...base, replies: selected.weights }, trials, finalists: finalists.map((t) => t.index), selected: selected.index }
}

// Each invocation retains the exact checkpoint and the games behind it, even
// when a later invocation updates the candidate used by the browser benchmark.
export async function saveReplyRun(mode, games, model, summary, generation = 'v7', base) {
  const parent = fileURLToPath(new URL(`./ai-data/${generation}/`, import.meta.url))
  await mkdir(parent, { recursive: true })
  const directory = await mkdtemp(join(parent, mode + '-'))
  await writeFile(join(directory, 'games.jsonl'), games.map((game) => JSON.stringify(game)).join('\n') + '\n')
  await writeFile(join(directory, 'model.json'), JSON.stringify(model, null, 2) + '\n')
  await writeFile(join(directory, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
  if (base) await writeFile(join(directory, 'parent.json'), JSON.stringify(base, null, 2) + '\n')
  console.log(`Saved ${games.length} games to ${directory}`)
  return directory
}

// Estimate the score difference between the single- and double-reply choices.
// Four neutral examples per context shrink sparse estimates towards the parent.
export function fitReplyPreferences(games, parent) {
  const fit = {}, validation = []
  let scenes = 0, protectedScenes = 0, differing = 0
  for (const game of games) {
    const held = Number(game.seed.split('-').at(-1)) % 4 === 3
    for (const scene of game.scenes) {
      scenes++
      if (scene.forcedCapture) { protectedScenes++; continue }
      const gain = ((scene.single.v3.score - scene.double.v3.score) + (scene.single.v7.score - scene.double.v7.score)) / 2
      if (gain) differing++
      if (held) { validation.push({ context: scene.context, gain }); continue }
      const bucket = fit[scene.context] ??= { count: 0, sum: 0 }
      bucket.count++
      bucket.sum += gain
    }
  }
  const gains = Object.fromEntries(Object.entries(fit).map(([key, { count, sum }]) => [key, sum / (count + 4)]))
  const trials = [0, 0.025, 0.05, 0.1, 1].map((margin) => {
    const changes = validation.filter((s) => (gains[s.context] ?? 0) > margin)
    return { margin, changes: changes.length, gain: changes.reduce((sum, s) => sum + s.gain, 0) }
  })
  const best = [...trials].sort((a, b) => b.gain - a.gain || a.changes - b.changes || b.margin - a.margin)[0]
  const preference = { gains, margin: best.margin }
  const model = { ...parent, replies: { ...parent.replies, preference } }
  return { model, summary: { scenes, differing, protectedScenes, fit, validationCount: validation.length, trials, preference } }
}

export function summarizeMovement(games) {
  const byPlayer = {}
  for (const game of games) for (const [seat, player] of game.players.entries()) {
    const side = game.movement['f' + (seat + 1)]
    const total = byPlayer[player] ??= { moves: 0, reversals: 0, opportunities: 0, attacked: 0,
      nearThreatenedCapital: 0, incompleteOrLost: 0, unexplained: 0 }
    total.moves += side.moves
    total.reversals += side.reversals
    total.opportunities += side.events.length
    for (const e of side.events) {
      if (e.outboundAttack || e.returnAttack || e.nextAttack) total.attacked++
      else if (e.nearThreatenedCapital) total.nearThreatenedCapital++
      else if (e.followup !== 'complete') total.incompleteOrLost++
      else total.unexplained++
    }
  }
  return byPlayer
}
