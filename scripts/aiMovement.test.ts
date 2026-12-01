import { expect, it } from 'vitest'
import { createInitialGameState } from '../src/game/initialState'
import { BOARD_SIZE_PRESETS } from '../src/game/hex'
import { gameReducer } from '../src/game/reducer'
import type { GameAction, GameState, Unit } from '../src/game/types'
import { traceMovement } from './aiMovement'

function fixture(enemyQ: number) {
  const initial = createInitialGameState('return-move-test', { gameMode: 'quick', boardSize: BOARD_SIZE_PRESETS.tiny, factionCount: 2 })
  const bow: Unit = { id: 'bow', name: 'bow', type: 'archer', factionId: 'f1', hp: 100, maxHp: 100,
    movementRemaining: 2, hasActed: false, position: { q: 0, r: 0 } }
  const sites = initial.sites.filter((s) => s.capitalFor).map((s) =>
    ({ ...s, position: { q: s.capitalFor === 'f1' ? -6 : 6, r: -2 }, footprint: undefined }))
  let state: GameState = { ...initial, activeFactionId: 'f1', factionOrder: ['f1', 'f2'], sites,
    units: [bow, { ...bow, id: 'enemy', factionId: 'f2', position: { q: enemyQ, r: 0 } }],
    tiles: initial.tiles.map((t) => ({ ...t, terrain: 'plain', siteId: undefined })) }
  const trace = traceMovement(state)
  const act = (action: GameAction) => {
    const next = gameReducer(state, action)
    expect(next).not.toBe(state)
    trace.observe(state, action, next)
    state = next
  }
  const move = (r: number) => {
    act({ type: 'unitSelected', unitId: 'bow' })
    act({ type: 'unitMoved', unitId: 'bow', destination: { q: 0, r } })
  }
  const nextRound = () => { act({ type: 'turnEnded' }); act({ type: 'turnEnded' }) }
  move(1)
  nextRound()
  move(0)
  return { side: trace.sides.f1, act, nextRound }
}

it('keeps an actual next-turn attack attached to a return with a legal attack opportunity', () => {
  const { side, nextRound, act } = fixture(2)
  expect(side).toMatchObject({ moves: 2, reversals: 1 })
  expect(side.events).toHaveLength(1)
  expect(side.events[0]).toMatchObject({ returnAttack: false, followup: 'incomplete' })
  nextRound()
  act({ type: 'unitSelected', unitId: 'bow' })
  act({ type: 'unitAttacked', attackerId: 'bow', defenderId: 'enemy' })
  nextRound()
  expect(side.events[0]).toMatchObject({ nextAttack: true, followup: 'complete' })
})

it('only flags returns on which that unit could legally attack', () => {
  expect(fixture(6).side).toEqual({ moves: 2, reversals: 1, events: [] })
  const { side, nextRound } = fixture(2)
  nextRound()
  nextRound()
  expect(side.events[0]).toMatchObject({ nextAttack: false, returnAttack: false, outboundAttack: false,
    nearThreatenedCapital: false, followup: 'complete' })
})
