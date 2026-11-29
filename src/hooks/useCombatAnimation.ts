import { useCallback, useEffect, useEffectEvent, useState, type Dispatch } from 'react'
import type { CombatAnimation, CombatAnimationPhase, SiteAttackAnimation } from '../components/GameMap'
import { getSiteMaxHp, resolveCombat, resolveSiteCombat } from '../game/rules'
import type { GameAction, GameState, Position, Site, UnitType } from '../game/types'
import { useLocalization } from '../i18n/locale'

type Attack = (
  | { kind: 'unit'; animation: Omit<CombatAnimation, 'phase'> }
  | { kind: 'site'; animation: Omit<SiteAttackAnimation, 'phase'>; site: Site }
) & { attackerType: UnitType }

function getCombatTimings(attackerType: UnitType) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return { hit: 20, complete: 70 }
  }
  return attackerType === 'archer'
    ? { hit: 900, complete: 1300 }
    : { hit: 220, complete: 560 }
}

export function useCombatAnimation(state: GameState, dispatch: Dispatch<GameAction>, onStart: () => void) {
  const { t, siteName } = useLocalization()
  const [attack, setAttack] = useState<Attack>()
  const [combatPhase, setCombatPhase] = useState<CombatAnimationPhase>('attack')
  const [siteAttackAnnouncement, setSiteAttackAnnouncement] = useState<string>()

  const begin = useCallback((next: Attack) => {
    onStart()
    setSiteAttackAnnouncement(undefined)
    setCombatPhase('attack')
    setAttack(next)
  }, [onStart])

  const startCombat = useCallback((attackerId: string, defenderId: string) => {
    const attacker = state.units.find((unit) => unit.id === attackerId)
    const defender = state.units.find((unit) => unit.id === defenderId)
    if (!attacker || !defender) return
    const result = resolveCombat(state, attacker, defender)
    begin({
      kind: 'unit',
      attackerType: attacker.type,
      animation: {
        attackerId, defenderId,
        attackerPosition: { ...attacker.position },
        defenderPosition: { ...defender.position },
        damageToAttacker: attacker.hp - result.attackerHp,
        damageToDefender: defender.hp - result.defenderHp,
        attackerDefeated: result.attackerHp === 0,
        defenderDefeated: result.defenderHp === 0,
      },
    })
  }, [state, begin])

  const startSiteAttack = useCallback((attackerId: string, siteId: string, sitePosition: Position) => {
    const attacker = state.units.find((unit) => unit.id === attackerId)
    const site = state.sites.find((candidate) => candidate.id === siteId)
    if (!attacker || !site) return false
    const result = resolveSiteCombat(state, attacker, site)
    begin({
      kind: 'site',
      attackerType: attacker.type,
      site,
      animation: {
        attackerId, siteId,
        attackerPosition: { ...attacker.position },
        sitePosition: { ...sitePosition },
        damage: (site.hp ?? getSiteMaxHp(site) ?? 0) - result.siteHp,
        captured: result.siteHp === 0,
      },
    })
    return true
  }, [state, begin])

  const showHit = useEffectEvent((current: Attack) => {
    setCombatPhase('hit')
    if (current.kind === 'site') {
      setSiteAttackAnnouncement(t(current.animation.captured ? 'siteCaptured' : 'siteDamage', {
        site: siteName(current.site),
        damage: current.animation.damage,
      }))
    }
  })

  useEffect(() => {
    if (!attack) return
    const timings = getCombatTimings(attack.attackerType)
    const hit = window.setTimeout(() => showHit(attack), timings.hit)
    const complete = window.setTimeout(() => {
      const { attackerId } = attack.animation
      if (attack.kind === 'unit') {
        dispatch({ type: 'unitAttacked', attackerId, defenderId: attack.animation.defenderId })
      } else {
        dispatch({ type: 'siteAttacked', attackerId, siteId: attack.animation.siteId })
      }
      setAttack(undefined)
    }, timings.complete)
    return () => {
      window.clearTimeout(hit)
      window.clearTimeout(complete)
    }
  }, [attack, dispatch])

  function resetCombat() {
    setAttack(undefined)
    setCombatPhase('attack')
    setSiteAttackAnnouncement(undefined)
  }

  return {
    activeCombat: attack?.kind === 'unit' ? attack.animation : undefined,
    activeSiteAttack: attack?.kind === 'site' ? attack.animation : undefined,
    combatActive: !!attack,
    combatPhase, siteAttackAnnouncement, startCombat, startSiteAttack, resetCombat,
  }
}
