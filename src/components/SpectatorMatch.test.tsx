import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BOARD_SIZE_PRESETS } from '../game/hex'
import { createInitialGameState } from '../game/initialState'
import type { SearchRequest } from '../game/quickAi.worker'
import { SpectatorMatch } from './SpectatorMatch'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it.each(['watch-0', 'watch-1'])('alternates both AI seats, handles pause, and stops at a draw on %s', (seed) => {
  vi.useFakeTimers()
  class FakeWorker {
    postMessage = vi.fn<(request: SearchRequest) => void>()
    terminate = vi.fn()
    onmessage!: (event: { data: unknown }) => void
  }
  const worker = new FakeWorker()
  vi.stubGlobal('Worker', class { constructor() { return worker } })
  const initial = createInitialGameState(seed, {
    gameMode: 'quick', boardSize: BOARD_SIZE_PRESETS.tiny, humanFactionId: 'f1', difficulty: 'normal',
  })
  render(<SpectatorMatch initial={{ ...initial, turn: 100 }} />)
  const latest = () => worker.postMessage.mock.calls.at(-1)![0]
  const endTurn = () => act(() => {
    worker.onmessage({ data: { id: latest().id, decisions: [{ action: { type: 'turnEnded' }, reason: 'endTurn' }] } })
    vi.advanceTimersByTime(500)
  })

  const [first, second] = initial.factionOrder
  expect(latest()).toMatchObject({ policy: first === 'f1' ? 'learned' : 'search', state: { activeFactionId: first } })
  fireEvent.click(screen.getByRole('button', { name: '일시정지' }))
  endTurn()
  expect(worker.postMessage).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: '계속 보기' }))
  endTurn()
  expect(latest()).toMatchObject({ policy: second === 'f1' ? 'learned' : 'search', state: { activeFactionId: second } })
  endTurn()
  expect(screen.getByText('턴 100 · 무승부')).toBeVisible()
  expect(worker.postMessage).toHaveBeenCalledTimes(3)
})
