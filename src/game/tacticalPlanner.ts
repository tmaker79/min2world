import { chooseFactionDecision, type AiDecision } from './ai'
import { getAttackableSites, getAttackableUnits, isUnitGarrisonedInFortifiedSite } from './combat'
import { isFortifiedSite, isMilitaryUnitType, UNIT_STATS } from './gameCatalog'
import { getHexDistance, positionKey } from './hex'
import { getReachablePositionCosts } from './movement'
import { applyReachableMove, gameReducer } from './reducer'
import { getSiteOccupiedPositions } from './siteFootprint'
import type { Evaluator, FocusModel, FocusOption, ReplyModel, RouteModel } from './tacticalEvaluation'
import type { GameAction, GameState, Position, Unit } from './types'

type Command = Extract<GameAction, { type: 'unitSelected' | 'unitMoved' | 'unitAttacked' | 'siteAttacked' | 'unitWaited' }>
export type TacticalCandidate = { state: GameState; commands: Command[] }
type Line = { state: GameState; first: Command[]; value: number }
const WIDTH = 8

function near(position: Position, cells: readonly Position[], radius: number) {
  return cells.some((cell) => getHexDistance(position, cell) <= radius)
}

function* actionsFrom(state: GameState, unit: Unit, prefix: Command[]): Generator<TacticalCandidate> {
  for (const target of getAttackableUnits(state, unit)) {
    const attack = { type: 'unitAttacked' as const, attackerId: unit.id, defenderId: target.id }
    yield { state: gameReducer(state, attack), commands: [...prefix, attack] }
  }
  for (const target of getAttackableSites(state, unit)) {
    const attack = { type: 'siteAttacked' as const, attackerId: unit.id, siteId: target.id }
    yield { state: gameReducer(state, attack), commands: [...prefix, attack] }
  }
}

export function* tacticalCandidates(state: GameState, attackerId?: string, attacksOnly = false): Generator<TacticalCandidate> {
  const faction = state.activeFactionId
  const enemies = state.units.filter((unit) => unit.factionId !== faction)
  const targets = [
    ...enemies.map((unit) => unit.position),
    ...state.sites.filter((site) => site.ownerId !== faction && isFortifiedSite(site)).flatMap(getSiteOccupiedPositions),
  ]
  for (const unit of state.units) {
    if (attackerId && unit.id !== attackerId) continue
    if (unit.hasActed || unit.factionId !== faction || !isMilitaryUnitType(unit.type)) continue
    const range = UNIT_STATS[unit.type].range
    if (!near(unit.position, targets, unit.movementRemaining + range)) continue
    const select: Command = { type: 'unitSelected', unitId: unit.id }
    const prefix: Command[] = state.selectedUnitId === unit.id ? [] : [select]
    const selected = prefix.length ? gameReducer(state, select) : state
    const attacks = [...actionsFrom(selected, unit, prefix)]
    const retreats: TacticalCandidate[] = []
    const wait: Command = { type: 'unitWaited', unitId: unit.id }
    const reachable = [...getReachablePositionCosts(selected, unit)].map(([key, cost]) => {
      const [q, r] = key.split(',').map(Number)
      return { destination: { q, r }, cost }
    })
    if (!attacks.length && !reachable.some(({ destination, cost }) =>
      cost < unit.movementRemaining && near(destination, targets, range))) continue
    for (const { destination, cost } of reachable) {
      if (attacksOnly && (cost >= unit.movementRemaining || !near(destination, targets, range))) continue
      const move: Command = { type: 'unitMoved', unitId: unit.id, destination }
      const { game: moved } = applyReachableMove(selected, unit, destination, cost)
      const movingUnit = moved.units.find((candidate) => candidate.id === unit.id)!
      const moves = [...prefix, move]
      if (near(destination, targets, range) && !movingUnit.hasActed) {
        attacks.push(...actionsFrom(moved, movingUnit, moves))
      }
      if (attacksOnly) continue
      if (movingUnit.hasActed) retreats.push({ state: moved, commands: moves })
      else retreats.push({ state: gameReducer(moved, wait), commands: [...moves, wait] })
    }
    // Outside an engagement the baseline policy handles strategic movement.
    if (!attacks.length) continue
    yield* attacks
    if (attacksOnly) continue
    yield { state: gameReducer(selected, wait), commands: [...prefix, wait] }
    yield* retreats
  }
}

function terminalValue(state: GameState, root: GameState) {
  return (state.phase === 'victory') === (root.activeFactionId === root.humanFactionId) ? Infinity : -Infinity
}

function keepBest(beam: Line[], line: Line) {
  if (beam.length === WIDTH && line.value <= beam[WIDTH - 1].value) return
  const index = beam.findIndex((other) => other.value < line.value)
  beam.splice(index < 0 ? beam.length : index, 0, line)
  if (beam.length > WIDTH) beam.pop()
}

function worstReply(state: GameState, root: GameState, evaluate: Evaluator, observe?: (reply: GameState, commands: Command[], value: number) => void) {
  if (state.phase !== 'playing') return terminalValue(state, root)
  const opponent = gameReducer(state, { type: 'turnEnded' })
  let score = evaluate(opponent, root.activeFactionId)
  for (const reply of tacticalCandidates(opponent)) {
    if (reply.state.phase !== 'playing') {
      const value = terminalValue(reply.state, root)
      if (!observe) return value
      observe(reply.state, reply.commands, value)
      score = Math.min(score, value)
      continue
    }
    const value = evaluate(reply.state, root.activeFactionId)
    observe?.(reply.state, reply.commands, value)
    score = Math.min(score, value)
  }
  return score
}

// Extend the best attack by each of the two most dangerous enemy units.
// A surviving unit has already acted, so only another unit can follow up.
export function replyRisk(state: GameState, root: GameState, evaluate: Evaluator) {
  const capitalId = root.sites.find((s) => s.capitalFor === root.activeFactionId)?.id
  const firstByUnit = new Map<string, { state: GameState; value: number; siege: boolean }>()
  const single = worstReply(state, root, evaluate, (after, commands, value) => {
    const action = commands.at(-1)!
    if (action.type !== 'unitAttacked' && action.type !== 'siteAttacked') return
    const old = firstByUnit.get(action.attackerId)
    if (!old || value < old.value) firstByUnit.set(action.attackerId, {
      state: after, value, siege: action.type === 'siteAttacked' && action.siteId === capitalId,
    })
  })
  let field = single, capital = single
  if (Number.isFinite(single)) {
    const firsts = [...firstByUnit.values()].sort((a, b) => a.value - b.value).slice(0, 2)
    for (const first of firsts) {
      for (const second of tacticalCandidates(first.state, undefined, true)) {
        if (second.state.phase !== 'playing') {
          if (terminalValue(second.state, root) === -Infinity) return { single, field, capital: -Infinity }
          continue
        }
        const value = evaluate(second.state, root.activeFactionId)
        const action = second.commands.at(-1)!
        if (first.siege || (action.type === 'siteAttacked' && action.siteId === capitalId)) capital = Math.min(capital, value)
        else field = Math.min(field, value)
      }
    }
  }
  return { single, field, capital }
}

function replyContext(root: GameState, single: Command[], double: Command[], capital: boolean) {
  const enemies = root.units.filter((u) => u.factionId !== root.activeFactionId && isMilitaryUnitType(u.type))
  const wounded = root.units.some((u) => u.factionId === root.activeFactionId && isMilitaryUnitType(u.type) &&
    u.hp <= u.maxHp / 2 && !isUnitGarrisonedInFortifiedSite(root, u) &&
    enemies.some((e) => getHexDistance(e.position, u.position) <= UNIT_STATS[e.type].range))
  const finish = [single, double].some((actions) => {
    const attack = actions.at(-1)
    if (attack?.type !== 'unitAttacked') return false
    return !actions.reduce(gameReducer, root).units.some((u) => u.id === attack.defenderId)
  })
  return [capital && 'capital', wounded && 'wounded', finish && 'finish'].filter(Boolean).join('+') || 'field'
}

function rankReplyRisks(leaves: Line[], root: GameState, evaluate: Evaluator, model: ReplyModel) {
  const ranked = leaves.map((line) => {
    const risk = replyRisk(line.state, root, evaluate)
    let value = risk.single
    if (Number.isFinite(value)) {
      const fieldPenalty = model.field ? model.field * (risk.field - value) : 0
      const capitalPenalty = model.capital ? model.capital * (risk.capital - value) : 0
      const extra = Math.min(fieldPenalty, capitalPenalty)
      value += extra
    }
    return { line, risk, value }
  })
  const original = ranked.reduce((a, b) => b.risk.single > a.risk.single ? b : a)
  ranked.sort((a, b) => b.value - a.value || b.risk.single - a.risk.single)
  const { single, field, capital } = original.risk
  const forcedCapture = Number.isFinite(single) && capital === -Infinity
  const double = ranked[0]
  if ((model.preference || evaluate.recordReplyFork) && double.line.first !== original.line.first) {
    const context = replyContext(root, original.line.first, double.line.first,
      capital < single || double.risk.capital < double.risk.single)
    const pref = model.preference
    const usedSingle = !forcedCapture && !!pref && (pref.gains[context] ?? 0) > pref.margin
    evaluate.recordReplyFork?.(root, { context, forcedCapture, single: original.line.first, double: double.line.first, usedSingle })
    if (usedSingle) ranked.unshift(...ranked.splice(ranked.indexOf(original), 1))
  }
  evaluate.recordReplyChoice?.(root.turn, Math.min(field, capital) < single, forcedCapture,
    original.line.first, ranked[0].line.first)
  return ranked.map((r) => r.line)
}

// The original plan comes first. Only the landing hex can vary.
export function attackRoutes(root: GameState, actions: readonly GameAction[]) {
  const attack = actions.at(-1)
  if (attack?.type !== 'unitAttacked') return []
  const start = root.units.find((u) => u.id === attack.attackerId)!.position
  const selected = positionKey(actions.find((a) => a.type === 'unitMoved')?.destination ?? start)
  const routes = []
  for (const option of tacticalCandidates(root, attack.attackerId)) {
    const last = option.commands.at(-1)!
    if (last.type !== 'unitAttacked' || last.defenderId !== attack.defenderId) continue
    const tile = option.commands.find((a) => a.type === 'unitMoved')?.destination ?? start
    routes.push({ ...option, tile, original: positionKey(tile) === selected })
  }
  return routes.sort((a, b) => Number(b.original) - Number(a.original))
}

type AttackRoute = ReturnType<typeof attackRoutes>[number]

export function describeRoute(root: GameState, route: AttackRoute, evaluate: Evaluator) {
  const attack = route.commands.at(-1)!
  if (attack.type !== 'unitAttacked') throw new Error('Expected a unit attack')
  const actor = root.activeFactionId
  const attacker = root.units.find((u) => u.id === attack.attackerId)!
  const shooters = new Set<string>()
  const targetAlive = route.state.units.some((u) => u.id === attack.defenderId)
  if (targetAlive && route.state.phase === 'playing') {
    for (const next of tacticalCandidates(route.state)) {
      const last = next.commands.at(-1)!
      if (last.type === 'unitAttacked' && last.defenderId === attack.defenderId) shooters.add(last.attackerId)
    }
  }
  const remainingHp = (s: GameState) => s.units.find((u) => u.id === attacker.id)?.hp ?? 0
  let minHp = remainingHp(route.state)
  const replyScore = worstReply(route.state, root, evaluate, (s) => { minHp = Math.min(minHp, remainingHp(s)) })
  const support = route.state.units.filter((u) => u.factionId === actor && u.id !== attacker.id &&
    isMilitaryUnitType(u.type) && getHexDistance(u.position, route.tile) <= UNIT_STATS[u.type].range).length
  const capital = root.sites.find((s) => s.capitalFor && s.capitalFor !== actor)
  return { features: [shooters.size, minHp / attacker.maxHp, support, capital ? getHexDistance(route.tile, capital.position) : 0],
    replyScore: Math.max(-50, Math.min(50, replyScore)) }
}

type RouteDescription = ReturnType<typeof describeRoute>

export function routeGain(baseline: RouteDescription, alternative: RouteDescription, model: Pick<RouteModel, 'weights' | 'scales'>) {
  return alternative.features.reduce((sum, x, i) =>
    sum + (x - baseline.features[i]) * model.weights[i] / model.scales[i], Math.min(0, alternative.replyScore - baseline.replyScore))
}

function chooseAttackRoute(root: GameState, commands: Command[], evaluate: Evaluator) {
  const model = evaluate.routes
  if (!model) return commands
  const routes = attackRoutes(root, commands)
  if (routes.length < 2 || !routes[0].original) return commands
  const baseline = describeRoute(root, routes[0], evaluate)
  let best = commands
  let bestGain = model.margin
  for (const route of routes.slice(1)) {
    const alternative = describeRoute(root, route, evaluate)
    const gain = routeGain(baseline, alternative, model)
    if (gain > bestGain) { bestGain = gain; best = route.commands }
  }
  evaluate.recordRouteChoice?.(best !== commands)
  return best
}

export const focusFeatures = ['bias', 'targetKilled', 'targetHpRemoved', 'attackersHpLost', 'weakestAttackerHp', 'replyLoss']

export function focusScore(features: number[], model: Pick<FocusModel, 'weights'>) {
  return Math.max(-1, Math.min(1, features.reduce((sum, x, i) => sum + x * model.weights[i], 0)))
}

export function focusMovement(root: GameState, attackerId: string, targetId: string, quiet: readonly GameAction[]) {
  const origin = root.units.find((u) => u.id === attackerId)!.position
  const targetTile = root.units.find((u) => u.id === targetId)!.position
  const move = quiet.find((a) => a.type === 'unitMoved')
  const destination = move?.destination ?? origin
  const change = getHexDistance(destination, targetTile) - getHexDistance(origin, targetTile)
  const movement: FocusOption['movement'] = !move ? 'wait' : change > 0 ? 'retreat' : change < 0 ? 'advance' : 'lateral'
  return { origin, destination, targetTile, movement }
}

// Consider a change only for the unit the parent actually moves or waits with.
// Generate the second attack on the board left by the first, including occupancy and counterattacks.
function chooseFocus(root: GameState, quiet: Command[], evaluate: Evaluator) {
  const last = quiet.at(-1)!
  if (last.type !== 'unitWaited' && last.type !== 'unitMoved') return quiet
  let best: { first: TacticalCandidate; second: TacticalCandidate; target: Unit; ally: Unit; killed: boolean; value: number } | undefined
  for (const first of tacticalCandidates(root, last.unitId, true)) {
    const attack = first.commands.at(-1)!
    if (attack.type !== 'unitAttacked' || first.state.phase !== 'playing' ||
        !first.state.units.some((u) => u.id === attack.defenderId)) continue
    const target = root.units.find((u) => u.id === attack.defenderId)!
    for (const second of tacticalCandidates(first.state, undefined, true)) {
      const follow = second.commands.at(-1)!
      if (follow.type !== 'unitAttacked' || follow.defenderId !== target.id || follow.attackerId === last.unitId) continue
      const killed = !second.state.units.some((u) => u.id === target.id)
      if (best?.killed && !killed) continue
      const value = evaluate(second.state, root.activeFactionId)
      if (!best || (killed && !best.killed) || value > best.value) {
        best = { first, second, target, ally: root.units.find((u) => u.id === follow.attackerId)!, killed, value }
      }
    }
  }
  if (!best) return quiet
  const end = best.second.state
  const attacker = root.units.find((u) => u.id === last.unitId)!
  const hp = (u: Unit) => (end.units.find((other) => other.id === u.id)?.hp ?? 0) / u.maxHp
  const risk = replyRisk(end, root, evaluate)
  const worst = Math.min(risk.single, risk.field, risk.capital)
  const features = [1, Number(best.killed), best.target.hp / best.target.maxHp - hp(best.target),
    attacker.hp / attacker.maxHp + best.ally.hp / best.ally.maxHp - hp(attacker) - hp(best.ally),
    Math.min(hp(attacker), hp(best.ally)), Math.min(4, Math.max(0, best.value - worst))]
  const geometry = focusMovement(root, attacker.id, best.target.id, quiet)
  const option: FocusOption = { ...geometry, first: best.first.commands, second: best.second.commands, quiet, features,
    target: best.target.id, attackers: [attacker.id, best.ally.id], capitalLost: worst === -Infinity }
  const model = evaluate.focus
  const eligible = geometry.movement === 'wait' || geometry.movement === 'retreat'
  const used = eligible && !option.capitalLost && !!model && focusScore(features, model) > model.margin
  evaluate.recordFocus?.(root, option, used)
  return used ? [...best.first.commands, ...best.second.commands] : quiet
}

export function tacticalCommands(state: GameState, evaluate: Evaluator, random?: () => number) {
  const first: Line[] = []
  for (const candidate of tacticalCandidates(state)) {
    if (candidate.state.phase !== 'playing') return candidate.commands
    keepBest(first, {
      state: candidate.state, first: candidate.commands,
      value: evaluate(candidate.state, state.activeFactionId),
    })
  }
  if (!first.length) return
  const leaves: Line[] = []
  for (const line of first) {
    keepBest(leaves, line)
    for (const candidate of tacticalCandidates(line.state)) {
      if (candidate.state.phase !== 'playing') return line.first
      keepBest(leaves, {
        state: candidate.state, first: line.first,
        value: evaluate(candidate.state, state.activeFactionId),
      })
    }
  }
  let ranked = leaves
  if (evaluate.replies) ranked = rankReplyRisks(leaves, state, evaluate, evaluate.replies)
  else {
    for (const leaf of leaves) leaf.value = worstReply(leaf.state, state, evaluate)
    leaves.sort((left, right) => right.value - left.value)
  }
  const index = random && random() < 0.15 ? Math.floor(random() * leaves.length) : 0
  const commands = chooseAttackRoute(state, ranked[index].first, evaluate)
  if (evaluate.recordFocus || (evaluate.focus && evaluate.focus.margin < 1)) return chooseFocus(state, commands, evaluate)
  return commands
}

export function planCommands(state: GameState, evaluate?: Evaluator, random?: () => number): AiDecision[] {
  if (state.phase !== 'playing') return []
  if (evaluate && state.gameMode === 'quick' && state.factionCount === 2) {
    const commands = tacticalCommands(state, evaluate, random)
    if (commands) return commands.map((action) => ({
      action,
      reason: action.type === 'unitAttacked' || action.type === 'siteAttacked' ? 'immediateAttack' : 'tacticalMove',
    }))
  }
  const fallback = chooseFactionDecision(state)
  return fallback ? [fallback] : []
}
