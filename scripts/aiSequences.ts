import { UNIT_STATS } from '../src/game/gameCatalog'
import { getHexDistance } from '../src/game/hex'
import { gameReducer } from '../src/game/reducer'
import { tacticalCandidates, planCommands, type TacticalCandidate as Option } from '../src/game/tacticalPlanner'
import { exchangeFeatures, type Evaluator } from '../src/game/tacticalEvaluation'
import type { GameState } from '../src/game/types'

function best(options: Option[], evaluate: Evaluator, root: GameState) {
  let choice: Option | undefined
  let value = -Infinity
  for (const option of options) {
    const score = evaluate(option.state, root.activeFactionId)
    if (score > value) { choice = option; value = score }
  }
  return choice
}

function finishExchange(state: GameState, root: GameState, evaluate: Evaluator) {
  // Production can reuse the ID of a disbanded or killed unit in the same
  // turn. Once an original unit disappears, it stays out of this cohort.
  const survivors = new Set(state.units.map((unit) => unit.id))
  for (let step = 0; step < 2000; step++) {
    if (state.phase !== 'playing') break
    const decisions = planCommands(state, evaluate)
    if (!decisions.length) throw new Error('Empty sequence continuation')
    for (const { action } of decisions) {
      // Measure just before the original player gets fresh income and units.
      if (action.type === 'turnEnded' && state.activeFactionId !== root.activeFactionId) {
        return { afterReply: snapshot(root, state, survivors), phase: state.phase }
      }
      const next = gameReducer(state, action)
      if (next === state) throw new Error('Stalled sequence continuation')
      updateSurvivors(survivors, state, next)
      state = next
    }
  }
  if (state.phase === 'playing') throw new Error('Sequence continuation action limit')
  return { afterReply: snapshot(root, state, survivors), phase: state.phase }
}

// Track only units present at the fork. New recruits do not count as survivors.
export function updateSurvivors(survivors: Set<string>, before: GameState, after: GameState) {
  if (after.units === before.units) return
  for (const id of survivors) {
    if (!after.units.some((unit) => unit.id === id)) survivors.delete(id)
  }
}

export function snapshot(root: GameState, state: GameState, survivors?: ReadonlySet<string>) {
  const hp = root.units.map((original) => {
    if (survivors && !survivors.has(original.id)) return 0
    return state.units.find((u) => u.id === original.id)?.hp ?? 0
  })
  const capitals = root.factionOrder.map((id) => {
    const site = state.sites.find((s) => s.capitalFor === id)
    return site?.ownerId === id ? site.hp ?? 0 : 0
  })
  let material = 0
  root.units.forEach((u, i) => {
    const value = UNIT_STATS[u.type].cost * (Number(hp[i] > 0) + hp[i] / u.maxHp) / 2
    material += u.factionId === root.activeFactionId ? value : -value
  })
  root.factionOrder.forEach((id, i) => { material += id === root.activeFactionId ? capitals[i] : -capitals[i] })
  return { hp, capitals, material }
}

export function sequenceScene(root: GameState, evaluate: Evaluator, random: () => number) {
  const options = [...tacticalCandidates(root)]
  const targets = new Map<string, Map<string, Option[]>>()
  for (const option of options) {
    const action = option.commands.at(-1)!
    if (action.type !== 'unitAttacked') continue
    const attackers = targets.get(action.defenderId) ?? new Map<string, Option[]>()
    const routes = attackers.get(action.attackerId) ?? []
    routes.push(option)
    attackers.set(action.attackerId, routes)
    targets.set(action.defenderId, attackers)
  }
  const shared = [...targets].filter(([, attackers]) => attackers.size >= 2)
  if (!shared.length) return
  const [targetId, attackers] = shared[Math.floor(random() * shared.length)]
  const target = root.units.find((u) => u.id === targetId)!
  const ids = [...attackers.keys()]
  const pick = (values: string[]) => values[Math.floor(random() * values.length)]
  const first = pick(ids)
  const ranged = (id: string) => root.units.find((u) => u.id === id)!.type === 'archer'
  const others = ids.filter((id) => id !== first)
  const opposite = others.filter((id) => ranged(id) !== ranged(first))
  const second = pick(opposite.length ? opposite : others)

  function branch(kind: 'attack' | 'retreat', steps: Option[]) {
    const leaf = steps.at(-1)!.state
    return {
      kind, actions: steps.flatMap((s) => s.commands.filter((a) => a.type !== 'unitSelected')),
      features: exchangeFeatures(leaf, root.activeFactionId), beforeReply: snapshot(root, leaf),
      ...finishExchange(leaf, root, evaluate),
    }
  }
  const branches = []
  for (const [a, b] of [[first, second], [second, first]]) {
    const opening = best(attackers.get(a)!, evaluate, root)!
    const follow = opening.state.units.some((u) => u.id === targetId) && opening.state.phase === 'playing'
      ? best([...tacticalCandidates(opening.state)].filter((option) => {
          const attack = option.commands.at(-1)!
          return attack.type === 'unitAttacked' && attack.attackerId === b && attack.defenderId === targetId
        }), evaluate, root)
      : undefined
    branches.push(branch('attack', follow ? [opening, follow] : [opening]))
    const unit = root.units.find((u) => u.id === a)!
    const retreats = options.filter((option) => {
      const move = option.commands.find((cmd) => cmd.type === 'unitMoved')
      const last = option.commands.at(-1)!
      return move?.unitId === a && (last.type === 'unitMoved' || last.type === 'unitWaited') &&
        getHexDistance(move.destination, target.position) > getHexDistance(unit.position, target.position)
    })
    const retreat = best(retreats, evaluate, root)
    if (retreat) branches.push(branch('retreat', [retreat]))
  }
  return { actor: root.activeFactionId, turn: root.turn, targetId, attackers: [first, second],
    units: root.units.map((u) => ({ id: u.id, type: u.type, faction: u.factionId, hp: u.hp })),
    factions: root.factionOrder, initial: snapshot(root, root), branches }
}
