import { chooseFactionDecision, type AiDecision } from './ai'
import { getAttackableSites, getAttackableUnits } from './combat'
import { isFortifiedSite, isMilitaryUnitType, UNIT_STATS } from './gameCatalog'
import { getHexDistance } from './hex'
import { getReachablePositionCosts } from './movement'
import { applyReachableMove, gameReducer } from './reducer'
import { getSiteOccupiedPositions } from './siteFootprint'
import type { Evaluator } from './tacticalEvaluation'
import type { GameAction, GameState, Position, Unit } from './types'

type Command = Extract<GameAction, { type: 'unitSelected' | 'unitMoved' | 'unitAttacked' | 'siteAttacked' | 'unitWaited' }>
type Candidate = { state: GameState; commands: Command[] }
type Line = { state: GameState; first: Command[]; value: number }
const WIDTH = 8

function near(position: Position, cells: readonly Position[], radius: number) {
  return cells.some((cell) => getHexDistance(position, cell) <= radius)
}

function* actionsFrom(state: GameState, unit: Unit, prefix: Command[]): Generator<Candidate> {
  for (const target of getAttackableUnits(state, unit)) {
    const attack = { type: 'unitAttacked' as const, attackerId: unit.id, defenderId: target.id }
    yield { state: gameReducer(state, attack), commands: [...prefix, attack] }
  }
  for (const target of getAttackableSites(state, unit)) {
    const attack = { type: 'siteAttacked' as const, attackerId: unit.id, siteId: target.id }
    yield { state: gameReducer(state, attack), commands: [...prefix, attack] }
  }
}

function* candidates(state: GameState): Generator<Candidate> {
  const faction = state.activeFactionId
  const enemies = state.units.filter((unit) => unit.factionId !== faction)
  const targets = [
    ...enemies.map((unit) => unit.position),
    ...state.sites.filter((site) => site.ownerId !== faction && isFortifiedSite(site)).flatMap(getSiteOccupiedPositions),
  ]
  for (const unit of state.units) {
    if (unit.hasActed || unit.factionId !== faction || !isMilitaryUnitType(unit.type)) continue
    const range = UNIT_STATS[unit.type].range
    if (!near(unit.position, targets, unit.movementRemaining + range)) continue
    const select: Command = { type: 'unitSelected', unitId: unit.id }
    const prefix: Command[] = state.selectedUnitId === unit.id ? [] : [select]
    const selected = prefix.length ? gameReducer(state, select) : state
    const attacks = [...actionsFrom(selected, unit, prefix)]
    const retreats: Candidate[] = []
    const wait: Command = { type: 'unitWaited', unitId: unit.id }
    const reachable = [...getReachablePositionCosts(selected, unit)].map(([key, cost]) => {
      const [q, r] = key.split(',').map(Number)
      return { destination: { q, r }, cost }
    })
    if (!attacks.length && !reachable.some(({ destination, cost }) =>
      cost < unit.movementRemaining && near(destination, targets, range))) continue
    for (const { destination, cost } of reachable) {
      const move: Command = { type: 'unitMoved', unitId: unit.id, destination }
      const { game: moved } = applyReachableMove(selected, unit, destination, cost)
      const movingUnit = moved.units.find((candidate) => candidate.id === unit.id)!
      const moves = [...prefix, move]
      if (near(destination, targets, range) && !movingUnit.hasActed) {
        attacks.push(...actionsFrom(moved, movingUnit, moves))
      }
      if (movingUnit.hasActed) retreats.push({ state: moved, commands: moves })
      else retreats.push({ state: gameReducer(moved, wait), commands: [...moves, wait] })
    }
    // Outside an engagement the baseline policy handles strategic movement.
    if (!attacks.length) continue
    yield* attacks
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

function worstReply(state: GameState, root: GameState, evaluate: Evaluator) {
  if (state.phase !== 'playing') return terminalValue(state, root)
  const opponent = gameReducer(state, { type: 'turnEnded' })
  let score = evaluate(opponent, root.activeFactionId)
  for (const reply of candidates(opponent)) {
    if (reply.state.phase !== 'playing') return terminalValue(reply.state, root)
    score = Math.min(score, evaluate(reply.state, root.activeFactionId))
  }
  return score
}

export function tacticalCommands(state: GameState, evaluate: Evaluator, random?: () => number) {
  const first: Line[] = []
  for (const candidate of candidates(state)) {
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
    for (const candidate of candidates(line.state)) {
      if (candidate.state.phase !== 'playing') return line.first
      keepBest(leaves, {
        state: candidate.state, first: line.first,
        value: evaluate(candidate.state, state.activeFactionId),
      })
    }
  }
  for (const leaf of leaves) leaf.value = worstReply(leaf.state, state, evaluate)
  leaves.sort((left, right) => right.value - left.value)
  const index = random && random() < 0.15 ? Math.floor(random() * leaves.length) : 0
  return leaves[index].first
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
