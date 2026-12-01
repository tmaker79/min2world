import { BOARD_SIZE_PRESETS, getHexDistance } from '../src/game/hex'
import { isMilitaryUnitType, UNIT_STATS } from '../src/game/gameCatalog'
import { sequenceScene, snapshot, updateSurvivors } from './aiSequences'
import { traceRoute } from './aiRoutes'
import { traceMovement } from './aiMovement'
import { createInitialGameState } from '../src/game/initialState'
import { gameReducer } from '../src/game/reducer'
import { decideCommands, type Policy } from '../src/game/tacticalSearch'
import { attackRoutes, describeRoute, planCommands } from '../src/game/tacticalPlanner'
import { exposureFeatures, learnedEvaluation, materialEvaluation, positionFeatures, type Evaluator, type FocusOption, type ReplyFork, type ValueModel } from '../src/game/tacticalEvaluation'
import previousModel from '../src/game/quickAiModel.json'
import incumbentModel from '../src/game/quickAiPairedModel.json'
import balancedModel from '../src/game/quickAiBalancedModel.json'
import sequenceModel from '../src/game/quickAiSequenceModel.json'
import routeModel from '../src/game/quickAiRouteModel.json'
import replyModel from '../src/game/quickAiReplyModel.json'
import preferenceModel from '../src/game/quickAiPreferenceModel.json'
import type { AiDecision } from '../src/game/ai'
import type { GameAction, GameState } from '../src/game/types'

type Player = Policy | 'previous' | 'incumbent' | 'v3' | 'v5' | 'v6' | 'v7' | 'v8' | 'candidate'
type Players = [Player, Player]
type Observer = (state: GameState, decisions: AiDecision[], step: number) => void
type ActionObserver = (before: GameState, action: GameAction, after: GameState) => void
const previous = learnedEvaluation(previousModel)
const incumbent = learnedEvaluation(incumbentModel)
const v3 = learnedEvaluation(balancedModel)
const v5 = learnedEvaluation(sequenceModel)
const v6 = learnedEvaluation(routeModel)
const v7 = learnedEvaluation(replyModel)
const v8 = learnedEvaluation(preferenceModel)
export { balancedModel as v3Checkpoint, sequenceModel as v5Checkpoint, replyModel as v7Checkpoint, preferenceModel as v8Checkpoint }
export { focusFeatures, focusScore, routeGain } from '../src/game/tacticalPlanner'

function opening(seed: string) {
  return createInitialGameState(seed, {
    boardSize: BOARD_SIZE_PRESETS.tiny, gameMode: 'quick', difficulty: 'normal',
    mapType: 'balanced', humanFactionId: 'f1', factionCount: 2,
  })
}

function seededRandom(seed: string, index: number) {
  let rng = [...seed].reduce((n, c) => Math.imul(n, 31) + c.charCodeAt(0) | 0, index + 1)
  return () => {
    rng = (Math.imul(1664525, rng) + 1013904223) >>> 0
    return rng / 4294967296
  }
}

function choose(state: GameState, player: Player, random?: () => number, candidate?: Evaluator) {
  if (player === 'baseline') return planCommands(state)
  if (player === 'search') return planCommands(state, materialEvaluation, random)
  if (player === 'previous') return planCommands(state, previous, random)
  if (player === 'incumbent') return planCommands(state, incumbent, random)
  if (player === 'v3') return planCommands(state, v3, random)
  if (player === 'v5') return planCommands(state, v5, random)
  if (player === 'v6') return planCommands(state, v6, random)
  if (player === 'v7') return planCommands(state, v7, random)
  if (player === 'v8') return planCommands(state, v8, random)
  if (player === 'learned') return decideCommands(state, player, random)
  if (!candidate) throw new Error('Missing candidate checkpoint')
  return planCommands(state, candidate, random)
}

function apply(state: GameState, decisions: AiDecision[], selections = new Set<string>(), observe?: ActionObserver) {
  if (!decisions.length) throw new Error(`No decision on ${state.mapSeed} round ${state.turn}`)
  for (const { action } of decisions) {
    if (action.type === 'unitSelected') {
      if (selections.has(action.unitId)) throw new Error(`Selection cycle on ${state.mapSeed} round ${state.turn}`)
      selections.add(action.unitId)
    } else {
      selections.clear()
    }
    const next = gameReducer(state, action)
    if (next === state) throw new Error(`Stalled on ${state.mapSeed} round ${state.turn}: ${action.type}`)
    observe?.(state, action, next)
    state = next
  }
  return state
}

function play(state: GameState, players: Players, observe?: Observer, random?: () => number, candidate?: Evaluator, afterAction?: ActionObserver) {
  let steps = 0
  const selections = new Set<string>()
  while (state.phase === 'playing' && state.turn <= 100) {
    const side = state.activeFactionId === state.humanFactionId ? 0 : 1
    const decisions = choose(state, players[side], random, candidate)
    observe?.(state, decisions, steps)
    state = apply(state, decisions, selections, afterAction)
    steps += decisions.length
    if (steps > 50000) throw new Error(`Action limit on ${state.mapSeed}`)
  }
  return { rounds: Math.min(state.turn, 100), steps,
    score: state.phase === 'playing' ? 0.5 : Number(state.phase === 'victory') }
}

export function routeGame(seed: string, players: Players, gameIndex: number) {
  const random = seededRandom(seed, gameIndex)
  type Fork = { root: GameState; step: number; routes: ReturnType<typeof attackRoutes> }
  const samples: Array<Fork | undefined> = []
  const seen = [0, 0, 0]
  const actual = play(opening(seed), players, (root, decisions, step) => {
    const seat = Number(root.activeFactionId !== root.humanFactionId)
    if (players[seat] !== 'v5' || decisions.at(-1)?.action.type !== 'unitAttacked') return
    const routes = attackRoutes(root, decisions.map((d) => d.action))
    if (routes.length < 2 || !routes[0].original) return
    const phase = root.turn <= 12 ? 0 : root.turn <= 35 ? 1 : 2
    if (random() < 1 / ++seen[phase]) samples[phase] = { root, step, routes }
  })
  const rows = samples.flatMap((scene) => {
    if (!scene) return []
    const { root, step, routes } = scene
    const actor = root.activeFactionId
    const attack = routes[0].commands.at(-1)!
    if (attack.type !== 'unitAttacked') throw new Error('Missing route attack')
    // Keep the actual choice and uniformly sample up to two other hexes.
    const pool = routes.slice(1)
    const chosen = [routes[0]]
    while (pool.length && chosen.length < 3) chosen.push(...pool.splice(Math.floor(random() * pool.length), 1))
    const branches = chosen.map((route) => {
      const trace = traceRoute(root, route.state, attack.attackerId, attack.defenderId)
      const result = play(route.state, players, trace.observeOpportunity, undefined, undefined, trace.observeAction)
      if (route.original && (actual.score !== result.score || actual.rounds !== result.rounds)) {
        throw new Error(`Original route did not reproduce ${seed} at ${step}`)
      }
      return { tile: route.tile, original: route.original, ...describeRoute(root, route, v5),
        immediate: snapshot(root, route.state), cycles: trace.windows(), rounds: result.rounds,
        score: actor === root.humanFactionId ? result.score : 1 - result.score }
    })
    return [{ seed, players, actor, turn: root.turn, step, attackerId: attack.attackerId, targetId: attack.defenderId,
      unitIds: root.units.map((u) => u.id), factions: root.factionOrder, initial: snapshot(root, root), branches }]
  })
  return { seed, players, rows, seen: seen.reduce((sum, n) => sum + n, 0) }
}

export function preferenceGame(seed: string, players: Players, gameIndex: number) {
  const random = seededRandom(seed, gameIndex)
  const parent = learnedEvaluation(replyModel)
  // Observe the v7 seat without changing its decisions in the source game.
  const observed: Players = [players[0] === 'v7' ? 'candidate' : players[0], players[1] === 'v7' ? 'candidate' : players[1]]
  const seen: Record<string, number> = {}
  const samples = new Map<string, { root: GameState; fork: ReplyFork; step: number }>()
  let pending: ReplyFork | undefined
  parent.recordReplyFork = (_, fork) => { pending = fork }
  const initial = opening(seed)
  const result = play(initial, observed, (root, _, step) => {
    if (!pending) return
    const key = pending.forcedCapture ? 'forcedCapture' : pending.context
    seen[key] = (seen[key] ?? 0) + 1
    if (random() < 1 / seen[key]) samples.set(key, { root, fork: pending, step })
    pending = undefined
  }, undefined, parent)
  const scenes = [...samples.values()].map(({ root, fork, step }) => {
    function branch(policy: 'v3' | 'v7', actions: readonly GameAction[]) {
      const decisions = choose(root, policy)
      if (JSON.stringify(decisions.map((d) => d.action)) !== JSON.stringify(actions)) {
        throw new Error(`Fork disagrees with ${policy} on ${seed} at ${step}`)
      }
      const after = apply(root, decisions)
      function continuation(player: Player) {
        const { score, rounds } = play(after, [player, player])
        return { score: root.activeFactionId === root.humanFactionId ? score : 1 - score, rounds }
      }
      return { actions, v3: continuation('v3'), v7: continuation('v7') }
    }
    return { turn: root.turn, step, actor: root.activeFactionId, context: fork.context, forcedCapture: fork.forcedCapture,
      single: branch('v3', fork.single), double: branch('v7', fork.double) }
  })
  return { seed, players, firstFaction: initial.activeFactionId, rounds: result.rounds, blueScore: result.score, seen, scenes }
}

function replayFocus(root: GameState, option: FocusOption, actions: readonly GameAction[], policy: 'v3' | 'v8') {
  const actor = root.activeFactionId
  const original = new Set([...option.attackers, option.target])
  function snapshotHp(state: GameState) {
    const hp = (id: string) => original.has(id) ? state.units.find((u) => u.id === id)?.hp ?? 0 : 0
    return { attackers: option.attackers.map(hp), target: hp(option.target), capital: state.sites.find((s) => s.capitalFor === actor)?.hp ?? 0 }
  }
  const decisions = actions.map((action): AiDecision => ({ action, reason: 'tacticalMove' }))
  const start = apply(root, decisions, undefined, (before, _, after) => updateSurvivors(original, before, after))
  const immediate = snapshotHp(start)
  let ownEnd: ReturnType<typeof snapshotHp> | undefined, replyEnd: ReturnType<typeof snapshotHp> | undefined
  let last = start
  const result = play(start, [policy, policy], undefined, undefined, undefined, (before, action, after) => {
    if (replyEnd) return
    if (action.type === 'turnEnded') {
      if (before.activeFactionId === actor) ownEnd = snapshotHp(before)
      else replyEnd = snapshotHp(before)
    }
    updateSurvivors(original, before, after)
    last = after
  })
  return { score: actor === root.humanFactionId ? result.score : 1 - result.score, rounds: result.rounds, immediate,
    ownEnd: ownEnd ?? snapshotHp(last), ownComplete: !!ownEnd, replyEnd: replyEnd ?? snapshotHp(last), replyComplete: !!replyEnd }
}

export function focusGame(seed: string, players: Players, gameIndex: number) {
  const initial = opening(seed)
  const random = seededRandom(seed, gameIndex)
  const parent = learnedEvaluation(preferenceModel)
  const observed: Players = [players[0] === 'v8' ? 'candidate' : players[0], players[1] === 'v8' ? 'candidate' : players[1]]
  const samples = new Map<number, { root: GameState; option: FocusOption; step: number }>()
  const seen = [0, 0, 0]
  let pending: FocusOption | undefined
  parent.recordFocus = (_, option) => { pending = option }
  const result = play(initial, observed, (root, _, step) => {
    if (!pending) return
    const phase = root.turn <= 12 ? 0 : root.turn <= 35 ? 1 : 2
    if (random() < 1 / ++seen[phase]) samples.set(phase, { root, option: pending, step })
    pending = undefined
  }, undefined, parent)
  const scenes = [...samples.values()].map(({ root, option, step }) => {
    if (JSON.stringify(choose(root, 'v8').map((d) => d.action)) !== JSON.stringify(option.quiet)) {
      throw new Error(`Parent choice changed on ${seed} at ${step}`)
    }
    const branch = (actions: readonly GameAction[]) => ({
      v3: replayFocus(root, option, actions, 'v3'), v8: replayFocus(root, option, actions, 'v8'),
    })
    return { turn: root.turn, step, actor: root.activeFactionId, ...option, outcomes: {
      quiet: branch(option.quiet), first: branch(option.first), pair: branch([...option.first, ...option.second]),
    } }
  })
  return { seed, players, firstFaction: initial.activeFactionId, rounds: result.rounds, blueScore: result.score, seen, scenes }
}

export function match(seed: string, players: Players, training = false, gameIndex = 0, model?: ValueModel, monitorMovement = false) {
  const positions: number[][] = []
  const record: Observer = (state, decisions) => {
    if (decisions.some(({ action }) => action.type === 'turnEnded')) positions.push(positionFeatures(state, 'f1'))
  }
  const initial = opening(seed)
  const evaluate = model && learnedEvaluation(model)
  const movement = monitorMovement ? traceMovement(initial) : undefined
  const focus = { opportunities: 0, eligible: 0, protected: 0, used: 0, kills: 0, usedWait: 0, usedRetreat: 0 }
  let firstFocus: { turn: number; option: FocusOption } | undefined
  if (evaluate?.focus) evaluate.recordFocus = (state, option, used) => {
    focus.opportunities++
    const eligible = option.movement === 'wait' || option.movement === 'retreat'
    focus.eligible += Number(eligible)
    focus.protected += Number(eligible && option.capitalLost)
    if (!used) return
    focus.used++
    if (option.movement === 'wait') focus.usedWait++
    if (option.movement === 'retreat') focus.usedRetreat++
    focus.kills += option.features[1]
    firstFocus ??= { turn: state.turn, option }
  }
  const byContext: Record<string, { seen: number; switches: number }> = {}
  const preferences = { disagreements: 0, protected: 0, switches: 0, byContext }
  let firstPreferenceSwitch: { turn: number; context: string; single: readonly GameAction[]; double: readonly GameAction[] } | undefined
  if (evaluate?.replies?.preference) evaluate.recordReplyFork = (state, fork) => {
    preferences.disagreements++
    preferences.protected += Number(fork.forcedCapture)
    preferences.switches += Number(fork.usedSingle)
    const bucket = byContext[fork.context] ??= { seen: 0, switches: 0 }
    bucket.seen++
    bucket.switches += Number(fork.usedSingle)
    if (fork.usedSingle) firstPreferenceSwitch ??= { turn: state.turn, context: fork.context, single: fork.single, double: fork.double }
  }
  const routeChoices = { opportunities: 0, switches: 0 }
  if (evaluate?.routes) evaluate.recordRouteChoice = (changed) => {
    routeChoices.opportunities++
    routeChoices.switches += Number(changed)
  }
  const replyChoices = { decisions: 0, atRisk: 0, captures: 0, switches: 0 }
  let firstSwitch: { turn: number; original: readonly GameAction[]; chosen: readonly GameAction[] } | undefined
  if (evaluate?.replies) evaluate.recordReplyChoice = (turn, atRisk, capture, original, chosen) => {
    replyChoices.decisions++
    replyChoices.atRisk += Number(atRisk)
    replyChoices.captures += Number(capture)
    if (original !== chosen && JSON.stringify(original) !== JSON.stringify(chosen)) {
      replyChoices.switches++
      firstSwitch ??= { turn, original, chosen }
    }
  }
  const result = play(initial, players, training ? record : undefined,
    training ? seededRandom(seed, gameIndex) : undefined, evaluate, movement?.observe)
  return { seed, players, firstFaction: initial.activeFactionId, positions, ...result, routeChoices: evaluate?.routes ? routeChoices : undefined,
    replyChoices: evaluate?.replies ? { ...replyChoices, firstSwitch } : undefined,
    preferences: evaluate?.replies?.preference ? { ...preferences, ...(firstPreferenceSwitch && { firstSwitch: firstPreferenceSwitch }) } : undefined,
    movement: movement?.sides, focus: evaluate?.focus ? { ...focus, firstFocus } : undefined }
}

type Scene = { root: GameState; step: number; search: AiDecision[]; previous: AiDecision[] }

function gameActions(decisions: AiDecision[]) {
  return decisions.map(({ action }) => action).filter((action) => action.type !== 'unitSelected')
}

export function disagreements(seed: string, players: Players, gameIndex: number, combat = false) {
  const reference = combat ? 'v3' : 'previous'
  const sample = seededRandom(seed, gameIndex)
  const scenes: Array<Scene | undefined> = []
  const seen = [0, 0, 0]
  // One uniform sample among actual disagreements in each phase of this game.
  play(opening(seed), players, (state, decisions, step) => {
    const player = players[state.activeFactionId === state.humanFactionId ? 0 : 1]
    const search = player === 'search' ? decisions : choose(state, 'search')
    const old = player === reference ? decisions : choose(state, reference)
    if (JSON.stringify(gameActions(search)) === JSON.stringify(gameActions(old))) return
    const phase = state.turn <= 12 ? 0 : state.turn <= 35 ? 1 : 2
    seen[phase]++
    if (sample() < 1 / seen[phase]) scenes[phase] = { root: state, step, search, previous: old }
  })

  const rows = scenes.flatMap((scene) => {
    if (!scene) return []
    const { root, step } = scene
    const actor = root.activeFactionId
    function branch(decisions: AiDecision[]) {
      const after = apply(root, decisions)
      const score = (policy: Player) => {
        const humanScore = play(after, [policy, policy]).score
        return actor === root.humanFactionId ? humanScore : 1 - humanScore
      }
      const actions = gameActions(decisions)
      if (combat) return {
        actions, features: exposureFeatures(after, actor), baseScore: v3(after, actor),
        v3Finish: score('v3'), searchFinish: score('search'),
      }
      return {
        actions,
        features: positionFeatures(after, actor, true),
        material: materialEvaluation(after, actor),
        baselineFinish: score('baseline'), searchFinish: score('search'),
      }
    }
    return [{ seed, players, turn: root.turn, step, actor, search: branch(scene.search), [reference]: branch(scene.previous) }]
  })
  return { seed, players, seen: seen.reduce((a, b) => a + b, 0), rows }
}

export function sequenceGame(seed: string, players: Players, gameIndex: number) {
  const random = seededRandom(seed, gameIndex)
  const samples: { root: GameState; step: number }[][] = [[], [], []]
  const seen = [0, 0, 0]
  let lastTurn = ''
  play(opening(seed), players, (root, decisions, step) => {
    const turn = root.turn + root.activeFactionId
    if (turn === lastTurn || !decisions.some((d) => d.reason === 'tacticalMove' || d.action.type === 'unitAttacked')) return
    const ready = root.units.filter((u) => u.factionId === root.activeFactionId && !u.hasActed && isMilitaryUnitType(u.type))
    if (!root.units.some((target) => target.factionId !== root.activeFactionId && ready.filter((u) =>
      getHexDistance(u.position, target.position) <= u.movementRemaining + UNIT_STATS[u.type].range).length >= 2)) return
    lastTurn = turn
    const phase = root.turn <= 12 ? 0 : root.turn <= 35 ? 1 : 2
    const count = ++seen[phase]
    const slot = count <= 6 ? count - 1 : Math.floor(random() * count)
    if (slot < 6) samples[phase][slot] = { root, step }
  })
  const rows = samples.flat().flatMap(({ root, step }) => {
    const scene = sequenceScene(root, v3, random)
    return scene ? [{ seed, players, step, ...scene }] : []
  })
  return { seed, players, rows }
}
