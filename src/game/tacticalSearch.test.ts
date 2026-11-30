import { describe, expect, it } from 'vitest'
import { createInitialGameState } from './initialState'
import { BOARD_SIZE_PRESETS, positionKey } from './hex'
import { gameReducer } from './reducer'
import { UNIT_STATS } from './gameCatalog'
import { chooseAiDecision, chooseFactionDecision } from './ai'
import { decideCommands } from './tacticalSearch'
import { learnedEvaluation, materialEvaluation, positionFeatures } from './tacticalEvaluation'
import model from './quickAiModel.json'
import pairedModel from './quickAiBalancedModel.json'
import type { FactionId, GameState, Site, Unit, UnitType } from './types'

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

function play(state: GameState, policy: 'search' | 'learned') {
  const actions = decideCommands(state, policy)
  for (const { action } of actions) {
    const next = gameReducer(state, action)
    expect(next).not.toBe(state)
    state = next
  }
  return state
}

describe('quick battle tactical search', () => {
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

  it.each(['search', 'learned'] as const)('%s combines two attacks for a capital capture despite a nearby unit kill', (policy) => {
    const state = battle([unit('archer', 'archer', 'f1', 4, 0), unit('infantry', 'infantry', 'f1', 5, 0), unit('decoy', 'infantry', 'f2', 5, -1, 1)])
    state.sites[1].hp = 38
    const first = play(state, policy)
    expect(first.phase).toBe('playing')
    expect(first.sites[1].hp).toBeLessThan(38)
    expect(play(first, policy).phase).toBe('victory')
  })

  it.each(['search', 'learned'] as const)('%s softens a defender before melee so the infantry survives', (policy) => {
    const state = battle([unit('swords', 'infantry', 'f1', 1, 0, 31), unit('bow', 'archer', 'f1', 0, 0), unit('target', 'infantry', 'f2', 2, 0, 50)])
    const first = play(state, policy)
    expect(first.units.find((u) => u.id === 'bow')?.hasActed).toBe(true)
    const after = play(first, policy)
    expect(after.units.some((u) => u.id === 'target')).toBe(false)
    expect(after.units.find((u) => u.id === 'swords')?.hp).toBeGreaterThan(0)
  })

  it.each(['search', 'learned'] as const)('%s fires from the tile beyond a moving cavalry reply', (policy) => {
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
