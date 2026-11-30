import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createInitialGameState } from '../game/initialState'
import { gameReducer } from '../game/reducer'
import type { AiDecision } from '../game/ai'
import type { SearchRequest } from '../game/quickAi.worker'
import { useAiTurn } from './useAiTurn'

vi.mock('../game/quickAiPolicy', () => ({ quickAiPolicy: () => 'search' }))

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('discards obsolete worker replies and reuses a validated command after selection', () => {
  vi.useFakeTimers()
  class FakeWorker {
    postMessage = vi.fn<(request: SearchRequest) => void>()
    terminate = vi.fn()
    onmessage!: (event: { data: { id: number; decisions: AiDecision[] } }) => void
  }
  const worker = new FakeWorker()
  vi.stubGlobal('Worker', class { constructor() { return worker } })
  function initial(seed: string) {
    return { ...createInitialGameState(seed, { gameMode: 'quick', humanFactionId: 'f1' }), activeFactionId: 'f2' as const }
  }

  const dispatch = vi.fn()
  const options = { dispatch, startCombat: vi.fn(), startSiteAttack: vi.fn(), combatActive: false }
  const { rerender, unmount } = renderHook(({ state }) => useAiTurn({ state, ...options }), {
    initialProps: { state: initial('worker-first') as ReturnType<typeof createInitialGameState> },
  })
  const obsolete = worker.onmessage
  const next = initial('worker-restart')
  rerender({ state: next })
  const unitId = next.units.find((unit) => unit.factionId === 'f2')!.id
  const decisions: AiDecision[] = [
    { action: { type: 'unitSelected', unitId }, reason: 'tacticalMove' },
    { action: { type: 'unitWaited', unitId }, reason: 'tacticalMove' },
  ]
  act(() => {
    obsolete({ data: { id: 1, decisions } })
    worker.onmessage({ data: { id: 1, decisions } })
    vi.advanceTimersByTime(1000)
  })
  expect(dispatch).not.toHaveBeenCalled()
  act(() => {
    worker.onmessage({ data: { id: 2, decisions } })
    vi.advanceTimersByTime(1000)
  })
  expect(dispatch).toHaveBeenLastCalledWith(decisions[0].action)
  rerender({ state: gameReducer(next, decisions[0].action) })
  act(() => vi.advanceTimersByTime(1000))
  expect(dispatch).toHaveBeenLastCalledWith(decisions[1].action)
  expect(worker.postMessage).toHaveBeenCalledTimes(2)
  unmount()
  expect(worker.terminate).toHaveBeenCalledOnce()
})
