import { getHexDistance } from './hex'
import { MILITARY_UNIT_TYPES, UNIT_STATS } from './gameCatalog'
import { getFactionNetIncome } from './upkeep'
import type { FactionId, GameState } from './types'

export type ValueModel = { scales: number[]; weights: number[]; materialScale?: number; tacticalPressure?: boolean }
export type Evaluator = (state: GameState, perspective: FactionId) => number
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

export function learnedEvaluation(model: ValueModel): Evaluator {
  const coefficients = model.weights.map((weight, i) => weight / model.scales[i])
  // The logistic function is monotonic. Rank leaves by log odds directly.
  return (state, perspective) => {
    const material = model.materialScale ? materialEvaluation(state, perspective) / model.materialScale : 0
    return positionFeatures(state, perspective, model.tacticalPressure)
      .reduce((score, value, i) => score + value * coefficients[i], material)
  }
}
