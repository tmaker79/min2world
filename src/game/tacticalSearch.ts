import { planCommands } from './tacticalPlanner'
import { learnedEvaluation, materialEvaluation } from './tacticalEvaluation'
import model from './quickAiBalancedModel.json'
import type { GameState } from './types'

export { tacticalCommands } from './tacticalPlanner'
export type Policy = 'baseline' | 'search' | 'learned'

const evaluators = {
  baseline: undefined,
  search: materialEvaluation,
  learned: learnedEvaluation(model),
}

export function decideCommands(state: GameState, policy: Policy, random?: () => number) {
  return planCommands(state, evaluators[policy], random)
}
