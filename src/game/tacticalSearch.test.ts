import { describe, expect, it } from 'vitest'
import { createInitialGameState } from './initialState'
import { BOARD_SIZE_PRESETS, positionKey } from './hex'
import { gameReducer } from './reducer'
import { sequenceScene } from '../../scripts/aiSequences'
import { traceRoute } from '../../scripts/aiRoutes'
import { UNIT_STATS } from './gameCatalog'
import { chooseAiDecision, chooseFactionDecision } from './ai'
import { decideCommands } from './tacticalSearch'
import { attackRoutes, describeRoute, planCommands, replyRisk, routeGain, tacticalCandidates } from './tacticalPlanner'
import { exchangeFeatures, exposureFeatures, learnedEvaluation, materialEvaluation, positionFeatures } from './tacticalEvaluation'
import model from './quickAiModel.json'
import pairedModel from './quickAiBalancedModel.json'
import combatModel from './quickAiCombatModel.json'
import sequenceModel from './quickAiSequenceModel.json'
import routeModel from './quickAiRouteModel.json'
import replyModel from './quickAiReplyModel.json'
import preferenceModel from './quickAiPreferenceModel.json'
import focusModel from './quickAiFocusModel.json'
import type { FactionId, GameState, GameAction, Site, Unit, UnitType } from './types'

function unit(id: string, type: UnitType, factionId: FactionId, q: number, r: number, hp = 100): Unit {
  return { id, type, factionId, name: id, position: { q, r }, hp, maxHp: 100, hasActed: false, movementRemaining: UNIT_STATS[type].movement }
}

function battle(units: Unit[]): GameState {
  const state = createInitialGameState('tactical-fixture', {
    gameMode: 'quick', boardSize: BOARD_SIZE_PRESETS.tiny, humanFactionId: 'f1', difficulty: 'normal',
  })
  const sites: Site[] = ['f1', 'f2'].map((id, i) => ({
    id, ownerId: id as FactionId, capitalFor: id as FactionId, kind: 'stronghold', name: id,
    position: { q: i ? 6 : -6, r: 0 }, hp: 100, maxHp: 100, buildings: [],
  }))
  return { ...state, activeFactionId: 'f1', units, sites, tiles: state.tiles.map((tile) => ({ ...tile, terrain: 'plain', siteId: undefined })) }
}

type TacticalPolicy = 'search' | 'learned' | 'v4' | 'v5' | 'v6' | 'v7' | 'v8' | 'v9'
const candidateModes: Record<string, TacticalPolicy[]> = { 'candidate-v4': ['v4'], 'candidate-v5': ['v5'], 'candidate-v6': ['v6'], 'candidate-v7': ['v7'], 'candidate-v8': ['v8'], 'candidate-v9': ['v9'] }
const tacticalPolicies = candidateModes[import.meta.env.MODE] ?? ['search', 'learned']
const evaluateV4 = learnedEvaluation(combatModel)
const evaluateV5 = learnedEvaluation(sequenceModel)
const evaluateV6 = learnedEvaluation(routeModel)
const evaluateV7 = learnedEvaluation(replyModel)
const candidateEvaluators = { v4: evaluateV4, v5: evaluateV5, v6: evaluateV6, v7: evaluateV7, v8: learnedEvaluation(preferenceModel), v9: learnedEvaluation(focusModel) }

function play(state: GameState, policy: TacticalPolicy) {
  const actions = policy === 'search' || policy === 'learned'
    ? decideCommands(state, policy)
    : planCommands(state, candidateEvaluators[policy])
  for (const { action } of actions) {
    const next = gameReducer(state, action)
    expect(next).not.toBe(state)
    state = next
  }
  return state
}

describe('quick battle tactical search', () => {
  it('can replace a wait with two legal attacks in the same turn, including the finishing move', () => {
    const state = battle([unit('spear', 'spearman', 'f1', -3, -2, 85), unit('rider', 'cavalry', 'f1', -2, -2, 48),
      unit('target', 'infantry', 'f2', -4, -1, 44)])
    state.sites[0].hp = 32
    const parent = planCommands(state, candidateEvaluators.v8)
    expect(parent.at(-1)?.action).toEqual({ type: 'unitWaited', unitId: 'spear' })
    const model = { ...preferenceModel, focus: { weights: [0, 1, 0, 0, 0, 0], margin: 0 } }
    const commands = planCommands(state, learnedEvaluation(model))
    const attacks = commands.map((d) => d.action).filter((a) => a.type === 'unitAttacked')
    expect(attacks.map((a) => [a.attackerId, a.defenderId])).toEqual([['spear', 'target'], ['rider', 'target']])
    const end = commands.reduce((s, d) => {
      const next = gameReducer(s, d.action)
      expect(next).not.toBe(s)
      return next
    }, state)
    expect(end.turn).toBe(state.turn)
    expect(end.units.map((u) => u.id)).toEqual(['spear', 'rider'])
    expect(planCommands(state, learnedEvaluation({ ...model, focus: { ...model.focus, margin: 1 } }))).toEqual(parent)
  })

  it('preserves a non-attacking advance even when the pair gets a positive score', () => {
    const state = battle([unit('front', 'infantry', 'f1', 2, 1, 87), unit('ally', 'cavalry', 'f1', -1, -1, 31),
      unit('target', 'infantry', 'f2', 1, 0, 97)])
    const evaluate = learnedEvaluation({ ...preferenceModel, focus: { weights: [1, 0, 0, 0, 0, 0], margin: 0 } })
    const observed: string[] = []
    evaluate.recordFocus = (_, option, used) => { if (!used && !option.capitalLost) observed.push(option.movement) }
    expect(planCommands(state, evaluate)).toEqual(planCommands(state, candidateEvaluators.v8))
    expect(observed).toEqual(['advance'])
  })

  it('keeps the parent decision when a double attack would leave a known capital capture', () => {
    const state = battle([unit('rider', 'cavalry', 'f1', -4, 2, 57), unit('ally', 'spearman', 'f1', -3, -2, 28),
      unit('enemyRider', 'cavalry', 'f2', -3, 0, 67), unit('target', 'spearman', 'f2', -3, -1, 63)])
    state.sites[0].hp = 32
    const evaluate = learnedEvaluation({ ...preferenceModel, focus: { weights: [1, 0, 0, 0, 0, 0], margin: 0 } })
    const observed: boolean[] = []
    evaluate.recordFocus = (_, option, used) => { observed.push(option.capitalLost && !used) }
    expect(planCommands(state, evaluate)).toEqual(planCommands(state, candidateEvaluators.v8))
    expect(observed).toEqual([true])
  })

  it('detects a second field attack only when a different opponent can act', () => {
    const state = battle([unit('prey', 'infantry', 'f1', 0, 0, 45),
      unit('a', 'archer', 'f2', 2, 0), unit('b', 'archer', 'f2', 0, 2)])
    const evaluate = learnedEvaluation(pairedModel)
    const two = replyRisk(state, state, evaluate)
    expect(two.field).toBeLessThan(two.single)
    expect(two.capital).toBe(two.single)
    const alone = { ...state, units: state.units.slice(0, -1) }
    const one = replyRisk(alone, alone, evaluate)
    expect(one.field).toBe(one.single)
    const enemy = gameReducer(state, { type: 'turnEnded' })
    const attacks = [...tacticalCandidates(enemy)].filter(({ commands }) =>
      ['unitAttacked', 'siteAttacked'].includes(commands.at(-1)!.type))
    expect([...tacticalCandidates(enemy, undefined, true)].map((c) => c.commands)).toEqual(attacks.map((c) => c.commands))
  })

  it('keeps the kill while preventing a cavalry and infantry capital capture on the reply', () => {
    const state = battle([unit('defender', 'archer', 'f1', -4, 1), unit('enemyBow', 'archer', 'f2', -4, 0, 15),
      unit('enemyMelee', 'infantry', 'f2', -5, 0), unit('rider', 'cavalry', 'f2', -2, -1, 10)])
    state.sites[0].hp = 36
    const v3 = learnedEvaluation(pairedModel)
    const playDefense = (evaluate: typeof v3) => planCommands(state, evaluate).reduce((s, d) => gameReducer(s, d.action), state)
    function canCaptureWithTwo(defense: GameState) {
      const enemy = gameReducer(defense, { type: 'turnEnded' })
      for (const first of tacticalCandidates(enemy, undefined, true)) {
        if (first.state.phase === 'defeat') return true
        for (const second of tacticalCandidates(first.state, undefined, true)) {
          if (second.state.phase === 'defeat') return true
        }
      }
      return false
    }
    const original = playDefense(v3)
    const revised = playDefense(evaluateV7)
    expect(original.units.some((u) => u.id === 'enemyBow')).toBe(false)
    expect(revised.units.some((u) => u.id === 'enemyBow')).toBe(false)
    expect(Number.isFinite(replyRisk(original, state, v3).single)).toBe(true)
    expect(canCaptureWithTwo(original)).toBe(true)
    expect(canCaptureWithTwo(revised)).toBe(false)
    expect(playDefense(candidateEvaluators.v8)).toEqual(revised)
    const override = learnedEvaluation({ ...replyModel, replies: { ...replyModel.replies, preference: { gains: {}, margin: -1 } } })
    const forks: boolean[] = []
    override.recordReplyFork = (_, fork) => { forks.push(fork.forcedCapture && !fork.usedSingle) }
    expect(playDefense(override)).toEqual(revised)
    expect(forks).toEqual([true])
  })

  it('distinguishes available and executed follow-ups and stops after two opposing replies', () => {
    const root = battle([unit('bow', 'archer', 'f1', 0, 0), unit('ally', 'infantry', 'f1', 1, 0),
      unit('target', 'infantry', 'f2', 2, 0)])
    const shot = { type: 'unitAttacked' as const, attackerId: 'bow', defenderId: 'target' }
    let state = attackRoutes(root, [shot])[0].state
    const trace = traceRoute(root, state, 'bow', 'target')
    const act = (action: GameAction) => {
      trace.observeOpportunity(state)
      const next = gameReducer(state, action)
      expect(next).not.toBe(state)
      trace.observeAction(state, action, next)
      state = next
    }
    const end = { type: 'turnEnded' as const }
    act(end)
    act(end)
    expect(trace.windows()).toMatchObject([{ complete: true, possible: true, followups: 0 }])
    const follow = { ...shot, attackerId: 'ally' }
    for (const cmd of attackRoutes(state, [follow])[0].commands) act(cmd)
    expect(trace.windows()[1]).toMatchObject({ complete: false, possible: true, followups: 1 })
    act(end)
    act(end)
    act(end)
    expect(trace.windows()).toHaveLength(2)
    expect(trace.windows()[1]).toMatchObject({ complete: true, possible: true, followups: 1 })
  })

  it('compares distinct legal hexes for one attacker and defender, including attacking in place', () => {
    const state = battle([unit('bow', 'archer', 'f1', 0, 0), unit('friend', 'infantry', 'f1', 1, -1),
      unit('target', 'infantry', 'f2', 2, 0), unit('other', 'infantry', 'f2', 1, 1)])
    const attack = { type: 'unitAttacked' as const, attackerId: 'bow', defenderId: 'target' }
    const routes = attackRoutes(state, [attack])
    expect(routes.length).toBeGreaterThan(1)
    expect(routes[0].tile).toEqual({ q: 0, r: 0 })
    expect(routes.filter((r) => r.original)).toHaveLength(1)
    expect(new Set(routes.map((r) => positionKey(r.tile))).size).toBe(routes.length)
    for (const route of routes) {
      expect(route.commands.at(-1)).toEqual(attack)
      const replay = route.commands.reduce(gameReducer, state)
      expect(replay.units).toEqual(route.state.units)
      expect(replay.units.find((u) => u.id === 'bow')!.position).toEqual(route.tile)
      const description = describeRoute(state, route, evaluateV5)
      expect(routeGain(description, description, routeModel.routes)).toBe(0)
    }
    expect(attackRoutes(state, [{ type: 'unitWaited', unitId: 'bow' }])).toEqual([])
  })

  it('measures a legal killing shot and refreshes spent attackers only for their next reply', () => {
    const bow = unit('bow', 'archer', 'f1', 0, 0)
    const wounded = unit('target', 'infantry', 'f2', 2, 0, 10)
    const state = battle([bow, wounded])
    expect(exchangeFeatures(state, 'f1')[0]).toBeCloseTo(5.5)
    expect(exchangeFeatures(state, 'f2')[0]).toBeCloseTo(-5.5)
    const spent = { ...state, units: [{ ...bow, hasActed: true }, wounded] }
    expect(exchangeFeatures(spent, 'f1')).toEqual([0, 0])
    expect(exchangeFeatures({ ...spent, activeFactionId: 'f2' }, 'f1')[0]).toBeCloseTo(5.5)
    const shelter = { ...state.sites[1], position: wounded.position }
    const protectedState = { ...state, sites: [state.sites[0], shelter] }
    const [exchange, siege] = exchangeFeatures(protectedState, 'f1')
    expect(exchange).toBe(0)
    expect(siege).toBeGreaterThan(0)
  })

  it('samples both orders on the same target and a retreat with the real reducer', () => {
    const state = battle([unit('swords', 'infantry', 'f1', 1, 0, 31), unit('bow', 'archer', 'f1', 0, 0), unit('target', 'infantry', 'f2', 2, 0, 50)])
    const scene = sequenceScene(state, learnedEvaluation(pairedModel), () => 0)!
    const attacks = scene.branches.filter((b) => b.kind === 'attack')
    expect(attacks.map((b) => b.actions.filter((a) => a.type === 'unitAttacked').map((a) => a.attackerId)))
      .toEqual([['swords', 'bow'], ['bow', 'swords']])
    expect(attacks[1].beforeReply.hp).toEqual([2, 100, 0])
    expect(scene.branches.some((b) => b.kind === 'retreat')).toBe(true)
    expect(scene.initial.hp).toEqual([31, 100, 50])
  })

  it('preserves the v3 checkpoint underneath the v4 exposure correction', () => {
    expect(combatModel.scales.slice(0, -2)).toEqual(pairedModel.scales)
    expect(combatModel.weights.slice(0, -2)).toEqual(pairedModel.weights)
    const evaluateV3 = learnedEvaluation(pairedModel)
    const state = battle([unit('target', 'infantry', 'f1', 0, 0, 50), unit('bow', 'archer', 'f2', 2, 0)])
    const woundedCoefficient = combatModel.weights.at(-1)! / combatModel.scales.at(-1)!
    expect(evaluateV4(state, 'f1')).toBeCloseTo(evaluateV3(state, 'f1') - woundedCoefficient)
    expect(evaluateV4(state, 'f2')).toBeCloseTo(-evaluateV4(state, 'f1'))
  })

  it('keeps the strategic movement decision outside engagements', () => {
    const state = battle([unit('blue', 'infantry', 'f1', -3, 0), unit('red', 'infantry', 'f2', 3, 0)])
    expect(planCommands(state, evaluateV4)).toEqual([chooseFactionDecision(state)])
    expect(planCommands(state, evaluateV5)).toEqual([chooseFactionDecision(state)])
    expect(planCommands(state, evaluateV6)).toEqual([chooseFactionDecision(state)])
    expect(planCommands(state, evaluateV7)).toEqual([chooseFactionDecision(state)])
  })

  it('counts focus fire and wounded targets symmetrically at current weapon ranges', () => {
    const target = unit('target', 'infantry', 'f1', 0, 0, 50)
    const bow = { ...unit('bow', 'archer', 'f2', 2, 0), hasActed: true }
    const pike = unit('pike', 'spearman', 'f2', 0, 1)
    const state = battle([target, bow, pike])
    expect(exposureFeatures(state, 'f1')).toEqual([-1, -1])
    expect(exposureFeatures({ ...state, activeFactionId: 'f2' }, 'f2')).toEqual([1, 1])
    expect(exposureFeatures({ ...state, units: [{ ...target, hp: 51 }, bow, pike] }, 'f1')).toEqual([-1, 0])
    const farPike = { ...pike, position: { q: 0, r: 2 } }
    expect(exposureFeatures({ ...state, units: [target, bow, farPike] }, 'f1')).toEqual([0, -1])
  })

  it('protects a garrisoned target while allowing a garrisoned archer to threaten enemies', () => {
    const target = unit('target', 'infantry', 'f1', 0, 0, 25)
    const bow = unit('bow', 'archer', 'f2', 2, 0)
    const pike = unit('pike', 'spearman', 'f2', 1, 0)
    const state = battle([target, bow, pike])
    const fort = { ...state.sites[1], position: bow.position }
    const shelter = { ...state.sites[0], position: target.position }
    expect(exposureFeatures({ ...state, sites: [fort] }, 'f1')).toEqual([-1, -1])
    expect(exposureFeatures({ ...state, sites: [fort, shelter] }, 'f1')).toEqual([0, 0])
  })

  it('uses material as the starting score for paired training from either seat', () => {
    const state = battle([unit('bow', 'archer', 'f1', 0, 0, 75)])
    const residual = learnedEvaluation({
      scales: model.scales, weights: model.weights, materialScale: 30,
    })
    const previous = learnedEvaluation(model)
    for (const seat of state.factionOrder) {
      expect(residual(state, seat) - previous(state, seat)).toBeCloseTo(materialEvaluation(state, seat) / 30)
    }
  })

  it('values keeping an additional healthy infantry when capital distance stays the same', () => {
    const front = unit('front', 'infantry', 'f1', 2, 0)
    const reserve = unit('reserve', 'infantry', 'f1', 0, 0)
    const state = battle([front, reserve])
    const evaluate = learnedEvaluation(pairedModel)
    expect(evaluate(state, 'f1')).toBeGreaterThan(evaluate({ ...state, units: [front] }, 'f1'))
  })

  it('assigns the same immediate capital pressure to a distant enemy and an absent one', () => {
    const front = unit('front', 'infantry', 'f1', 1, 0)
    const distant = unit('distant', 'infantry', 'f2', 4, 0)
    const state = battle([front, distant])
    const empty = { ...state, units: [front] }
    for (const seat of state.factionOrder) {
      expect(positionFeatures(state, seat, true).at(-2)).toBe(positionFeatures(empty, seat, true).at(-2))
    }
  })

  it.each(tacticalPolicies)('%s combines two attacks for a capital capture despite a nearby unit kill', (policy) => {
    const state = battle([unit('archer', 'archer', 'f1', 4, 0), unit('infantry', 'infantry', 'f1', 5, 0), unit('decoy', 'infantry', 'f2', 5, -1, 1)])
    state.sites[1].hp = 38
    const first = play(state, policy)
    expect(first.phase).toBe('playing')
    expect(first.sites[1].hp).toBeLessThan(38)
    expect(play(first, policy).phase).toBe('victory')
  })

  it.each(tacticalPolicies)('%s softens a defender before melee so the infantry survives', (policy) => {
    const state = battle([unit('swords', 'infantry', 'f1', 1, 0, 31), unit('bow', 'archer', 'f1', 0, 0), unit('target', 'infantry', 'f2', 2, 0, 50)])
    const first = play(state, policy)
    expect(first.units.find((u) => u.id === 'bow')?.hasActed).toBe(true)
    expect(first.units.find((u) => u.id === 'target')!.hp).toBeLessThan(50)
    const after = play(first, policy)
    expect(after.units.some((u) => u.id === 'target')).toBe(false)
    expect(after.units.find((u) => u.id === 'swords')?.hp).toBeGreaterThan(0)
  })

  it.each(tacticalPolicies)('%s fires from the tile beyond a moving cavalry reply', (policy) => {
    const state = battle([unit('bow', 'archer', 'f1', 0, 0, 25), unit('target', 'archer', 'f2', 2, 1, 20), unit('rider', 'cavalry', 'f2', 4, 0)])
    const open = new Set(['0,0', '1,0', '0,1', '2,1', '4,0', '2,0', '-6,0', '6,0'])
    state.tiles = state.tiles.map((tile) => ({ ...tile, terrain: positionKey(tile.position) === '3,0' ? 'hill' : open.has(positionKey(tile.position)) ? 'plain' : 'mountain' }))
    const after = play(state, policy)
    expect(after.units.some((u) => u.id === 'target')).toBe(false)
    expect(after.units.find((u) => u.id === 'bow')?.position).toEqual({ q: 0, r: 1 })
  })

  it('assigns either seat in the arena and keeps human turns protected in the game', () => {
    const state = battle([unit('bow', 'archer', 'f1', 0, 0)])
    expect(chooseAiDecision(state)).toBeUndefined()
    expect(chooseFactionDecision(state)).toBeDefined()
    const evaluate = learnedEvaluation(model)
    expect(evaluate(state, 'f1')).toBeCloseTo(-evaluate(state, 'f2'))
    expect(positionFeatures(state, 'f1')).toHaveLength(model.weights.length)
    const standard: GameState = { ...state, gameMode: 'standard' }
    expect(decideCommands(standard, 'learned')).toEqual([chooseFactionDecision(standard)])
  })
})
