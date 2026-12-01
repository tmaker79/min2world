import { getHexDistance } from './hex'
import { isUnitGarrisonedInFortifiedSite, resolveCombat, resolveSiteCombat } from './combat'
import { isMilitaryUnitType, MILITARY_UNIT_TYPES, UNIT_STATS } from './gameCatalog'
import { getFactionNetIncome } from './upkeep'
import { getSiteOccupiedPositions } from './siteFootprint'
import type { FactionId, GameAction, GameState, Position, Unit } from './types'

export type RouteModel = { scales: number[]; weights: number[]; margin: number }
export type ReplyPreference = { gains: Record<string, number>; margin: number }
export type ReplyModel = { field: number; capital: number; preference?: ReplyPreference }
export type ReplyFork = { context: string; forcedCapture: boolean; single: readonly GameAction[]; double: readonly GameAction[]; usedSingle: boolean }
export type FocusModel = { weights: number[]; margin: number }
export type FocusOption = {
  target: string; attackers: [string, string]; first: readonly GameAction[]; second: readonly GameAction[]
  quiet: readonly GameAction[]; features: number[]; capitalLost: boolean
  origin: Position; destination: Position; targetTile: Position; movement: 'wait' | 'retreat' | 'advance' | 'lateral'
}
export type ValueModel = {
  scales: number[]
  weights: number[]
  materialScale?: number
  tacticalPressure?: boolean
  combatExposure?: boolean
  exchangeForecast?: boolean
  routes?: RouteModel
  replies?: ReplyModel
  focus?: FocusModel
}
export type Evaluator = ((state: GameState, perspective: FactionId) => number) & {
  routes?: RouteModel
  recordRouteChoice?: (changed: boolean) => void
  replies?: ReplyModel
  recordReplyChoice?: (turn: number, atRisk: boolean, capture: boolean, original: readonly GameAction[], chosen: readonly GameAction[]) => void
  recordReplyFork?: (state: GameState, fork: ReplyFork) => void
  focus?: FocusModel
  recordFocus?: (state: GameState, option: FocusOption, used: boolean) => void
}
const tacticalReach = Math.max(...MILITARY_UNIT_TYPES.map((type) => UNIT_STATS[type].movement + UNIT_STATS[type].range))

// Each feature is a difference, so switching perspectives negates the score.
// RMS scaling without centering preserves that symmetry.
export function positionFeatures(state: GameState, perspective: FactionId, tacticalPressure = false) {
  const opponent = state.factionOrder.find((id) => id !== perspective)!
  const own = state.sites.find((site) => site.capitalFor === perspective)
  const enemy = state.sites.find((site) => site.capitalFor === opponent)
  // Beyond one turn's reach, an army exerts no immediate capital pressure.
  // Keep the original distance definition when replaying the first checkpoint.
  const maxDistance = tacticalPressure ? tacticalReach : state.boardSize.rows + state.boardSize.columns
  let ownDistance = maxDistance
  let enemyDistance = maxDistance
  const features = [(own?.hp ?? 0) - (enemy?.hp ?? 0), 0, 0, 0, 0]
  for (const unit of state.units) {
    const typeIndex = MILITARY_UNIT_TYPES.findIndex((type) => type === unit.type)
    if (typeIndex < 0) continue
    const ally = unit.factionId === perspective
    features[1 + typeIndex] += (ally ? 1 : -1) * unit.hp / unit.maxHp
    if (ally && enemy) ownDistance = Math.min(ownDistance, getHexDistance(unit.position, enemy.position))
    if (!ally && own) enemyDistance = Math.min(enemyDistance, getHexDistance(unit.position, own.position))
  }
  features.push(enemyDistance - ownDistance, getFactionNetIncome(state, perspective) - getFactionNetIncome(state, opponent))
  return features
}

export const materialEvaluation: Evaluator = (state, perspective) => {
  let score = 0
  for (const site of state.sites) {
    if (site.capitalFor) score += (site.capitalFor === perspective ? 1 : -1) * (site.hp ?? 0)
  }
  for (const unit of state.units) {
    // Even a wounded survivor can still take an action next turn.
    const value = UNIT_STATS[unit.type].cost * (0.5 + 0.5 * unit.hp / unit.maxHp)
    score += (unit.factionId === perspective ? 1 : -1) * value
  }
  return score
}

// Current firing ranges from either side's perspective, independent of whose
// turn it is. Garrisoned units can attack but cannot be targeted directly.
export function exposureFeatures(state: GameState, perspective: FactionId) {
  let focused = 0
  let wounded = 0
  for (const target of state.units) {
    if (isUnitGarrisonedInFortifiedSite(state, target)) continue
    let threats = 0
    for (const attacker of state.units) {
      if (attacker.factionId === target.factionId || !isMilitaryUnitType(attacker.type)) continue
      if (getHexDistance(attacker.position, target.position) <= UNIT_STATS[attacker.type].range) {
        if (++threats === 2) break
      }
    }
    const sign = target.factionId === perspective ? -1 : 1
    if (threats >= 2) focused += sign
    if (threats && target.hp <= target.maxHp / 2) wounded += sign
  }
  return [focused, wounded]
}

function lossFromHit(unit: Unit, remainingHp: number) {
  const cost = UNIT_STATS[unit.type].cost
  return cost * ((unit.hp - remainingHp) / unit.maxHp + Number(remainingHp === 0)) / 2
}

// The active side can use its remaining attacks. The other side refreshes
// before replying. Movement and multi-unit combinations are handled by search.
export function exchangeFeatures(state: GameState, perspective: FactionId) {
  const exchange = [0, 0]
  const siege = [0, 0]
  for (const attacker of state.units) {
    if (!isMilitaryUnitType(attacker.type) || (attacker.factionId === state.activeFactionId && attacker.hasActed)) continue
    const side = Number(attacker.factionId !== perspective)
    const range = UNIT_STATS[attacker.type].range
    for (const target of state.units) {
      if (target.factionId === attacker.factionId || getHexDistance(attacker.position, target.position) > range ||
          isUnitGarrisonedInFortifiedSite(state, target)) continue
      const { defenderHp, attackerHp } = resolveCombat(state, attacker, target)
      exchange[side] = Math.max(exchange[side], lossFromHit(target, defenderHp) - lossFromHit(attacker, attackerHp))
    }
    const capital = state.sites.find((s) => s.capitalFor && s.capitalFor !== attacker.factionId)
    if (capital?.hp && capital.ownerId !== attacker.factionId &&
        getSiteOccupiedPositions(capital).some((pos) => getHexDistance(attacker.position, pos) <= range)) {
      siege[side] = Math.max(siege[side], capital.hp - resolveSiteCombat(state, attacker, capital).siteHp)
    }
  }
  return [exchange[0] - exchange[1], siege[0] - siege[1]]
}

export function learnedEvaluation(model: ValueModel): Evaluator {
  const coefficients = model.weights.map((weight, i) => weight / model.scales[i])
  // The logistic function is monotonic. Rank leaves by log odds directly.
  const evaluate: Evaluator = (state, perspective) => {
    const material = model.materialScale ? materialEvaluation(state, perspective) / model.materialScale : 0
    const features = positionFeatures(state, perspective, model.tacticalPressure)
    if (model.combatExposure) features.push(...exposureFeatures(state, perspective))
    if (model.exchangeForecast) features.push(...exchangeFeatures(state, perspective))
    return features.reduce((score, value, i) => score + value * coefficients[i], material)
  }
  if (model.routes) evaluate.routes = model.routes
  if (model.replies) evaluate.replies = model.replies
  if (model.focus) evaluate.focus = model.focus
  return evaluate
}
