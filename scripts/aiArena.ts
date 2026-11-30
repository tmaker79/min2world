import { BOARD_SIZE_PRESETS } from '../src/game/hex'
import { createInitialGameState } from '../src/game/initialState'
import { gameReducer } from '../src/game/reducer'
import { decideCommands, type Policy } from '../src/game/tacticalSearch'
import { planCommands } from '../src/game/tacticalPlanner'
import { learnedEvaluation, materialEvaluation, positionFeatures, type Evaluator, type ValueModel } from '../src/game/tacticalEvaluation'
import previousModel from '../src/game/quickAiModel.json'
import incumbentModel from '../src/game/quickAiPairedModel.json'
import type { AiDecision } from '../src/game/ai'
import type { GameState } from '../src/game/types'

type Player = Policy | 'previous' | 'incumbent' | 'candidate'
type Players = [Player, Player]
type Observer = (state: GameState, decisions: AiDecision[], step: number) => void
const previous = learnedEvaluation(previousModel)
const incumbent = learnedEvaluation(incumbentModel)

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
  if (player === 'learned') return decideCommands(state, player, random)
  if (!candidate) throw new Error('Missing candidate checkpoint')
  return planCommands(state, candidate, random)
}

function apply(state: GameState, decisions: AiDecision[], selections = new Set<string>()) {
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
    state = next
  }
  return state
}

function play(state: GameState, players: Players, observe?: Observer, random?: () => number, candidate?: Evaluator) {
  let steps = 0
  const selections = new Set<string>()
  while (state.phase === 'playing' && state.turn <= 100) {
    const side = state.activeFactionId === state.humanFactionId ? 0 : 1
    const decisions = choose(state, players[side], random, candidate)
    observe?.(state, decisions, steps)
    state = apply(state, decisions, selections)
    steps += decisions.length
    if (steps > 50000) throw new Error(`Action limit on ${state.mapSeed}`)
  }
  return { rounds: Math.min(state.turn, 100), steps,
    score: state.phase === 'playing' ? 0.5 : Number(state.phase === 'victory') }
}

export function match(seed: string, players: Players, training = false, gameIndex = 0, model?: ValueModel) {
  const positions: number[][] = []
  const record: Observer = (state, decisions) => {
    if (decisions.some(({ action }) => action.type === 'turnEnded')) positions.push(positionFeatures(state, 'f1'))
  }
  const initial = opening(seed)
  const result = play(initial, players, training ? record : undefined,
    training ? seededRandom(seed, gameIndex) : undefined, model && learnedEvaluation(model))
  return { seed, players, firstFaction: initial.activeFactionId, positions, ...result }
}

type Scene = { root: GameState; step: number; search: AiDecision[]; previous: AiDecision[] }

export function disagreements(seed: string, players: Players, gameIndex: number) {
  const sample = seededRandom(seed, gameIndex)
  const scenes: Array<Scene | undefined> = []
  const seen = [0, 0, 0]
  // One uniform sample among actual disagreements in each phase of this game.
  play(opening(seed), players, (state, decisions, step) => {
    const player = players[state.activeFactionId === state.humanFactionId ? 0 : 1]
    const search = player === 'search' ? decisions : choose(state, 'search')
    const old = player === 'previous' ? decisions : choose(state, 'previous')
    const actions = (plan: AiDecision[]) => plan.map(({ action }) => action).filter((a) => a.type !== 'unitSelected')
    if (JSON.stringify(actions(search)) === JSON.stringify(actions(old))) return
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
      const score = (policy: Policy) => {
        const humanScore = play(after, [policy, policy]).score
        return actor === root.humanFactionId ? humanScore : 1 - humanScore
      }
      return {
        actions: decisions.map(({ action }) => action).filter((action) => action.type !== 'unitSelected'),
        features: positionFeatures(after, actor, true),
        material: materialEvaluation(after, actor),
        baselineFinish: score('baseline'), searchFinish: score('search'),
      }
    }
    return [{ seed, players, turn: root.turn, step, actor, search: branch(scene.search), previous: branch(scene.previous) }]
  })
  return { seed, players, seen: seen.reduce((a, b) => a + b, 0), rows }
}
