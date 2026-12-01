import { tacticalCandidates } from '../src/game/tacticalPlanner'
import type { GameState, GameAction } from '../src/game/types'
import { snapshot, updateSurvivors } from './aiSequences'

type Window = ReturnType<typeof snapshot> & { complete: boolean; possible: boolean; followups: number }

export function traceRoute(root: GameState, leaf: GameState, attackerId: string, targetId: string) {
  const actor = root.activeFactionId
  const survivors = new Set(leaf.units.map((u) => u.id))
  const cycles: Window[] = []
  let followups = 0
  let possible = false
  let started = true
  let last = leaf
  const canFollow = (id: string) => id !== attackerId && survivors.has(id)
  function observeOpportunity(state: GameState) {
    if (cycles.length >= 2 || possible || state.activeFactionId !== actor || !survivors.has(targetId)) return
    for (const option of tacticalCandidates(state)) {
      const action = option.commands.at(-1)!
      if (action.type === 'unitAttacked' && action.defenderId === targetId && canFollow(action.attackerId)) {
        possible = true
        break
      }
    }
  }
  function observeAction(before: GameState, action: GameAction, after: GameState) {
    if (cycles.length >= 2) return
    started = true
    if (before.activeFactionId === actor && action.type === 'unitAttacked' && action.defenderId === targetId &&
        canFollow(action.attackerId) && survivors.has(targetId)) followups++
    // Take the snapshot before the original actor receives its new turn.
    if (before.activeFactionId !== actor && action.type === 'turnEnded') {
      cycles.push({ complete: true, possible, followups, ...snapshot(root, before, survivors) })
      followups = 0
      possible = false
      started = false
    }
    updateSurvivors(survivors, before, after)
    last = after
  }
  function windows() {
    if (cycles.length === 2 || !started) return cycles
    return [...cycles, { complete: false, possible, followups, ...snapshot(root, last, survivors) }]
  }
  return { observeOpportunity, observeAction, windows }
}
