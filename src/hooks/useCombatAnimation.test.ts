import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createInitialGameState } from '../game/initialState'
import { useCombatAnimation } from './useCombatAnimation'

afterEach(() => { vi.useRealTimers() })

it('cancels pending attack actions on reset and unmount', () => {
  vi.useFakeTimers()
  const state = createInitialGameState('cancel-combat')
  const attacker = state.units[0]
  const enemy = state.units.find((unit) => unit.factionId !== attacker.factionId)!
  const site = state.sites.find((candidate) => candidate.capitalFor === enemy.factionId)!
  const dispatch = vi.fn()
  const onStart = vi.fn()
  const { result, unmount } = renderHook(() => useCombatAnimation(state, dispatch, onStart))

  act(() => { result.current.startSiteAttack(attacker.id, site.id, site.position) })
  act(() => { vi.advanceTimersByTime(20) })
  expect(result.current.siteAttackAnnouncement).toBeTruthy()
  act(() => { result.current.resetCombat() })
  act(() => { vi.runAllTimers() })
  expect(result.current.combatActive).toBe(false)
  expect(result.current.siteAttackAnnouncement).toBeUndefined()
  expect(dispatch).not.toHaveBeenCalled()

  act(() => { result.current.startCombat(attacker.id, enemy.id) })
  expect(result.current.combatActive).toBe(true)
  unmount()
  act(() => { vi.runAllTimers() })
  expect(dispatch).not.toHaveBeenCalled()
})
