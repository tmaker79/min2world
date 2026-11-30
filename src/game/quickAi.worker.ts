import { decideCommands, type Policy } from './tacticalSearch'
import type { GameState } from './types'

export type SearchRequest = { id: number; state: GameState; policy: Policy }
self.onmessage = ({ data }: MessageEvent<SearchRequest>) => {
  const { id, state, policy } = data
  const decisions = decideCommands(state, policy)
  self.postMessage({ id, decisions })
}
