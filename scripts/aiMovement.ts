import { isMilitaryUnitType } from '../src/game/gameCatalog'
import { getHexDistance, positionKey } from '../src/game/hex'
import { gameReducer } from '../src/game/reducer'
import { getSiteOccupiedPositions } from '../src/game/siteFootprint'
import { tacticalCandidates } from '../src/game/tacticalPlanner'
import type { GameAction, GameState, Position } from '../src/game/types'

type ReturnEvent = {
  unitId: string; turn: number; step: number; from: Position; to: Position
  opportunity: readonly GameAction[]; nearThreatenedCapital: boolean
  outboundAttack: boolean; returnAttack: boolean; nextAttack: boolean
  followup: 'incomplete' | 'complete' | 'unitLost'
}

function threatenedCapital(before: GameState, destination: Position) {
  const capital = before.sites.find((site) => site.capitalFor === before.activeFactionId)
  if (!capital || !getSiteOccupiedPositions(capital).some((p) => getHexDistance(p, destination) <= 2)) return false
  const enemy = gameReducer(before, { type: 'turnEnded' })
  for (const option of tacticalCandidates(enemy, undefined, true)) {
    const attack = option.commands.at(-1)
    if (attack?.type === 'siteAttacked' && attack.siteId === capital.id) return true
  }
  return false
}

// Track actual commands. A move and a later attack may come from separate AI decisions.
export function traceMovement(initial: GameState) {
  const sides = Object.fromEntries(initial.factionOrder.map((id) => [id, { moves: 0, reversals: 0, events: [] as ReturnEvent[] }]))
  const last = new Map<string, { from: Position; to: Position; turn: number; attacked: boolean }>()
  const pending = new Set<ReturnEvent>()
  let step = 0
  function observe(before: GameState, action: GameAction, after: GameState) {
    const side = sides[before.activeFactionId]
    if (action.type === 'unitMoved') {
      const unit = before.units.find((u) => u.id === action.unitId)!
      if (isMilitaryUnitType(unit.type)) {
        side.moves++
        const prior = last.get(unit.id)
        if (prior?.turn === before.turn - 1 && positionKey(prior.from) === positionKey(action.destination) &&
            positionKey(prior.to) === positionKey(unit.position)) {
          side.reversals++
          const opportunity = tacticalCandidates(before, unit.id, true).next().value
          if (opportunity) {
            const event: ReturnEvent = { unitId: unit.id, turn: before.turn, step, from: unit.position, to: action.destination,
              opportunity: opportunity.commands, nearThreatenedCapital: threatenedCapital(before, action.destination),
              outboundAttack: prior.attacked, returnAttack: false, nextAttack: false, followup: 'incomplete' }
            side.events.push(event)
            pending.add(event)
          }
        }
        last.set(unit.id, { from: unit.position, to: action.destination, turn: before.turn, attacked: false })
      }
    }
    if (action.type === 'unitAttacked' || action.type === 'siteAttacked') {
      const move = last.get(action.attackerId)
      if (move?.turn === before.turn) move.attacked = true
      for (const event of pending) if (event.unitId === action.attackerId) {
        if (event.turn === before.turn) event.returnAttack = true
        if (event.turn + 1 === before.turn) event.nextAttack = true
      }
    }
    if (action.type === 'turnEnded') {
      for (const event of pending) if (event.turn + 1 === before.turn && before.units.some((u) =>
        u.id === event.unitId && u.factionId === before.activeFactionId)) {
        event.followup = 'complete'
        pending.delete(event)
      }
    }
    // A recruit may later reuse a dead unit's ID.
    if (before.units !== after.units && (action.type === 'unitAttacked' || action.type === 'siteAttacked' ||
      action.type === 'turnEnded' || after.units.length < before.units.length)) {
      for (const id of last.keys()) if (!after.units.some((u) => u.id === id)) last.delete(id)
      for (const event of pending) if (!after.units.some((u) => u.id === event.unitId)) {
        event.followup = 'unitLost'
        pending.delete(event)
      }
    }
    step++
  }
  return { sides, observe }
}
