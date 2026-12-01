export function fitFocus(games, parent, names, predict) {
  const fit = [], validation = []
  let protectedScenes = 0, otherMoves = 0
  for (const game of games) {
    const split = Number(game.seed.split('-').at(-1)) % 4 === 3 ? validation : fit
    for (const scene of game.scenes) {
      if (!scene.movement) throw new Error('Missing parent movement direction')
      if (scene.movement !== 'wait' && scene.movement !== 'retreat') { otherMoves++; continue }
      if (scene.capitalLost) { protectedScenes++; continue }
      const outcomes = scene.outcomes
      const gain = (outcomes.pair.v3.score - outcomes.quiet.v3.score +
        outcomes.pair.v8.score - outcomes.quiet.v8.score) / 2
      split.push({ x: scene.features, gain })
    }
  }
  if (!fit.length || !validation.length) throw new Error('Missing training or validation scenes with a legal alternative')
  const weights = names.map(() => 0)
  for (let epoch = 0; epoch < 600; epoch++) {
    const gradient = weights.map(() => 0)
    for (const { x, gain } of fit) {
      const error = gain - x.reduce((s, value, i) => s + value * weights[i], 0)
      for (let i = 0; i < weights.length; i++) gradient[i] += error * x[i]
    }
    for (let i = 0; i < weights.length; i++) weights[i] += 0.04 * (gradient[i] / fit.length - 0.05 * weights[i])
  }
  const trials = [0, 0.02, 0.05, 0.1, 1].map((margin) => {
    const selected = validation.filter(({ x }) => predict(x, { weights }) > margin)
    return { margin, changes: selected.length, gain: selected.reduce((s, row) => s + row.gain, 0) }
  })
  const best = [...trials].sort((a, b) => b.gain - a.gain || a.changes - b.changes || b.margin - a.margin)[0]
  const focus = { weights, margin: best.margin }
  return { model: { ...parent, focus }, summary: { features: names, focus, protectedScenes, otherMoves,
    fit: fit.length, validation: validation.length, trials } }
}
