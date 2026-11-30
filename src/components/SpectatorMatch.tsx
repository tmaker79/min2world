import { useEffect, useEffectEvent, useMemo, useReducer, useRef, useState } from 'react'
import { createTerritoryIndex } from '../game/territory'
import { createGameSession, gameSessionReducer } from '../game/turnSummary'
import type { GameState } from '../game/types'
import { useAiTurn } from '../hooks/useAiTurn'
import { useCombatAnimation } from '../hooks/useCombatAnimation'
import { useMapPan } from '../hooks/useMapPan'
import { useMapZoom } from '../hooks/useMapZoom'
import { useLocalization } from '../i18n/locale'
import { GameMap } from './GameMap'

const noTargets = new Set<string>()
const noop = () => {}

export function SpectatorMatch({ initial }: { initial: GameState }) {
  const [{ game, movement }, dispatch] = useReducer(gameSessionReducer, initial, createGameSession)
  const localization = useLocalization()
  const { t, factionLabel } = localization
  const [paused, setPaused] = useState(false)
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const gestures = useRef({ pinching: false })
  const dragged = useRef(false)
  const camera = useMapZoom(viewport, gestures, dragged)
  useMapPan(viewport, gestures, camera.zoom, dragged)
  const fit = useEffectEvent(() => camera.fitToViewport())
  useEffect(() => {
    if (!viewport) return
    fit()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => fit())
    observer?.observe(viewport)
    return () => observer?.disconnect()
  }, [viewport])

  const combat = useCombatAnimation(game, dispatch, noop)
  const draw = game.phase === 'playing' && game.turn > 100
  const finished = draw || game.phase !== 'playing'
  const announcement = useAiTurn({
    state: game, dispatch, localization,
    spectatorPolicy: game.activeFactionId === initial.humanFactionId ? 'learned' : 'search',
    paused: paused || finished,
    combatActive: combat.combatActive,
    startCombat: combat.startCombat, startSiteAttack: combat.startSiteAttack,
  })
  const { sites, tiles } = game
  const territory = useMemo(() => createTerritoryIndex({ sites, tiles }), [sites, tiles])
  const winner = game.phase === 'victory' ? initial.humanFactionId : initial.factionOrder.find((id) => id !== initial.humanFactionId)!
  const status = draw ? t('spectatorDraw') : finished ? t('spectatorWinner', { faction: factionLabel(winner) })
    : t('spectatorTurn', { faction: factionLabel(game.activeFactionId) })

  return (
    <main className="app-shell spectator">
      <header className="app-chrome">
        <div className="app-chrome__brand"><h1>{t('watchAi')}</h1></div>
        <nav className="spectator__controls">
          <a href="?mode=quick">{t('playQuick')}</a>
          <a href="?mode=quick&watch=1">{t('newMatch')}</a>
        </nav>
      </header>
      <div className="spectator__scoreboard">
        {initial.factionOrder.map((id) => {
          const capital = game.sites.find((site) => site.capitalFor === id)
          const hp = capital?.ownerId === id ? capital.hp ?? 0 : 0
          return (
            <section key={id} className="spectator__side" data-seat={id === initial.humanFactionId ? 'blue' : 'red'}>
              <strong>{factionLabel(id)} · {t(id === initial.humanFactionId ? 'learnedAi' : 'searchAi')}</strong>
              <span>{t('spectatorForces', { units: game.units.filter((u) => u.factionId === id).length, hp })}</span>
            </section>
          )
        })}
      </div>
      <div className="map-stage">
        <div className="map-scroll" ref={setViewport}>
          <GameMap state={game} territoryByKey={territory} scrollElement={viewport} zoom={camera.zoom}
            reachableKeys={noTargets} attackableKeys={noTargets} deployableKeys={noTargets}
            movement={combat.combatActive ? undefined : movement}
            combatAnimation={combat.activeCombat && { ...combat.activeCombat, phase: combat.combatPhase }}
            siteAttackAnimation={combat.activeSiteAttack && { ...combat.activeSiteAttack, phase: combat.combatPhase }}
            disabled onTileClick={noop} />
        </div>
      </div>
      <footer className="spectator__footer">
        <div role="status" aria-label={t('gameStatus')}>
          <strong>{t('turn', { turn: Math.min(100, game.turn) })} · {status}</strong>
          {!finished && <span>{(combat.activeSiteAttack && combat.siteAttackAnnouncement) || announcement}</span>}
        </div>
        {!finished && <button type="button" className="end-turn-button" onClick={() => setPaused(!paused)}>
          {t(paused ? 'resumeMatch' : 'pauseMatch')}
        </button>}
      </footer>
    </main>
  )
}
