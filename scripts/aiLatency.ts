import { BOARD_SIZE_PRESETS } from '../src/game/hex'
import { createInitialGameState } from '../src/game/initialState'
import { gameReducer } from '../src/game/reducer'
import type { AiDecision } from '../src/game/ai'
import type { SearchRequest } from '../src/game/quickAi.worker'
import type { Policy } from '../src/game/tacticalSearch'

export async function benchmark() {
  const worker = new Worker(new URL('../src/game/quickAi.worker.ts', import.meta.url), { type: 'module' })
  const times: Record<Policy, number[]> = { baseline: [], search: [], learned: [] }
  let id = 0
  try {
    for (const policy of ['search', 'learned'] as const) {
      for (let seed = 0; seed < 4; seed++) {
        for (const seat of ['f1', 'f2']) {
          let state = createInitialGameState('quick-ai-browser-' + seed, {
            boardSize: BOARD_SIZE_PRESETS.tiny, gameMode: 'quick', difficulty: 'normal',
            humanFactionId: 'f1', factionCount: 2, mapType: 'balanced',
          })
          while (state.phase === 'playing' && state.turn <= 100) {
            const current = state.activeFactionId === seat ? policy : 'baseline'
            const start = performance.now()
            const decisions = await new Promise<AiDecision[]>((resolve, reject) => {
              worker.onmessage = ({ data }) => resolve(data.decisions)
              worker.onerror = (event) => reject(new Error(event.message))
              worker.postMessage({ id: ++id, policy: current, state } satisfies SearchRequest)
            })
            times[current].push(performance.now() - start)
            if (!decisions.length) throw new Error('Empty AI decision')
            for (const { action } of decisions) {
              const next = gameReducer(state, action)
              if (next === state) throw new Error('Invalid AI decision')
              state = next
            }
          }
        }
      }
    }
    return Object.fromEntries(Object.entries(times).map(([key, values]) => {
      values.sort((a, b) => a - b)
      return [key, { decisions: values.length, p95ms: values[Math.ceil(values.length * 0.95) - 1] }]
    }))
  } finally { worker.terminate() }
}
