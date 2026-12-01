import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import {
  BOARD_SIZE_PRESETS,
  getHexNeighbors,
  HEX_TILE_COUNT,
  positionKey,
} from './game/hex'
import { createInitialGameState } from './game/initialState'
import * as mapGenerator from './game/mapGenerator'
import type { MapGenerationOptions } from './game/mapGenerator'
import { getFactionIncome, resolveCombat, TERRAIN_LABELS } from './game/rules'
import { getSiteDevelopmentFootprints } from './game/siteDevelopment'
import { getSiteOccupiedPositions } from './game/siteFootprint'
import {
  getConstructiblePositions,
  getSettleablePositions,
} from './game/settlement'
import type { GameState, Unit } from './game/types'
import {
  getFactionNetIncome,
  getFactionUpkeep,
  getFactionUpkeepReserve,
} from './game/upkeep'
import { FIRST_TURN_GUIDE_STORAGE_KEYS } from './storage/firstTurnGuide'
import { saveGame } from './storage/saveGame'
import { QUICK_LOCALE_STORAGE_KEY } from './i18n/locale'

function createEasyPlayerState(
  seed: string,
  options?: MapGenerationOptions,
) {
  return createInitialGameState(seed, { ...options, difficulty: 'easy' })
}

function renderApp(state: GameState = createInitialGameState('ui-seed')) {
  return render(<App initialState={state} />)
}

function combatPreview() {
  return screen.getByRole('region', { name: '전투 결과 미리보기' })
}

function hoverTile(tile: HTMLElement) {
  fireEvent.pointerEnter(tile, { pointerType: 'mouse' })
}

function mockViewport(width: number, height = 800) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
    const matches =
      query === '(prefers-reduced-motion: reduce)' ||
      (query === '(max-width: 980px)' && width <= 980) ||
      (query.includes('(max-width: 700px)') &&
        (width <= 700 || (width <= 980 && height <= 500)))
    return {
      matches,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }
  })
}

function tapTile(
  tile: HTMLElement,
  pointerType: 'touch' | 'pen' = 'touch',
) {
  fireEvent.pointerDown(tile, {
    pointerId: 1,
    pointerType,
    isPrimary: true,
    button: 0,
    clientX: 100,
    clientY: 100,
  })
  fireEvent.pointerUp(tile, {
    pointerId: 1,
    pointerType,
    isPrimary: true,
    button: 0,
    clientX: 100,
    clientY: 100,
  })
  fireEvent.click(tile, { detail: 1 })
}

describe('Milestone 07 UI', () => {
  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState({}, '', '/?mode=standard')
    vi.restoreAllMocks()
  })

  it('starts a quick match immediately when requested by the runtime mode', () => {
    window.history.replaceState({}, '', '/?mode=quick')
    const firstVisit = render(<App />)

    expect(screen.getByTestId('game-map')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '첫 턴 안내' })).toBeVisible()
    expect(screen.getByText('병력 생산·승리')).toBeVisible()
    expect(
      screen.queryByRole('combobox', { name: '지도 크기 선택' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('민간 유닛')).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '발전' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '건설' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '게임 시작' }))
    expect(screen.queryByRole('dialog', { name: '첫 턴 안내' })).not.toBeInTheDocument()
    expect(localStorage.getItem(FIRST_TURN_GUIDE_STORAGE_KEYS.quick)).toBe('1')

    fireEvent.click(screen.getByRole('button', { name: '재시작' }))
    expect(screen.queryByRole('dialog', { name: '첫 턴 안내' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    firstVisit.unmount()
    render(<App />)
    expect(screen.queryByRole('dialog', { name: '첫 턴 안내' })).not.toBeInTheDocument()
  })

  it('switches every quick-match surface to English and persists the choice', () => {
    window.history.replaceState({}, '', '/?mode=quick')
    localStorage.setItem(FIRST_TURN_GUIDE_STORAGE_KEYS.quick, '1')
    localStorage.setItem(QUICK_LOCALE_STORAGE_KEY, 'ko')
    const preservedSave = JSON.stringify({ untouched: true })
    localStorage.setItem('min2world:quick:save', preservedSave)
    const state = createInitialGameState('locale-switch', {
      gameMode: 'quick',
      humanFactionId: 'f1',
    })
    render(<App initialState={{ ...state, turn: 2 }} />)

    expect(document.documentElement.lang).toBe('ko')
    expect(screen.getByRole('button', { name: '재시작' })).toBeVisible()
    expect(
      within(screen.getByRole('banner'))
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['재시작', '저장', '도움말', '언어'])
    const turnBefore = screen.getByLabelText('턴 2').textContent

    fireEvent.click(screen.getByRole('button', { name: '언어' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'English' }))

    expect(document.documentElement.lang).toBe('en')
    expect(localStorage.getItem(QUICK_LOCALE_STORAGE_KEY)).toBe('en')
    expect(screen.getByRole('button', { name: 'Restart' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'End Turn' })).toBeVisible()
    expect(screen.getByLabelText('Turn 2')).toHaveTextContent(turnBefore ?? '')
    expect(screen.getByLabelText(/Azure Dragon Infantry/)).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Help' }))
    expect(screen.getByRole('heading', { name: 'Help' })).toBeVisible()
    expect(screen.getByRole('tab', { name: 'Controls' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Help' }))

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('heading', { name: 'Save Management' })).toBeVisible()
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0])

    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    expect(
      screen.getByRole('alertdialog', { name: 'Restart on a new map?' }),
    ).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Restart on New Map' }),
    ).toBeVisible()
    expect(localStorage.getItem('min2world:quick:save')).toBe(preservedSave)
  }, 20_000)

  it('keeps standard mode Korean and does not show a language switcher', () => {
    localStorage.setItem(QUICK_LOCALE_STORAGE_KEY, 'en')
    renderApp(createInitialGameState('standard-locale', { gameMode: 'standard' }))

    expect(document.documentElement.lang).toBe('ko')
    expect(screen.queryByRole('group', { name: '언어' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Language' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '재시작' })).toBeVisible()
  })

  it('starts and switches quick-match language when access to localStorage is denied', () => {
    window.history.replaceState({}, '', '/?mode=quick')
    // End Turn belongs to the human only when their faction has the initiative.
    vi.spyOn(mapGenerator, 'createRandomMapSeed').mockReturnValue('quick-ai-equal-final-v3-0')
    const getter = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('Storage disabled', 'SecurityError')
    })
    try {
      render(<App />)
      expect(screen.getByTestId('game-map')).toBeVisible()
      expect(document.documentElement.lang).toBe('ko')
      fireEvent.click(screen.getByRole('button', { name: '게임 시작' }))
      fireEvent.click(screen.getByRole('button', { name: '언어' }))
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'English' }))
      expect(document.documentElement.lang).toBe('en')
      expect(screen.getByRole('button', { name: 'End Turn' })).toBeEnabled()
    } finally {
      getter.mockRestore()
    }
  })

  it('loads the previous slot immediately after a failed overwrite', () => {
    const state = createInitialGameState('save-quota', { boardSize: BOARD_SIZE_PRESETS.tiny })
    expect(saveGame({ ...state, turn: 3 }).ok).toBe(true)
    renderApp(state)
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    const panel = within(screen.getByRole('region', { name: '저장 관리' }))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage full', 'QuotaExceededError')
    })
    fireEvent.click(panel.getByRole('button', { name: '저장' }))
    expect(panel.getByRole('alert')).toHaveTextContent('저장 확인 필요')
    expect(panel.getByText('3턴 저장')).toBeVisible()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(panel.getByRole('button', { name: '불러오기' }))
    expect(screen.getByLabelText('턴 3')).toBeVisible()
  })

  it('opens detailed controls from the first-turn guide', () => {
    window.history.replaceState({}, '', '/?mode=quick')
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: '자세히 보기' }))

    expect(screen.queryByRole('dialog', { name: '첫 턴 안내' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '도움말' })).toBeVisible()
    expect(screen.getByRole('tab', { name: '조작' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(localStorage.getItem(FIRST_TURN_GUIDE_STORAGE_KEYS.quick)).toBe('1')
  })

  it('reopens the first-turn guide from Help', () => {
    window.history.replaceState({}, '', '/?mode=quick')
    localStorage.setItem(FIRST_TURN_GUIDE_STORAGE_KEYS.quick, '1')
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: '도움말' }))
    fireEvent.click(screen.getByRole('button', { name: '첫 턴 안내 다시 보기' }))

    expect(screen.queryByRole('heading', { name: '도움말' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '첫 턴 안내' })).toBeVisible()
  })

  it('offers only military production and no management tabs in quick mode', () => {
    const state = createInitialGameState('quick-ui-controls', {
      gameMode: 'quick',
      humanFactionId: 'f1',
    })
    const city = state.sites.find(
      (site) => site.ownerId === state.humanFactionId && site.kind === 'city',
    )!
    const { container } = renderApp(state)

    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        `.map-tile[data-coordinate="${positionKey(city.position)}"]`,
      )!,
    )

    expect(screen.getByRole('tab', { name: '생산' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '발전' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '건설' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: '생산' }))
    expect(screen.queryByText('민간 유닛')).not.toBeInTheDocument()
    expect(container.querySelectorAll('.production-option')).toHaveLength(4)
  })

  it('starts an available two-faction map with the selected size and side', async () => {
    const user = userEvent.setup()
    render(<App />)

    expect(screen.getByRole('heading', { name: 'min2world' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '지도 크기 선택' })).toHaveValue('tiny')
    expect(screen.getByRole('option', { name: '초소형 · 21 × 15' })).toBeEnabled()
    expect(screen.getByRole('option', { name: '소형 · 29 × 21' })).toBeEnabled()
    expect(screen.getByRole('option', { name: '중형 · 41 × 29' })).toBeEnabled()
    expect(screen.queryByRole('slider', { name: '세력 수' })).not.toBeInTheDocument()
    const factionSelect = screen.getByRole('combobox', { name: '세력 선택' })
    expect(factionSelect.querySelectorAll('option')).toHaveLength(2)
    await user.selectOptions(
      screen.getByRole('combobox', { name: '지도 크기 선택' }),
      'small',
    )
    await user.selectOptions(factionSelect, 'f2')
    await user.click(screen.getByRole('button', { name: '게임 시작' }))

    const map = await screen.findByTestId('game-map')
    expect(map.querySelector('.unit-token--f2')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '첫 턴 안내' })).toBeVisible()
    expect(screen.getByText('확장·승리')).toBeVisible()
    expect(localStorage.getItem(FIRST_TURN_GUIDE_STORAGE_KEYS.standard)).toBeNull()
    await user.click(screen.getByRole('button', { name: '게임 시작' }))
    expect(localStorage.getItem(FIRST_TURN_GUIDE_STORAGE_KEYS.standard)).toBe('1')
  })

  it('renders visible keyboard-focusable pointy hex tiles without exposing the seed', () => {
    const { container } = renderApp()
    expect(screen.queryByRole('dialog', { name: '첫 턴 안내' })).not.toBeInTheDocument()
    const map = screen.getByTestId('game-map')
    const tiles = map.querySelectorAll<HTMLButtonElement>('.map-tile')

    expect(tiles.length).toBeGreaterThan(0)
    expect(tiles.length).toBeLessThanOrEqual(HEX_TILE_COUNT)
    expect([...tiles].every((tile) => tile.type === 'button' && !tile.disabled)).toBe(true)
    expect(screen.queryByLabelText('현재 seed')).not.toBeInTheDocument()
    expect(container.querySelectorAll('.site-marker')).toHaveLength(8)
    expect(container.querySelectorAll('[data-site-asset-preview]')).toHaveLength(0)
    expect(container.querySelectorAll('.unit-token')).toHaveLength(10)
    expect(container.querySelectorAll('.unit-token--military')).toHaveLength(6)
    expect(container.querySelectorAll('.unit-token--civilian')).toHaveLength(4)
    expect(
      [...container.querySelectorAll('.unit-token--military')].every(
        (token) => token.getAttribute('data-unit-role') === 'military',
      ),
    ).toBe(true)
    expect(
      [...container.querySelectorAll('.unit-token--civilian')].every(
        (token) => token.getAttribute('data-unit-role') === 'civilian',
      ),
    ).toBe(true)
    expect(container.querySelector('.map-layer--terrain .map-tile')).toBeInTheDocument()
    const voidEdgeShadowLayer = container.querySelector<HTMLElement>(
      '.map-layer--void-edge-shadow',
    )
    const voidEdgeShadowMarkers = voidEdgeShadowLayer?.querySelectorAll(
      '[data-void-edge-shadow-mask]',
    )
    expect(voidEdgeShadowLayer).toHaveAttribute('aria-hidden', 'true')
    expect(voidEdgeShadowMarkers?.length).toBeGreaterThan(0)
    expect(getComputedStyle(voidEdgeShadowLayer!).pointerEvents).toBe('none')
    for (const marker of voidEdgeShadowMarkers ?? []) {
      const mask = Number(marker.getAttribute('data-void-edge-shadow-mask'))
      const sideCount = mask.toString(2).replaceAll('0', '').length
      expect(mask).toBeGreaterThan(0)
      expect(marker.querySelectorAll('.void-edge-shadow-marker__line')).toHaveLength(
        sideCount,
      )
    }
    expect(container.querySelector('.continent-edge-marker')).not.toBeInTheDocument()
    expect(container.querySelector('.map-layer--sites .site-marker')).toBeInTheDocument()
    expect(container.querySelector('.map-layer--units .unit-token')).toBeInTheDocument()
    expect(container.querySelector('.map-layer--units .unit-health-bar')).toBeInTheDocument()
    expect(container.querySelector('.unit-token--selected')).not.toBeInTheDocument()
    expect(container.querySelectorAll('.territory-mark').length).toBeGreaterThan(0)
    expect(
      [...tiles].every((tile) => tile.hasAttribute('data-territory-owner')),
    ).toBe(true)
    expect(container.querySelector('.unit-health-bar')?.closest('.map-tile')).toBeNull()
    expect(container.querySelector('.site-marker')?.closest('.map-tile')).toBeNull()
    const sidebar = screen.getByLabelText('지도 사이드바')
    const minimap = screen.getByTestId('minimap')
    expect(sidebar.firstElementChild).toHaveClass('map-minimap-dock')
    expect(sidebar).toContainElement(minimap)
    expect(Number(minimap.getAttribute('data-territory-count'))).toBeGreaterThan(0)
    expect(container.querySelector('.map-stage')).not.toContainElement(minimap)
    expect(screen.getByLabelText('선택 정보')).toHaveTextContent(
      '지도 타일을 가리키거나 선택하면 상세 정보가 표시됩니다.',
    )
    expect(container.querySelector('.map-minimap-dock__toggle')).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.queryByLabelText('정보 패널')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('부대 정보')).not.toBeInTheDocument()
    const restartButton = screen.getByRole('button', { name: '재시작' })
    const saveButton = screen.getByRole('button', { name: '저장' })
    const helpButton = screen.getByRole('button', { name: '도움말' })
    expect(restartButton).toHaveAttribute('title', '재시작')
    expect(saveButton).toHaveAttribute('title', '저장')
    expect(helpButton).toHaveAttribute('title', '도움말')
    for (const button of [restartButton, saveButton, helpButton]) {
      expect(button).toHaveTextContent('')
      expect(button.querySelector('.app-chrome__icon')).toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: '범례' })).not.toBeInTheDocument()
  }, 20_000)

  it('uses the default arrow over the map, including impassable tiles', () => {
    const state = createInitialGameState('ui-impassable-cursor')
    state.tiles[0].terrain = 'mountain'
    state.tiles[1].terrain = 'water'
    const { container } = renderApp(state)
    const mountain = container.querySelector<HTMLElement>(
      `.map-tile[data-coordinate="${positionKey(state.tiles[0].position)}"]`,
    )!
    const water = container.querySelector<HTMLElement>(
      `.map-tile[data-coordinate="${positionKey(state.tiles[1].position)}"]`,
    )!

    expect(getComputedStyle(container.querySelector('.map-scroll')!).cursor).toBe('default')
    expect(getComputedStyle(mountain).cursor).toBe('default')
    expect(getComputedStyle(water).cursor).toBe('default')
  })

  it('keeps the minimap fallback toggle accessible', () => {
    const { container } = renderApp()

    expect(screen.getByLabelText('미니맵')).toBeInTheDocument()
    const toggle = container.querySelector<HTMLButtonElement>(
      '.map-minimap-dock__toggle',
    )!
    expect(toggle).toHaveAttribute('aria-label', '미니맵 닫기')
    expect(toggle).toHaveTextContent('미니맵')
    expect(toggle.querySelector('.map-minimap-dock__icon')).toBeInTheDocument()
    expect(toggle.querySelectorAll('.map-minimap-dock__icon path')).toHaveLength(1)
    expect(toggle.querySelector('.map-minimap-dock__icon--collapse')).toBeInTheDocument()
    expect(toggle.querySelector('.map-minimap-dock__pin')).not.toBeInTheDocument()
    expect(toggle.querySelector('.map-minimap-dock__icon circle')).toBeNull()
    expect(toggle).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(toggle)

    expect(toggle).toHaveAttribute('aria-label', '미니맵 열기')
    expect(toggle).toHaveTextContent('미니맵')
    expect(toggle.querySelectorAll('.map-minimap-dock__icon path')).toHaveLength(3)
    expect(toggle.querySelector('.map-minimap-dock__icon--collapse')).not.toBeInTheDocument()
    expect(toggle.querySelector('.map-minimap-dock__pin')).not.toBeInTheDocument()
    expect(toggle.querySelector('.map-minimap-dock__icon circle')).toBeNull()
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows distinct high-contrast minimap rings for selected units and sites', () => {
    const state = createInitialGameState('minimap-selection-rings')
    const playerUnit = state.units.find(
      (unit) => unit.factionId === state.humanFactionId,
    )!
    const site = state.sites.find(
      (candidate) =>
        !state.units.some(
          (unit) =>
            positionKey(unit.position) === positionKey(candidate.position),
        ),
    )!
    const { container } = renderApp(state)
    const minimap = screen.getByTestId('minimap')

    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        `.map-tile[data-coordinate="${positionKey(playerUnit.position)}"]`,
      )!,
    )

    const unitRing = minimap.querySelector('.minimap__selection--unit')
    expect(unitRing).toHaveAttribute('data-marker-id', playerUnit.id)
    expect(unitRing?.querySelectorAll('circle')).toHaveLength(2)
    expect(minimap.querySelector('.minimap__selection--site')).toBeNull()
    expect(minimap.querySelector('.minimap__unit--player')).toBeInTheDocument()

    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        `.map-tile[data-coordinate="${positionKey(site.position)}"]`,
      )!,
    )

    const siteRings = minimap.querySelectorAll('.minimap__selection--site')
    expect(minimap.querySelector('.minimap__selection--unit')).toBeNull()
    expect(siteRings).toHaveLength(getSiteOccupiedPositions(site).length)
    expect(
      [...siteRings].every(
        (ring) =>
          ring.getAttribute('data-marker-id')?.startsWith(`${site.id}:`) &&
          ring.querySelectorAll('rect').length === 2,
      ),
    ).toBe(true)
    expect(
      minimap.querySelector(`.minimap__site--${site.ownerId}`),
    ).toBeInTheDocument()
  })

  it('starts with the minimap collapsed on compact screens', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query.includes('max-width'),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }))
    const { container } = renderApp()

    expect(
      container.querySelector('.map-minimap-dock__toggle'),
    ).toHaveAttribute('aria-expanded', 'false')
  })

  it.each([
    [1200, 'true'],
    [900, 'false'],
  ])(
    'keeps the minimap state appropriate when information opens at %ipx',
    (width, expectedMinimapExpanded) => {
      mockViewport(width)
      const state = createInitialGameState(`sidebar-viewport-${width}`)
      const emptyTile = state.tiles.find(
        (tile) =>
          !state.units.some(
            (unit) => positionKey(unit.position) === positionKey(tile.position),
          ) &&
          !state.sites.some(
            (site) => positionKey(site.position) === positionKey(tile.position),
          ),
      )!
      const { container } = renderApp(state)
      const minimapToggle = container.querySelector<HTMLButtonElement>(
        '.map-minimap-dock__toggle',
      )!
      const infoToggle = container.querySelector<HTMLButtonElement>(
        '.mobile-info-sheet__toggle',
      )!

      expect(minimapToggle).toHaveAttribute('aria-expanded', 'true')
      fireEvent.click(
        container.querySelector<HTMLButtonElement>(
          `.map-tile[data-coordinate="${positionKey(emptyTile.position)}"]`,
        )!,
      )

      expect(infoToggle).toHaveAttribute('aria-expanded', 'true')
      expect(minimapToggle).toHaveAttribute(
        'aria-expanded',
        expectedMinimapExpanded,
      )
    },
  )

  it('keeps the minimap and information sheet mutually exclusive at 700px', () => {
    mockViewport(700)
    const state = createInitialGameState('sidebar-viewport-700')
    const emptyTile = state.tiles.find(
      (tile) =>
        !state.units.some(
          (unit) => positionKey(unit.position) === positionKey(tile.position),
        ) &&
        !state.sites.some(
          (site) => positionKey(site.position) === positionKey(tile.position),
        ),
    )!
    const { container } = renderApp(state)
    const minimapToggle = container.querySelector<HTMLButtonElement>(
      '.map-minimap-dock__toggle',
    )!
    const infoToggle = container.querySelector<HTMLButtonElement>(
      '.mobile-info-sheet__toggle',
    )!

    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        `.map-tile[data-coordinate="${positionKey(emptyTile.position)}"]`,
      )!,
    )
    expect(infoToggle).toHaveAttribute('aria-expanded', 'true')
    expect(minimapToggle).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(minimapToggle)
    expect(minimapToggle).toHaveAttribute('aria-expanded', 'true')
    expect(infoToggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows accessible map zoom controls and updates their state', () => {
    renderApp()

    const zoomControls = screen.getByLabelText('지도 확대/축소')
    const zoomIn = within(zoomControls).getByRole('button', {
      name: '지도 확대',
    })
    const zoomOut = within(zoomControls).getByRole('button', {
      name: '지도 축소',
    })

    expect(zoomIn).toBeEnabled()
    expect(zoomOut).toBeEnabled()
    expect(zoomControls.querySelector('.map-zoom-controls__fit')).toBeEnabled()
    expect(screen.getByLabelText('현재 지도 배율')).toHaveTextContent('100%')

    for (let step = 0; step < 5; step += 1) {
      fireEvent.click(zoomIn)
    }

    expect(screen.getByLabelText('현재 지도 배율')).toHaveTextContent('200%')
    expect(zoomIn).toBeDisabled()
    expect(zoomOut).toBeEnabled()
  })

  it.each([
    ['2인용', BOARD_SIZE_PRESETS.tiny],
    ['초소형', BOARD_SIZE_PRESETS.small],
    ['소형', BOARD_SIZE_PRESETS.standard],
  ])('centers the player capital when a %s game does not fit', (_, boardSize) => {
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    const state = createInitialGameState(`center-capital-${boardSize.columns}`, {
      boardSize,
      factionCount: 2,
      humanFactionId: 'f1',
    })
    const capital = state.sites.find(
      (site) => site.capitalFor === state.humanFactionId,
    )!
    const { container } = renderApp(state)
    const mapScroll = container.querySelector<HTMLElement>('.map-scroll')!
    const capitalTile = container.querySelector<HTMLElement>(
      `.map-tile[data-coordinate="${positionKey(capital.position)}"]`,
    )!
    const mapContent = container.querySelector<HTMLElement>('.map-zoom-shell')!

    Object.defineProperties(mapScroll, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
      scrollLeft: { configurable: true, writable: true, value: 0 },
      scrollTop: { configurable: true, writable: true, value: 0 },
    })
    vi.spyOn(mapScroll, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 50,
    } as DOMRect)
    vi.spyOn(capitalTile, 'getBoundingClientRect').mockReturnValue({
      left: 900,
      top: 550,
      width: 58,
      height: 66,
    } as DOMRect)
    vi.spyOn(mapContent, 'getBoundingClientRect').mockReturnValue({
      left: 200,
      top: 100,
      width: 1200,
      height: 900,
    } as DOMRect)

    act(() => {
      for (const frame of frames.splice(0)) frame(0)
    })

    expect(mapScroll.scrollLeft).toBe(429)
    expect(mapScroll.scrollTop).toBe(233)
  })

  it('centers the whole map instead of the capital when it fits the viewport', () => {
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    const state = createInitialGameState('center-whole-map')
    const capital = state.sites.find(
      (site) => site.capitalFor === state.humanFactionId,
    )!
    const { container } = renderApp(state)
    const mapScroll = container.querySelector<HTMLElement>('.map-scroll')!
    const capitalTile = container.querySelector<HTMLElement>(
      `.map-tile[data-coordinate="${positionKey(capital.position)}"]`,
    )!
    const mapContent = container.querySelector<HTMLElement>('.map-zoom-shell')!

    Object.defineProperties(mapScroll, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
      scrollLeft: { configurable: true, writable: true, value: 0 },
      scrollTop: { configurable: true, writable: true, value: 0 },
    })
    vi.spyOn(mapScroll, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 50,
    } as DOMRect)
    vi.spyOn(capitalTile, 'getBoundingClientRect').mockReturnValue({
      left: 900,
      top: 550,
      width: 58,
      height: 66,
    } as DOMRect)
    vi.spyOn(mapContent, 'getBoundingClientRect').mockReturnValue({
      left: 300,
      top: 200,
      width: 600,
      height: 400,
    } as DOMRect)

    act(() => {
      for (const frame of frames.splice(0)) frame(0)
    })

    expect(mapScroll.scrollLeft).toBe(100)
    expect(mapScroll.scrollTop).toBe(50)
  })

  it.each([
    {
      axis: 'horizontal',
      mapWidth: 600,
      mapHeight: 900,
      expectedLeft: 77,
      expectedTop: 274,
    },
    {
      axis: 'vertical',
      mapWidth: 1200,
      mapHeight: 400,
      expectedLeft: 466,
      expectedTop: 61,
    },
  ])(
    'centers the map on the $axis axis when the map already fits that axis',
    ({ mapWidth, mapHeight, expectedLeft, expectedTop }) => {
      const frames: FrameRequestCallback[] = []
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
        frames.push(callback)
        return frames.length
      })
      const state = createInitialGameState(
        `center-capital-single-axis-${mapWidth}-${mapHeight}`,
      )
      const capital = state.sites.find(
        (site) => site.capitalFor === state.humanFactionId,
      )!
      const { container } = renderApp(state)
      const mapScroll = container.querySelector<HTMLElement>('.map-scroll')!
      const capitalTile = container.querySelector<HTMLElement>(
        `.map-tile[data-coordinate="${positionKey(capital.position)}"]`,
      )!
      const mapContent = container.querySelector<HTMLElement>('.map-zoom-shell')!

      Object.defineProperties(mapScroll, {
        clientWidth: { configurable: true, value: 800 },
        clientHeight: { configurable: true, value: 600 },
        scrollLeft: { configurable: true, writable: true, value: 37 },
        scrollTop: { configurable: true, writable: true, value: 41 },
      })
      vi.spyOn(mapScroll, 'getBoundingClientRect').mockReturnValue({
        left: 100,
        top: 50,
      } as DOMRect)
      vi.spyOn(capitalTile, 'getBoundingClientRect').mockReturnValue({
        left: 900,
        top: 550,
        width: 58,
        height: 66,
      } as DOMRect)
      vi.spyOn(mapContent, 'getBoundingClientRect').mockReturnValue({
        left: 240,
        top: 170,
        width: mapWidth,
        height: mapHeight,
      } as DOMRect)

      act(() => {
        for (const frame of frames.splice(0)) frame(0)
      })

      expect(mapScroll.scrollLeft).toBe(expectedLeft)
      expect(mapScroll.scrollTop).toBe(expectedTop)
    },
  )

  it.each([
    {
      edge: 'start',
      tileLeft: 310,
      tileTop: 210,
      expectedLeft: 200,
      expectedTop: 150,
    },
    {
      edge: 'end',
      tileLeft: 1440,
      tileTop: 1030,
      expectedLeft: 600,
      expectedTop: 450,
    },
  ])(
    'stops initial capital centering at the map frame near the $edge edge',
    ({ tileLeft, tileTop, expectedLeft, expectedTop }) => {
      const frames: FrameRequestCallback[] = []
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
        frames.push(callback)
        return frames.length
      })
      const state = createInitialGameState(
        `center-capital-at-frame-${tileLeft}-${tileTop}`,
      )
      const capital = state.sites.find(
        (site) => site.capitalFor === state.humanFactionId,
      )!
      const { container } = renderApp(state)
      const mapScroll = container.querySelector<HTMLElement>('.map-scroll')!
      const capitalTile = container.querySelector<HTMLElement>(
        `.map-tile[data-coordinate="${positionKey(capital.position)}"]`,
      )!
      const mapContent = container.querySelector<HTMLElement>('.map-zoom-shell')!

      Object.defineProperties(mapScroll, {
        clientWidth: { configurable: true, value: 800 },
        clientHeight: { configurable: true, value: 600 },
        scrollLeft: { configurable: true, writable: true, value: 0 },
        scrollTop: { configurable: true, writable: true, value: 0 },
      })
      vi.spyOn(mapScroll, 'getBoundingClientRect').mockReturnValue({
        left: 100,
        top: 50,
      } as DOMRect)
      vi.spyOn(capitalTile, 'getBoundingClientRect').mockReturnValue({
        left: tileLeft,
        top: tileTop,
        width: 58,
        height: 66,
      } as DOMRect)
      vi.spyOn(mapContent, 'getBoundingClientRect').mockReturnValue({
        left: 300,
        top: 200,
        width: 1200,
        height: 900,
      } as DOMRect)

      act(() => {
        for (const frame of frames.splice(0)) frame(0)
      })

      expect(mapScroll.scrollLeft).toBe(expectedLeft)
      expect(mapScroll.scrollTop).toBe(expectedTop)
    },
  )

  it('does not recenter the player capital after ending the turn', () => {
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    const state = createInitialGameState('center-capital-once', {
      boardSize: BOARD_SIZE_PRESETS.tiny,
      factionCount: 2,
      humanFactionId: 'f1',
    })
    const { container } = renderApp(state)
    const mapScroll = container.querySelector<HTMLElement>('.map-scroll')!

    act(() => {
      for (const frame of frames.splice(0)) frame(0)
    })
    mapScroll.scrollLeft = 321
    mapScroll.scrollTop = 123

    fireEvent.click(screen.getByRole('button', { name: '턴 종료' }))

    expect(frames).toHaveLength(0)
    expect(mapScroll.scrollLeft).toBe(321)
    expect(mapScroll.scrollTop).toBe(123)
  })

  it('shows unit and terrain details as a sidebar preview on hover', () => {
    const state = createInitialGameState('ui-sidebar-preview')
    const enemy = state.units.find((unit) => unit.factionId === 'enemy')!
    const enemyTile = state.tiles.find(
      (tile) => positionKey(tile.position) === positionKey(enemy.position),
    )!
    enemyTile.terrain = 'forest'
    const { container } = renderApp(state)
    const tile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(enemy.position)}"]`,
    )!

    hoverTile(tile)

    const preview = screen.getByLabelText('지도 정보 미리보기')
    expect(preview).toHaveTextContent(enemy.name)
    expect(preview).toHaveTextContent('붉은 제국')
    expect(preview).toHaveTextContent('체력')
    expect(preview).toHaveTextContent('숲')
    expect(preview).toHaveTextContent('이동 비용')
    expect(preview).toHaveTextContent('2')
    expect(preview).toHaveTextContent('방어 보정치')
    expect(
      within(preview).getByText('방어 보정치').nextElementSibling,
    ).toHaveTextContent(/^3$/)
    expect(screen.queryByLabelText('부대 정보')).not.toBeInTheDocument()

    fireEvent.pointerLeave(tile, { pointerType: 'mouse' })

    expect(screen.queryByLabelText('지도 정보 미리보기')).not.toBeInTheDocument()
    expect(screen.getByLabelText('선택 정보')).toHaveTextContent(
      '지도 타일을 가리키거나 선택하면 상세 정보가 표시됩니다.',
    )
  })

  it('pins empty terrain details in the sidebar after a click', () => {
    const state = createInitialGameState('ui-terrain-info')
    const plain = state.tiles.find(
      (tile) =>
        tile.terrain === 'plain' &&
        !state.units.some(
          (unit) =>
            unit.position.q === tile.position.q &&
            unit.position.r === tile.position.r,
        ) &&
        !state.sites.some(
          (site) =>
            site.position.q === tile.position.q &&
            site.position.r === tile.position.r,
        ),
    )!
    const { container } = renderApp(state)
    const tile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(plain.position)}"]`,
    )!

    fireEvent.click(tile)

    const info = screen.getByLabelText('타일 정보')
    const mapTerrainImage = tile.querySelector<HTMLImageElement>(
      '[data-terrain-icon]',
    )!
    const infoTerrainImage = info.querySelector<HTMLImageElement>(
      '[data-terrain-icon]',
    )!
    expect(info).toHaveTextContent('평지')
    expect(infoTerrainImage.getAttribute('src')).toBe(
      mapTerrainImage.getAttribute('src'),
    )
    expect(infoTerrainImage).toHaveAttribute(
      'data-terrain-variant',
      mapTerrainImage.dataset.terrainVariant,
    )
    expect(within(info).queryByText('지형', { selector: 'dt' })).not.toBeInTheDocument()
    expect(info).not.toHaveTextContent('좌표')
    expect(info).toHaveTextContent('이동 비용')
    expect(info).toHaveTextContent('소유자')
    expect(info).not.toHaveTextContent('영토')
    expect(info).toHaveTextContent('1')
    expect(info).not.toHaveTextContent('방어 보정치')
    expect(tile).toHaveAttribute('data-territory-owner')
    expect(tile.getAttribute('aria-label')).toMatch(/영토|미편입 지역/)
    expect(tile).toHaveClass('map-tile--inspected')
    expect(screen.queryByLabelText('부대 정보')).not.toBeInTheDocument()

    const enemy = state.units.find((unit) => unit.factionId === 'enemy')!
    const enemyTile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(enemy.position)}"]`,
    )!
    hoverTile(enemyTile)

    expect(screen.queryByLabelText('지도 정보 미리보기')).not.toBeInTheDocument()
    expect(screen.getByLabelText('타일 정보')).toHaveTextContent('평지')

    fireEvent.click(screen.getByRole('button', { name: '타일 정보 닫기' }))
    expect(screen.queryByLabelText('타일 정보')).not.toBeInTheDocument()
    expect(tile).not.toHaveClass('map-tile--inspected')
    expect(
      container.querySelector('.mobile-info-sheet__toggle'),
    ).toHaveAttribute('aria-expanded', 'false')
  })

  it('omits ownership from terrain information when a tile has no owner', () => {
    const state = createInitialGameState('ui-unowned-terrain-info')
    state.sites = []
    state.units = []
    const { container } = renderApp(state)
    const tile = container.querySelector<HTMLButtonElement>('.map-tile')!

    fireEvent.click(tile)

    const info = screen.getByLabelText('타일 정보')
    expect(within(info).queryByText('소유자', { selector: 'dt' })).not.toBeInTheDocument()
  })

  it('shows the unit icon instead of the terrain image for inspected enemy units', () => {
    const state = createInitialGameState('ui-enemy-unit-info-icon')
    const enemy = state.units.find((unit) => unit.factionId === 'enemy')!
    const { container } = renderApp(state)
    const tile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(enemy.position)}"]`,
    )!

    fireEvent.click(tile)

    const info = screen.getByLabelText('타일 정보')
    expect(info.querySelector(`[data-unit-icon="${enemy.type}"]`)).toBeInTheDocument()
    expect(info.querySelector('[data-terrain-icon]')).not.toBeInTheDocument()
    expect(within(info).queryByText('이동', { selector: 'dt' })).not.toBeInTheDocument()
    expect(within(info).queryByText('상태', { selector: 'dt' })).not.toBeInTheDocument()
    expect(info).toHaveTextContent('지형')
  })

  it('keeps selected unit information while hovering an attack target', () => {
    const initial = createInitialGameState('ui-attack-target-preview')
    const attacker: Unit = {
      ...initial.units.find((unit) => unit.factionId === 'player')!,
      id: 'tooltip-archer',
      type: 'archer',
      position: { q: 0, r: 0 },
      hasActed: false,
    }
    const defender: Unit = {
      ...initial.units.find((unit) => unit.factionId === 'enemy')!,
      id: 'tooltip-target',
      position: { q: 1, r: 0 },
    }
    const state = {
      ...initial,
      selectedUnitId: attacker.id,
      units: [attacker, defender],
    }
    const { container } = renderApp(state)
    const targetTile = container.querySelector<HTMLButtonElement>(
      `[data-coordinate="${positionKey(defender.position)}"]`,
    )!

    expect(screen.getByLabelText('부대 정보')).toHaveTextContent(attacker.name)

    hoverTile(targetTile)
    expect(screen.getByLabelText('부대 정보')).toHaveTextContent(attacker.name)
    expect(screen.queryByLabelText('지도 정보 미리보기')).not.toBeInTheDocument()
  })

  it('ends the turn with keyboard Enter instead of selecting a focused map tile', async () => {
    const user = userEvent.setup()
    const state = createInitialGameState('ui-keyboard')
    const player = state.units.find((unit) => unit.factionId === 'player')!
    const { container } = renderApp(state)
    const tile = container.querySelector<HTMLButtonElement>(
      `[data-coordinate="${positionKey(player.position)}"]`,
    )!
    const endTurnButton = screen.getByRole('button', { name: '턴 종료' })

    tile.focus()
    await user.keyboard('{Enter}')

    expect(tile).toHaveAttribute('aria-pressed', 'false')
    expect(container.querySelectorAll('[data-reachable="true"]')).toHaveLength(0)
    expect(endTurnButton).toBeDisabled()
  })

  it('ends the turn when Enter is pressed outside a map tile', () => {
    renderApp()
    const endTurnButton = screen.getByRole('button', { name: '턴 종료' })
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    })

    fireEvent(window, event)

    expect(event.defaultPrevented).toBe(true)
    expect(endTurnButton).toBeDisabled()
  })

  it('collapses overlay information without clearing its selection', async () => {
    mockViewport(900)
    const user = userEvent.setup()
    const state = createInitialGameState('sidebar-collapse-selection')
    const player = state.units.find((unit) => unit.factionId === 'player')!
    const { container } = renderApp(state)
    const playerTile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(player.position)}"]`,
    )!
    const infoToggle = container.querySelector<HTMLButtonElement>(
      '.mobile-info-sheet__toggle',
    )!

    await user.click(playerTile)
    expect(infoToggle).toHaveAttribute('aria-expanded', 'true')

    await user.click(infoToggle)
    expect(infoToggle).toHaveAttribute('aria-expanded', 'false')
    expect(playerTile).toHaveAttribute('aria-pressed', 'true')

    await user.click(infoToggle)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(infoToggle).toHaveAttribute('aria-expanded', 'false')
    expect(playerTile).toHaveAttribute('aria-pressed', 'true')
  })

  it('moves the selected unit onto a reachable axial cell with right-click', async () => {
    const user = userEvent.setup()
    const state = createInitialGameState('ui-move')
    const player = state.units.find((unit) => unit.factionId === 'player')!
    const { container } = renderApp(state)
    await user.click(container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(player.position)}"]`,
    )!)
    expect(
      container.querySelector('.mobile-info-sheet__toggle'),
    ).toHaveAttribute('aria-expanded', 'true')
    const destination = container.querySelector<HTMLButtonElement>('[data-reachable="true"]')!
    const destinationKey = destination.dataset.coordinate

    fireEvent.contextMenu(destination)
    expect(container.querySelector(`[data-unit-id="${player.id}"]`)).toHaveAttribute(
      'data-coordinate',
      destinationKey,
    )
  })

  it.each([
    { type: 'cavalry', remaining: 4, message: '적 통제 구역 · 이동 정지 · 공격 가능' },
    { type: 'builder', remaining: 2, message: '적 통제 구역 · 이동 정지' },
    { type: 'cavalry', remaining: 1, message: null },
  ] as const)('shows the stop reason for $type with $remaining movement', ({ type, remaining, message }) => {
    vi.useFakeTimers()
    try {
      const initial = createInitialGameState('zone-stop-notice')
      const rider = {
        ...initial.units.find(unit => unit.factionId === initial.humanFactionId)!,
        type, position: { q: 0, r: 0 }, movementRemaining: remaining,
      }
      const guard = {
        ...initial.units.find(unit => unit.factionId !== rider.factionId)!,
        type: 'infantry' as const, position: { q: 2, r: 0 },
      }
      const { container } = renderApp({
        ...initial, selectedUnitId: rider.id, units: [rider, guard],
        sites: initial.sites.filter(site => site.capitalFor),
        tiles: initial.tiles.map(tile => ({ ...tile, terrain: 'plain' })),
      })
      fireEvent.contextMenu(container.querySelector('.map-tile[data-coordinate="1,0"]')!)
      act(() => vi.advanceTimersByTime(1))
      expect(container.querySelector('.unit-token--selected')).toHaveAttribute('data-coordinate', '1,0')
      expect(container.querySelector('.movement-stop-notice')?.textContent ?? null).toBe(message)
      act(() => vi.advanceTimersByTime(1600))
      expect(container.querySelector('.movement-stop-notice')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not move on left-click of a reachable cell', async () => {
    const user = userEvent.setup()
    const state = createInitialGameState('ui-move-left')
    const player = state.units.find((unit) => unit.factionId === 'player')!
    const { container } = renderApp(state)
    await user.click(container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(player.position)}"]`,
    )!)
    const destination = container.querySelector<HTMLButtonElement>('[data-reachable="true"]')!
    const originKey = positionKey(player.position)

    await user.click(destination)
    expect(container.querySelector(`[data-unit-id="${player.id}"]`)).toHaveAttribute(
      'data-coordinate',
      originKey,
    )
    expect(container.querySelectorAll('[data-reachable="true"]').length).toBeGreaterThan(0)
  })

  it.each(['touch', 'pen'] as const)(
    'moves directly on a reachable-cell %s tap and keeps unit information collapsed',
    (pointerType) => {
      mockViewport(700)
      const state = createInitialGameState(`ui-move-${pointerType}-tap`)
      const player = state.units.find((unit) => unit.factionId === 'player')!
      const { container } = renderApp(state)
      const playerTile = container.querySelector<HTMLButtonElement>(
        `.map-tile[data-coordinate="${positionKey(player.position)}"]`,
      )!

      tapTile(playerTile, pointerType)

      const infoToggle = container.querySelector<HTMLButtonElement>(
        '.mobile-info-sheet__toggle',
      )!
      expect(playerTile).toHaveAttribute('aria-pressed', 'true')
      expect(infoToggle).toHaveAttribute('aria-expanded', 'false')

      const destination = container.querySelector<HTMLButtonElement>(
        '[data-reachable="true"]',
      )!
      const destinationKey = destination.dataset.coordinate
      tapTile(destination, pointerType)

      expect(container.querySelector(`[data-unit-id="${player.id}"]`)).toHaveAttribute(
        'data-coordinate',
        destinationKey,
      )
    },
  )

  it('does not move directly when a reachable cell is keyboard-activated', async () => {
    const user = userEvent.setup()
    const state = createInitialGameState('ui-move-keyboard-command')
    const player = state.units.find((unit) => unit.factionId === 'player')!
    const { container } = renderApp(state)
    await user.click(container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(player.position)}"]`,
    )!)
    const destination = container.querySelector<HTMLButtonElement>(
      '[data-reachable="true"]',
    )!
    const originKey = positionKey(player.position)

    fireEvent.click(destination, { detail: 0 })

    expect(container.querySelector(`[data-unit-id="${player.id}"]`)).toHaveAttribute(
      'data-coordinate',
      originKey,
    )
  })

  it('does not treat a touch drag ending on a reachable cell as a move tap', () => {
    mockViewport(700)
    const state = createInitialGameState('ui-move-touch-drag')
    const player = state.units.find((unit) => unit.factionId === 'player')!
    const { container } = renderApp(state)
    const playerTile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(player.position)}"]`,
    )!
    tapTile(playerTile)
    const destination = container.querySelector<HTMLButtonElement>(
      '[data-reachable="true"]',
    )!
    const originKey = positionKey(player.position)

    fireEvent.pointerDown(destination, {
      pointerId: 2,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
      clientX: 100,
      clientY: 100,
    })
    fireEvent.pointerMove(destination, {
      pointerId: 2,
      pointerType: 'touch',
      isPrimary: true,
      buttons: 1,
      clientX: 120,
      clientY: 120,
    })
    fireEvent.pointerUp(destination, {
      pointerId: 2,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
      clientX: 120,
      clientY: 120,
    })
    fireEvent.click(destination, { detail: 1 })

    expect(container.querySelector(`[data-unit-id="${player.id}"]`)).toHaveAttribute(
      'data-coordinate',
      originKey,
    )
  })

  it('attacks an enemy unit by touch while move mode is active', () => {
    vi.useFakeTimers()
    const initial = createInitialGameState('ui-touch-attack-in-move-mode')
    const attacker: Unit = {
      ...initial.units.find((unit) => unit.factionId === 'player')!,
      id: 'touch-attacker',
      hp: 1,
      type: 'infantry',
      position: { q: 0, r: 0 },
      hasActed: false,
      movementRemaining: 2,
    }
    const defender: Unit = {
      ...initial.units.find((unit) => unit.factionId === 'enemy')!,
      id: 'touch-defender',
      hp: 1,
      position: { q: 1, r: 0 },
    }
    const state = {
      ...initial,
      selectedUnitId: attacker.id,
      units: [attacker, defender],
      tiles: initial.tiles.map((tile) => ({ ...tile, terrain: 'plain' as const })),
    }
    const { container } = renderApp(state)
    fireEvent.click(
      within(screen.getByRole('toolbar', { name: '유닛 메뉴' })).getByRole(
        'button',
        { name: '이동' },
      ),
    )
    const target = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(defender.position)}"]`,
    )!

    expect(target).toHaveAttribute('data-attackable', 'true')
    act(() => target.focus())
    tapTile(target)
    const preview = combatPreview()
    expect(within(preview).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(container.querySelector('main')).not.toHaveAttribute('inert')
    expect(screen.getByRole('button', { name: '턴 종료' })).toBeEnabled()
    expect(target).toHaveAttribute('data-combat-target', 'true')
    expect(within(preview).getAllByText('HP 1 → 0 · 피해 1')).toHaveLength(2)
    expect(preview).toHaveTextContent(`${attacker.name} 전멸`)
    expect(preview).toHaveTextContent(`${defender.name} 전멸`)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(preview).not.toBeInTheDocument()
    expect(target).not.toHaveAttribute('data-combat-target')
    expect(target).toHaveFocus()
    expect(container.querySelector('.unit-token--selected')).toHaveAttribute('data-unit-id', attacker.id)
    expect(container.querySelector('.unit-token--selected')).toHaveAttribute('data-health', '1/100')
    expect(screen.getByLabelText('부대 이동')).toBeInTheDocument()
    tapTile(target)
    expect(combatPreview()).toBeInTheDocument()
    tapTile(target)
    expect(container.querySelector(`[data-unit-id="${attacker.id}"]`))
      .toHaveClass('unit-token--striking')
    act(() => vi.advanceTimersByTime(70))
    expect(container.querySelectorAll('.unit-token')).toHaveLength(0)
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('enters attack mode from the unit menu and attacks the selected target', () => {
    vi.useFakeTimers()
    const initial = createInitialGameState('ui-attack-command')
    const attacker: Unit = {
      ...initial.units.find((unit) => unit.factionId === 'player')!,
      id: 'command-attacker',
      type: 'infantry',
      position: { q: 0, r: 0 },
      hasActed: false,
      movementRemaining: 2,
    }
    const defender: Unit = {
      ...initial.units.find((unit) => unit.factionId === 'enemy')!,
      id: 'command-defender',
      position: { q: 1, r: 0 },
    }
    const second = { ...defender, id: 'second-target', name: '두 번째 대상', hp: 1, position: { q: 0, r: 1 } }
    const state = {
      ...initial,
      selectedUnitId: attacker.id,
      units: [attacker, defender, second],
      tiles: initial.tiles.map((tile) => ({ ...tile, terrain: 'plain' as const })),
    }
    const { container } = renderApp(state)
    const attackButton = within(
      screen.getByRole('toolbar', { name: '유닛 메뉴' }),
    ).getByRole('button', { name: '공격' })

    const mapOverlay = container.querySelector('.map-stage > .combat-overlay')
    expect(mapOverlay).toBeEmptyDOMElement()
    expect(attackButton).toBeEnabled()
    const emptyTile = container.querySelector<HTMLButtonElement>('[data-reachable="true"]')!
    fireEvent.click(attackButton)
    expect(attackButton).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('부대 공격')).toHaveTextContent(
      '우클릭해 공격하세요.',
    )
    expect(
      container.querySelector('.mobile-info-sheet__toggle'),
    ).toHaveAttribute('aria-expanded', 'false')
    expect(container.querySelector('[data-zone-of-control]')).toBeNull()
    expect(container.querySelector('.map-tile--zoc')).toBeNull()
    expect(container.querySelectorAll('[data-reachable="true"]')).toHaveLength(0)
    expect(container.querySelectorAll('.reachable-area-mark')).toHaveLength(0)
    fireEvent.contextMenu(emptyTile)
    expect(container.querySelector('.unit-token--selected')).toHaveAttribute('data-coordinate', positionKey(attacker.position))
    expect(screen.getByLabelText('부대 정보')).toHaveTextContent('2 / 2')
    expect(
      container.querySelector(
        `.map-tile[data-coordinate="${positionKey(defender.position)}"]`,
      ),
    ).toHaveAttribute('data-attackable', 'true')
    expect(container.querySelector(`[data-unit-id="${defender.id}"]`)?.parentElement)
      .toHaveClass('map-overlay-cell--attackable')

    const firstTile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(defender.position)}"]`,
    )!
    const attackCursor = getComputedStyle(firstTile).cursor
    expect(attackCursor).toMatch(/^url\(.+crosshair$/)
    const pointer = { button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse' }
    fireEvent.pointerDown(firstTile, { ...pointer, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(firstTile, { ...pointer, clientX: 110, clientY: 100 })
    expect(getComputedStyle(firstTile).cursor).toBe('move')
    fireEvent.pointerUp(firstTile, pointer)
    expect(getComputedStyle(firstTile).cursor).toBe(attackCursor)
    act(() => vi.advanceTimersByTime(0))
    hoverTile(firstTile)
    expect(mapOverlay).toContainElement(combatPreview())
    expect(combatPreview()).toHaveTextContent(defender.name)
    fireEvent.click(firstTile, { detail: 1 })
    expect(container.querySelector('.unit-token--striking')).toBeNull()
    fireEvent.pointerLeave(firstTile, { pointerType: 'mouse' })
    expect(screen.queryByLabelText('전투 결과 미리보기')).not.toBeInTheDocument()
    const secondTile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(second.position)}"]`,
    )!
    hoverTile(secondTile)
    expect(combatPreview()).toHaveTextContent(second.name)
    expect(combatPreview()).not.toHaveTextContent(defender.name)
    expect(container.querySelectorAll('[data-combat-target="true"]')).toHaveLength(1)
    expect(secondTile).toHaveAttribute('data-combat-target', 'true')
    expect(container.querySelector('.unit-token--striking')).toBeNull()
    hoverTile(firstTile)
    fireEvent.contextMenu(secondTile)
    expect(screen.queryByLabelText('부대 공격')).not.toBeInTheDocument()
    expect(container.querySelector(`[data-unit-id="${attacker.id}"]`))
      .toHaveClass('unit-token--striking')
    act(() => vi.advanceTimersByTime(70))
    expect(container.querySelector(`[data-unit-id="${second.id}"]`)).toBeNull()
    expect(container.querySelector(`[data-unit-id="${defender.id}"]`)).toHaveAttribute('data-health', '100/100')
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('attacks an enemy site by touch tap', () => {
    vi.useFakeTimers()
    const initial = createInitialGameState('ui-touch-site-attack')
    const capital = initial.sites.find((site) => site.capitalFor === 'enemy')!
    const attacker: Unit = {
      id: 'touch-site-attacker',
      name: 'touch site attacker',
      factionId: 'player',
      type: 'archer',
      position: getHexNeighbors(capital.position)[0],
      hp: 100,
      maxHp: 100,
      movementRemaining: 2,
      hasActed: false,
    }
    const state = {
      ...initial,
      selectedUnitId: attacker.id,
      units: [attacker],
      tiles: initial.tiles.map((tile) =>
        positionKey(tile.position) === positionKey(capital.position)
          ? { ...tile, terrain: 'plain' as const }
          : tile,
      ),
    }
    const { container } = renderApp(state)
    const target = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(capital.position)}"]`,
    )!

    expect(target).toHaveAttribute('data-attackable-site', 'true')
    expect(container.querySelector(`[data-site-id="${capital.id}"]`)?.parentElement)
      .toHaveClass('map-overlay-cell--attackable')
    tapTile(target)
    expect(combatPreview()).toHaveTextContent(capital.name)
    tapTile(target)
    expect(container.querySelector('[data-testid="arrow-volley"]'))
      .toBeInTheDocument()
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('moves onto a reachable cell after entering move mode', async () => {
    const user = userEvent.setup()
    const state = createInitialGameState('ui-move-command')
    const player = state.units.find((unit) => unit.factionId === 'player')!
    const { container } = renderApp(state)
    await user.click(container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(player.position)}"]`,
    )!)
    const destination = container.querySelector<HTMLButtonElement>('[data-reachable="true"]')!
    const destinationKey = destination.dataset.coordinate
    const unitMenu = screen.getByRole('toolbar', { name: '유닛 메뉴' })
    const moveButton = within(unitMenu).getByRole('button', { name: '이동' })

    await user.click(moveButton)
    expect(moveButton).toHaveAttribute('aria-pressed', 'true')
    expect(
      container.querySelector('.mobile-info-sheet__toggle'),
    ).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByLabelText('부대 이동')).toHaveTextContent(
      '금색 타일을 선택하세요.',
    )

    await user.click(destination)
    expect(container.querySelector(`[data-unit-id="${player.id}"]`)).toHaveAttribute(
      'data-coordinate',
      destinationKey,
    )
    expect(screen.queryByLabelText('부대 이동')).not.toBeInTheDocument()
    expect(
      within(screen.getByRole('toolbar', { name: '유닛 메뉴' })).getByRole(
        'button',
        { name: '이동' },
      ),
    ).toHaveAttribute('aria-pressed', 'false')
  })

  it('cancels move mode with Escape without clearing the unit selection', async () => {
    const user = userEvent.setup()
    const state = createInitialGameState('ui-move-command-cancel')
    const player = state.units.find((unit) => unit.factionId === 'player')!
    const { container } = renderApp(state)
    const playerTile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(player.position)}"]`,
    )!
    await user.click(playerTile)
    const moveButton = within(
      screen.getByRole('toolbar', { name: '유닛 메뉴' }),
    ).getByRole('button', { name: '이동' })
    await user.click(moveButton)

    await user.keyboard('{Escape}')

    expect(screen.queryByLabelText('부대 이동')).not.toBeInTheDocument()
    expect(moveButton).toHaveAttribute('aria-pressed', 'false')
    expect(playerTile).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('부대 정보')).toBeInTheDocument()
    expect(
      container.querySelector('.mobile-info-sheet__toggle'),
    ).toHaveAttribute('aria-expanded', 'true')
  })

  it('disables the move command when no reachable cells remain', () => {
    const state = createInitialGameState('ui-move-command-disabled')
    const player = state.units.find((unit) => unit.factionId === 'player')!
    player.movementRemaining = 0
    player.hasActed = true
    state.selectedUnitId = player.id

    renderApp(state)

    expect(
      within(screen.getByRole('toolbar', { name: '유닛 메뉴' })).getByRole(
        'button',
        { name: '이동' },
      ),
    ).toBeDisabled()
  })

  it('starts a new random map directly without exposing a restart submenu or seed controls', () => {
    renderApp(
      createInitialGameState('ui-random-restart', {
        boardSize: BOARD_SIZE_PRESETS.tiny,
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: '재시작' }))
    expect(screen.queryByText('MAP SEED')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('현재 seed')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: '새 랜덤 지도로 재시작' }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '재시작' })).not.toHaveAttribute(
      'aria-expanded',
    )
  })

  it('asks before replacing a game that has progressed', () => {
    const state = createInitialGameState('progress', {
      boardSize: BOARD_SIZE_PRESETS.tiny,
    })
    state.turn = 2
    renderApp(state)

    fireEvent.click(screen.getByRole('button', { name: '재시작' }))

    expect(
      screen.getByRole('alertdialog', { name: '새 지도로 재시작할까요?' }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('턴 2')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '취소' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByLabelText('턴 2')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '재시작' }))
    fireEvent.click(screen.getByRole('button', { name: '새 지도로 재시작' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByLabelText('턴 1')).toBeInTheDocument()
  })

  it.each(['quick', 'standard'] as const)('cycles through %s units and waits without ending the turn', (gameMode) => {
    const initial = createInitialGameState('cycle-and-wait', { gameMode, boardSize: BOARD_SIZE_PRESETS.tiny })
    const [first, spent, last] = initial.units.filter((unit) => unit.factionId === 'f1')
    const state = {
      ...initial,
      activeFactionId: initial.humanFactionId,
      units: [first, { ...spent, hasActed: true, movementRemaining: 0 }, last],
      tiles: initial.tiles.map((tile) => ({ ...tile, terrain: 'plain' as const })),
    }
    const { container } = renderApp(state)
    const next = screen.getByRole('button', { name: /다음 부대 선택/ })
    const selected = () => container.querySelector('.unit-token--selected')?.getAttribute('data-unit-id')
    const completed = () => Array.from(
      container.querySelectorAll('.unit-token--acted'),
      (token) => token.getAttribute('data-unit-id'),
    )
    expect(completed()).toEqual([spent.id])
    expect(next).toHaveTextContent('다음 부대 · 2')
    fireEvent.click(next)
    expect(selected()).toBe(first.id)
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: '이동' }))
    expect(screen.getByLabelText('부대 이동')).toBeInTheDocument()
    fireEvent.click(next)
    expect(screen.queryByLabelText('부대 이동')).not.toBeInTheDocument()
    expect(selected()).toBe(last.id)
    fireEvent.click(next)
    expect(selected()).toBe(first.id)
    fireEvent.click(container.querySelector(`.map-tile[data-coordinate="${positionKey(spent.position)}"]`)!)
    expect(screen.getByRole('button', { name: '대기' })).toBeDisabled()
    fireEvent.click(next)
    expect(selected()).toBe(last.id)
    fireEvent.click(screen.getByRole('button', { name: '대기' }))
    expect(selected()).toBe(first.id)
    expect(next).toHaveTextContent('다음 부대 · 1')
    fireEvent.click(next)
    expect(selected()).toBe(first.id)
    const scroll = container.querySelector<HTMLElement>('.map-scroll')!
    scroll.scrollLeft = 67
    fireEvent.click(screen.getByRole('button', { name: '대기' }))
    expect(selected()).toBeUndefined()
    expect(next).toBeDisabled()
    expect(next).toHaveTextContent('다음 부대 · 0')
    expect(completed().sort()).toEqual([first.id, spent.id, last.id].sort())
    expect(scroll.scrollLeft).toBe(67)
    expect(screen.getByRole('button', { name: '턴 종료' })).toBeEnabled()
  })

  it('keeps a first-turn construction order and its cost when restart is dismissed', () => {
    const state = createInitialGameState('first-turn-construction', { boardSize: BOARD_SIZE_PRESETS.tiny })
    const city = state.sites.find((site) => site.capitalFor === state.humanFactionId)!
    const { container } = renderApp(state)
    fireEvent.click(container.querySelector(`.map-tile[data-coordinate="${positionKey(city.position)}"]`)!)
    fireEvent.click(screen.getByRole('tab', { name: '건설' }))
    fireEvent.click(screen.getByRole('button', { name: /곡창.*15 자원/ }))

    const restart = screen.getByRole('button', { name: '재시작' })
    fireEvent.click(restart)
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '취소' }))
    expect(screen.getByText('곡창 건설 중')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '건설 취소' }))
    fireEvent.click(restart)
    expect(screen.getByRole('alertdialog')).toBeVisible()
  })

  it('keeps an AI construction queue read-only during its own turn', () => {
    const state = createInitialGameState('opponent-construction', { boardSize: BOARD_SIZE_PRESETS.tiny })
    const city = state.sites.find((site) => site.capitalFor === 'f2')!
    city.constructionQueue = { buildingId: 'wall', startedTurn: 1, turnsRemaining: 2 }
    const { container } = renderApp({ ...state, activeFactionId: 'f2' })
    fireEvent.click(container.querySelector(`.map-tile[data-coordinate="${positionKey(city.position)}"]`)!)
    fireEvent.click(screen.getByRole('tab', { name: '건설' }))
    const cancel = screen.getByRole('button', { name: '건설 취소' })
    expect(cancel).toBeDisabled()
    fireEvent.click(cancel)
    expect(screen.getByText('성벽 건설 중')).toBeVisible()
  })

  it('opens city information before offering production from an owned stronghold', async () => {
    const user = userEvent.setup()
    const state = createInitialGameState('ui-production')
    const stronghold = state.sites.find(
      (site) => site.ownerId === 'player' && site.kind === 'city',
    )!
    const { container } = renderApp(state)

    expect(container.querySelector('.production-card')).toBeNull()

    const strongholdTile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(stronghold.position)}"]`,
    )!
    await user.click(strongholdTile)

    const cityInfo = screen.getByLabelText('거점 정보')
    const cityMenu = screen.getByRole('tablist', { name: '거점 메뉴' })
    expect(cityInfo).toBeVisible()
    expect(screen.getByLabelText('지도 사이드바')).toContainElement(
      cityInfo,
    )
    expect(
      cityInfo.compareDocumentPosition(cityMenu) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(within(cityInfo).getByText(stronghold.name)).toBeVisible()
    expect(cityInfo).toHaveTextContent('체력120/120')
    expect(cityInfo).toHaveTextContent('방어력55')
    expect(screen.getByRole('tab', { name: /건설/ })).toBeEnabled()
    expect(screen.queryByText('미구현')).not.toBeInTheDocument()
    expect(container.querySelector('.production-card')).toBeNull()

    await user.click(screen.getByRole('tab', { name: '생산' }))
    expect(screen.queryByRole('combobox', { name: '생산 거점' })).not.toBeInTheDocument()
    expect(
      cityMenu.compareDocumentPosition(screen.getByLabelText('부대 생산')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    const options = container.querySelectorAll<HTMLButtonElement>('.production-option')
    expect(options).toHaveLength(6)
    const civilianGroup = within(screen.getByLabelText('부대 생산'))
      .getByText('민간 유닛')
      .closest('section')!
    expect(civilianGroup.querySelectorAll('.production-option')).toHaveLength(2)
    expect(civilianGroup).toHaveTextContent('비전투')
    expect(civilianGroup).not.toHaveTextContent('사거리')
    await user.click(options[0])

    expect(
      container.querySelector('.mobile-info-sheet__toggle'),
    ).toHaveAttribute('aria-expanded', 'false')
    expect(container.querySelector('.production-card')).toBeNull()
    const deploymentBar = screen.getByLabelText('부대 배치')
    expect(deploymentBar).toHaveTextContent(
      '청록색 타일을 선택하세요.',
    )
    expect(deploymentBar.parentElement).toHaveClass('status-bar-slot')
    expect(deploymentBar.parentElement).toContainElement(
      container.querySelector('.status-bar'),
    )

    const destination = container.querySelector<HTMLButtonElement>('[data-deployable="true"]')!
    await user.click(destination)

    expect(container.querySelectorAll('.unit-token')).toHaveLength(11)
    expect(container.querySelector('.status-bar')).toHaveTextContent('10')
    expect(screen.queryByLabelText('부대 배치')).not.toBeInTheDocument()
    expect(container.querySelector('.production-card')).toBeNull()
    expect(screen.getByLabelText('선택 정보')).toHaveTextContent(
      '지도 타일을 가리키거나 선택하면 상세 정보가 표시됩니다.',
    )
    expect(container.querySelector('.map-tile[aria-pressed="true"]')).toBeNull()
    expect(container.querySelector('[data-site-selected="true"]')).toBeNull()
  })

  it('clears a selected site when its information panel is closed', async () => {
    mockViewport(900)
    const user = userEvent.setup()
    const state = createInitialGameState('sidebar-site-close')
    const site = state.sites.find(
      (candidate) => candidate.ownerId === state.humanFactionId,
    )!
    const { container } = renderApp(state)
    const tile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(site.position)}"]`,
    )!

    await user.click(tile)
    expect(tile).toHaveAttribute('data-site-selected', 'true')

    await user.click(screen.getByRole('button', { name: '거점 정보 닫기' }))

    expect(screen.queryByLabelText('거점 정보')).not.toBeInTheDocument()
    expect(tile).not.toHaveAttribute('data-site-selected', 'true')
    expect(
      container.querySelector('.mobile-info-sheet__toggle'),
    ).toHaveAttribute('aria-expanded', 'false')
  })

  it.each([
    ['발전', '거점 발전'],
    ['건설', '도시 건설'],
  ])(
    'returns to site information when %s mode is cancelled with Escape',
    async (tabName, panelLabel) => {
      mockViewport(900)
      const user = userEvent.setup()
      const state = createInitialGameState(`sidebar-${tabName}-escape`)
      const city = state.sites.find(
        (site) =>
          site.ownerId === state.humanFactionId && site.kind === 'city',
      )!
      const { container } = renderApp(state)

      await user.click(container.querySelector<HTMLButtonElement>(
        `.map-tile[data-coordinate="${positionKey(city.position)}"]`,
      )!)
      await user.click(screen.getByRole('tab', { name: tabName }))
      expect(screen.getByLabelText(panelLabel)).toBeInTheDocument()

      await user.keyboard('{Escape}')

      expect(screen.queryByLabelText(panelLabel)).not.toBeInTheDocument()
      expect(screen.getByLabelText('거점 정보')).toHaveTextContent(city.name)
      expect(
        container.querySelector('.mobile-info-sheet__toggle'),
      ).toHaveAttribute('aria-expanded', 'true')
    },
  )

  it('returns to production options when deployment is cancelled', async () => {
    const user = userEvent.setup()
    const state = createInitialGameState('ui-production-cancel')
    const stronghold = state.sites.find(
      (site) => site.ownerId === 'player' && site.kind === 'city',
    )!
    const { container } = renderApp(state)
    const strongholdTile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(stronghold.position)}"]`,
    )!

    await user.click(strongholdTile)
    await user.click(screen.getByRole('tab', { name: '생산' }))
    await user.click(
      container.querySelector<HTMLButtonElement>('.production-option')!,
    )

    expect(screen.getByLabelText('선택 정보')).toHaveTextContent(
      '지도에서 청록색 배치 타일을 선택하세요.',
    )
    await user.click(screen.getByRole('button', { name: '부대 배치 취소' }))

    expect(screen.queryByLabelText('부대 배치')).not.toBeInTheDocument()
    expect(container.querySelector('.production-card')).toBeInTheDocument()
    expect(container.querySelectorAll('.unit-token')).toHaveLength(10)
    expect(
      container.querySelector('.mobile-info-sheet__toggle'),
    ).toHaveAttribute('aria-expanded', 'true')
  })

  it('drops a pending deployment when cycling to a unit', () => {
    const state = createInitialGameState('unit-cycle-deployment', { boardSize: BOARD_SIZE_PRESETS.tiny })
    const city = state.sites.find((site) => site.capitalFor === state.humanFactionId)!
    const { container } = renderApp(state)
    fireEvent.click(container.querySelector(`.map-tile[data-coordinate="${positionKey(city.position)}"]`)!)
    fireEvent.click(screen.getByRole('tab', { name: '생산' }))
    fireEvent.click(container.querySelector('.production-option:not(:disabled)')!)
    expect(screen.getByLabelText('부대 배치')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /다음 부대 선택/ }))
    expect(screen.queryByLabelText('부대 배치')).not.toBeInTheDocument()
    expect(container.querySelector('[data-deployable="true"]')).toBeNull()
    expect(container.querySelector('.unit-token--selected')).toBeInTheDocument()
    expect(container.querySelectorAll('.unit-token')).toHaveLength(state.units.length)
  })

  it('starts and cancels free player City construction without a slot limit', async () => {
    const user = userEvent.setup()
    const state = createEasyPlayerState('ui-construction')
    const city = state.sites.find(
      (site) =>
        site.ownerId === state.humanFactionId && site.kind === 'city',
    )!
    state.resources[state.humanFactionId] = 0
    const { container } = renderApp(state)

    await user.click(container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(city.position)}"]`,
    )!)
    await user.click(screen.getByRole('tab', { name: '건설' }))

    const panel = screen.getByLabelText('도시 건설')
    expect(within(panel).getAllByRole('button')).toHaveLength(7)
    expect(within(panel).getByRole('button', { name: /곡창.*0 자원/ }))
      .toBeEnabled()

    await user.click(
      within(panel).getByRole('button', { name: /곡창.*0 자원/ }),
    )
    expect(within(panel).getByText('곡창 건설 중')).toBeVisible()
    expect(within(panel).getByText('남은 1턴')).toBeVisible()
    expect(screen.getByLabelText('거점 정보')).toHaveTextContent('건물0 / 7')
    expect(
      screen.getByLabelText('현재 게임 상태')
        .querySelector('.status-bar__resource-value'),
    ).toHaveTextContent(/^0$/)

    await user.click(within(panel).getByRole('button', { name: '건설 취소' }))
    expect(within(panel).queryByText('곡창 건설 중')).not.toBeInTheDocument()
    expect(
      screen.getByLabelText('현재 게임 상태')
        .querySelector('.status-bar__resource-value'),
    ).toHaveTextContent(/^0$/)
  })

  it('selects a unit on a stronghold first, then the stronghold on the next click', async () => {
    const user = userEvent.setup()
    const initial = createInitialGameState('ui-stack-select')
    const stronghold = initial.sites.find(
      (site) => site.ownerId === 'player' && site.kind === 'city',
    )!
    const stacked: Unit = {
      id: 'stacked',
      name: 'stacked',
      factionId: 'player',
      type: 'infantry',
      position: { ...stronghold.position },
      hp: 100,
      maxHp: 100,
      movementRemaining: 2,
      hasActed: false,
    }
    const { container } = renderApp({ ...initial, units: [stacked] })
    const tile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(stronghold.position)}"]`,
    )!

    await user.click(tile)
    expect(tile).toHaveAttribute('aria-pressed', 'true')
    expect(container.querySelector('.production-card')).toBeNull()

    await user.click(tile)
    expect(tile).toHaveAttribute('aria-pressed', 'true')
    expect(tile).toHaveAttribute('data-site-selected', 'true')
    expect(container.querySelector('.site-marker--selected')).toBeInTheDocument()
    expect(screen.getByLabelText('거점 정보')).toBeVisible()
    expect(container.querySelector('.production-card')).toBeNull()

    await user.click(screen.getByRole('tab', { name: '생산' }))
    expect(container.querySelector('.production-card')).toBeInTheDocument()
    expect(screen.getByLabelText('부대 생산')).toBeVisible()
  })

  it('shows non-owned site development as read-only', async () => {
    const user = userEvent.setup()
    const state = createInitialGameState('ui-development-readonly')
    const site = state.sites.find((candidate) => candidate.ownerId === 'neutral')!
    const { container } = renderApp(state)

    await user.click(container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(site.position)}"]`,
    )!)

    expect(screen.getByLabelText('거점 정보')).toHaveTextContent(site.name)
    expect(screen.queryByRole('tab', { name: '생산' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: '발전' }))
    expect(screen.getByLabelText('거점 발전')).toHaveTextContent(
      '비소유 거점은 발전 정보를 열람만 할 수 있습니다.',
    )
    expect(screen.queryByRole('button', { name: '발전 확인' })).not.toBeInTheDocument()
  })

  it('allows read-only inspection of units, terrain, and sites during an opponent turn', () => {
    const state = createInitialGameState('sidebar-opponent-inspection')
    state.activeFactionId = 'enemy'
    const enemy = state.units.find(
      (unit) =>
        unit.factionId === 'enemy' &&
        !state.sites.some(
          (site) => positionKey(site.position) === positionKey(unit.position),
        ),
    )!
    const emptyTile = state.tiles.find(
      (tile) =>
        !state.units.some(
          (unit) => positionKey(unit.position) === positionKey(tile.position),
        ) &&
        !state.sites.some(
          (site) => positionKey(site.position) === positionKey(tile.position),
        ),
    )!
    const playerSite = state.sites.find(
      (site) => site.ownerId === state.humanFactionId,
    )!
    playerSite.kind = 'outpost'
    playerSite.footprint = undefined
    const { container } = renderApp(state)

    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        `.map-tile[data-coordinate="${positionKey(enemy.position)}"]`,
      )!,
    )
    expect(screen.getByLabelText('타일 정보')).toHaveTextContent(enemy.name)
    expect(screen.queryByRole('toolbar', { name: '유닛 메뉴' })).not.toBeInTheDocument()

    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        `.map-tile[data-coordinate="${positionKey(emptyTile.position)}"]`,
      )!,
    )
    expect(screen.getByLabelText('타일 정보')).toHaveTextContent(
      TERRAIN_LABELS[emptyTile.terrain],
    )

    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        `.map-tile[data-coordinate="${positionKey(playerSite.position)}"]`,
      )!,
    )
    expect(screen.getByLabelText('거점 정보')).toHaveTextContent(playerSite.name)
    expect(screen.queryByRole('tab', { name: '생산' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: '발전' }))
    expect(screen.getByRole('button', { name: '발전 확인' })).toBeDisabled()
  })

  it('allows free player development and separately explains maximum development', async () => {
    const user = userEvent.setup()
    const state = createEasyPlayerState('ui-development-blocked')
    const site = state.sites.find(
      (candidate) => candidate.ownerId === state.humanFactionId,
    )!
    site.kind = 'outpost'
    site.footprint = undefined
    state.resources[state.humanFactionId] = 0
    const { container, unmount } = renderApp(state)

    await user.click(container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(site.position)}"]`,
    )!)
    expect(screen.getByLabelText('거점 정보')).toHaveTextContent('수입없음')
    expect(screen.queryByRole('tab', { name: '생산' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: '발전' }))
    const developmentPanel = screen.getByLabelText('거점 발전')
    expect(developmentPanel).toHaveTextContent('비용0 자원')
    expect(developmentPanel).toHaveTextContent('수입없음')
    expect(developmentPanel).toHaveTextContent(
      '최대 체력과 방어력이 강화됩니다.',
    )
    expect(screen.getByRole('button', { name: '발전 확인' })).toBeEnabled()

    unmount()
    const maxState = createInitialGameState('ui-development-max')
    const maxSite = maxState.sites.find(
      (candidate) =>
        candidate.ownerId === maxState.humanFactionId &&
        candidate.kind === 'city',
    )!
    const maximum = renderApp(maxState)
    await user.click(maximum.container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(maxSite.position)}"]`,
    )!)
    await user.click(screen.getByRole('tab', { name: '발전' }))
    expect(within(screen.getByLabelText('거점 발전')).getByRole('status'))
      .toHaveTextContent('최고 단계')
  })

  it('allows one-tile settlement development without surrounding space', async () => {
    const user = userEvent.setup()
    const state = createInitialGameState('ui-development-space')
    const village = state.sites.find((site) => site.kind === 'farm')!
    village.kind = 'village'
    delete village.level
    village.ownerId = state.humanFactionId
    state.sites = [village]
    state.units = []
    state.resources[state.humanFactionId] = 100
    state.tiles = state.tiles.map((tile) => ({
      ...tile,
      terrain:
        positionKey(tile.position) === positionKey(village.position)
          ? 'plain'
          : 'mountain',
    }))
    const { container } = renderApp(state)

    await user.click(container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(village.position)}"]`,
    )!)
    await user.click(screen.getByRole('tab', { name: '발전' }))

    expect(
      within(screen.getByLabelText('거점 발전')).queryByRole('status'),
    ).toBeNull()
    expect(
      container.querySelectorAll('[data-development-footprint="true"]'),
    ).toHaveLength(1)
  })

  it('previews a one-tile footprint, develops on confirmation, and cancels with Escape', () => {
    const state = createInitialGameState('ui-development-footprint')
    const village = state.sites.find((site) => site.kind === 'farm')!
    village.kind = 'village'
    delete village.level
    village.ownerId = state.humanFactionId
    state.sites = [village]
    state.units = []
    state.resources[state.humanFactionId] = 100
    state.tiles = state.tiles.map((tile) => ({ ...tile, terrain: 'plain' }))
    expect(getSiteDevelopmentFootprints(state, village)).toEqual([
      [village.position],
    ])
    const { container } = renderApp(state)
    const anchor = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(village.position)}"]`,
    )!

    fireEvent.click(anchor)
    fireEvent.click(screen.getByRole('tab', { name: '발전' }))
    expect(
      container.querySelectorAll('[data-development-footprint="true"]'),
    ).toHaveLength(1)
    expect(
      container.querySelectorAll('[data-development-footprint-selected="true"]'),
    ).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '발전 확인' }))
    expect(screen.getByLabelText('거점 정보')).toHaveTextContent('소도시')
    expect(container.querySelector('[data-development-footprint="true"]')).toBeNull()
    const cityMarker = container.querySelector<HTMLElement>('.site-marker--town')!
    expect(cityMarker).not.toHaveClass('site-marker--multi')
    expect(cityMarker.querySelector('[data-site-icon="town"]')).toBeInTheDocument()
    expect(cityMarker.parentElement).toHaveStyle({
      width: '58px',
      height: '66px',
    })

    fireEvent.click(screen.getByRole('tab', { name: '발전' }))
    expect(container.querySelector('[data-development-footprint="true"]')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByLabelText('거점 발전')).not.toBeInTheDocument()
    expect(container.querySelector('[data-development-footprint="true"]')).toBeNull()
  })

  it('shows City unit types and waives player production costs', async () => {
    const user = userEvent.setup()
    const state = createEasyPlayerState('ui-production-unlocks')
    const city = state.sites.find(
      (site) =>
        site.ownerId === state.humanFactionId && site.kind === 'city',
    )!
    const smithy = state.sites.find((site) => site.kind === 'blacksmith')!
    smithy.ownerId = state.humanFactionId
    smithy.level = 3
    state.resources[state.humanFactionId] = 0
    const { container } = renderApp(state)

    await user.click(container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(city.position)}"]`,
    )!)
    await user.click(screen.getByRole('tab', { name: '생산' }))

    const options = container.querySelectorAll<HTMLButtonElement>('.production-option')
    const productionPanel = screen.getByLabelText('부대 생산')
    expect(options).toHaveLength(6)
    expect(within(productionPanel).getByRole('button', { name: /보병.*0 자원/ }))
      .toBeEnabled()
    expect(within(productionPanel).getByRole('button', { name: /기병.*0 자원/ }))
      .toBeEnabled()
    expect(within(productionPanel).getByRole('button', { name: /건설자.*0 자원/ }))
      .toBeEnabled()
  })

  it('opens chrome utility menus one at a time from the top bar', () => {
    renderApp()

    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    expect(screen.getByRole('heading', { name: '저장 관리' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: '도움말' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '도움말' }))
    expect(screen.getByRole('heading', { name: '도움말' })).toBeVisible()
    expect(screen.getByRole('tab', { name: '조작' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.queryByRole('heading', { name: '지도 범례' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '범례' }))
    expect(screen.queryByText('지도 범례')).not.toBeInTheDocument()
    expect(screen.getByText('아군 영토')).toBeVisible()
    expect(screen.getByText('적 영토')).toBeVisible()
    expect(screen.getByText('분쟁 지역')).toBeVisible()
    expect(screen.queryByRole('heading', { name: '저장 관리' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '도움말' }))
    fireEvent.click(screen.getByRole('button', { name: '도움말' }))
    expect(screen.getByRole('tab', { name: '조작' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.queryByRole('heading', { name: '지도 범례' })).not.toBeInTheDocument()
  }, 20_000)

  it('shows concise quick-mode controls, economy, victory, and shortcuts', () => {
    renderApp(
      createInitialGameState('quick-help', {
        boardSize: BOARD_SIZE_PRESETS.tiny,
        factionCount: 2,
        humanFactionId: 'f1',
        gameMode: 'quick',
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: '도움말' }))
    const helpCard = screen
      .getByRole('heading', { name: '도움말' })
      .closest('section')!
    const help = within(helpCard)

    expect(help.getByRole('heading', { name: '기본 조작' })).toBeVisible()
    expect(help.getByRole('heading', { name: '단축키' })).toBeVisible()
    expect(help.queryByRole('heading', { name: '생산·경제' })).not.toBeInTheDocument()
    expect(help.getByText('Enter')).toBeVisible()
    expect(help.getByText('Esc')).toBeVisible()

    fireEvent.click(help.getByRole('tab', { name: '규칙' }))

    expect(help.getByRole('heading', { name: '생산·경제' })).toBeVisible()
    expect(help.getByRole('heading', { name: '승리 조건' })).toBeVisible()
    expect(
      help.getByText('도시에서 군사 유닛을 생산하고 청록색 칸에 배치하세요.'),
    ).toBeVisible()
    expect(
      help.getByText(/중립 농장·광산·대장간으로 이동해 점령하면/),
    ).toBeVisible()
    expect(help.queryByText(/군사·민간/)).not.toBeInTheDocument()
    expect(help.queryByText(/거점 발전/)).not.toBeInTheDocument()
    expect(help.getByText('상대 수도를 점령하면 승리합니다.')).toBeVisible()
    expect(help.getByText('내 수도를 빼앗기면 패배합니다.')).toBeVisible()
    expect(help.queryByRole('heading', { name: '기본 조작' })).not.toBeInTheDocument()
    expect(help.queryByRole('heading', { name: '지도 범례' })).not.toBeInTheDocument()
  })

  it('uses faction-neutral wording and standard-mode expansion guidance', () => {
    renderApp(
      createInitialGameState('standard-help-red', {
        humanFactionId: 'f2',
        gameMode: 'standard',
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: '도움말' }))
    const helpCard = screen
      .getByRole('heading', { name: '도움말' })
      .closest('section')!
    const help = within(helpCard)

    expect(
      help.getByText('아군 유닛을 선택하면 이동 가능한 칸과 공격 가능한 대상이 표시됩니다.'),
    ).toBeVisible()
    expect(help.queryByText(/푸른 유닛/)).not.toBeInTheDocument()
    expect(help.getByText(/금색 칸은 이동 가능 범위이며 우클릭으로 이동합니다/))
      .toBeVisible()

    fireEvent.click(help.getByRole('tab', { name: '규칙' }))

    expect(help.getByText(/도시에서 군사·민간 유닛을 생산하고/)).toBeVisible()
    expect(help.getByText(/개척자는 마을을 정착하고 건설자는 거점을 건설합니다/))
      .toBeVisible()
    expect(help.getByText(/거점 발전과 도시 건설로/)).toBeVisible()
    expect(help.getByText(/수입·유지비·순수입/)).toBeVisible()
    expect(help.queryByText(/README/)).not.toBeInTheDocument()
  })

  it('shows fortified health and resolves a city siege with damage feedback', () => {
    vi.useFakeTimers()
    const initial = createInitialGameState('ui-victory')
    const capital = initial.sites.find((site) => site.capitalFor === 'enemy')!
    const start = getHexNeighbors(capital.position)[0]
    const winner: Unit = {
      id: 'winner', name: 'winner', factionId: 'player', type: 'archer',
      position: start, hp: 100, maxHp: 100, movementRemaining: 2, hasActed: false,
    }
    const state = {
      ...initial,
      selectedUnitId: winner.id,
      units: [winner],
      sites: initial.sites.map((site) =>
        site.id === capital.id ? { ...site, hp: 1, maxHp: 120 } : site,
      ),
      tiles: initial.tiles.map((tile) =>
        tile.position.q === capital.position.q && tile.position.r === capital.position.r
          ? { ...tile, terrain: 'plain' as const }
          : tile,
      ),
    }
    const { container } = renderApp(state)
    const capitalMarker = container.querySelector<HTMLElement>(
      `[data-site-id="${capital.id}"]`,
    )!
    const target = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(capital.position)}"]`,
    )!

    expect(capitalMarker).toHaveAttribute('data-health', '1/120')
    expect(capitalMarker).toHaveAccessibleName(expect.stringContaining('체력 1/120'))
    expect(target).toHaveClass('map-tile--attackable-site')
    expect(target).toHaveAttribute('data-attackable-site', 'true')

    hoverTile(target)
    const preview = combatPreview()
    expect(preview).toHaveTextContent('HP 1 → 0 · 피해 1')
    expect(preview).toHaveTextContent(`${capital.name} 점령 · 점령 후 HP 60`)
    fireEvent.contextMenu(target)
    const close = screen.getByRole('button', { name: '부대 정보 닫기' })
    expect(screen.getByRole('button', { name: /다음 부대 선택/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: '대기' })).toBeDisabled()
    expect(close).toBeDisabled()
    fireEvent.click(close)
    expect(container.querySelector('[data-testid="arrow-volley"]')).toBeInTheDocument()
    expect(container.querySelector(`[data-unit-id="${winner.id}"]`))
      .not.toHaveClass('unit-token--striking')
    act(() => vi.advanceTimersByTime(20))
    expect(container.querySelector('[data-testid="arrow-volley"]')).toBeNull()
    expect(capitalMarker).toHaveClass('site-marker--hit')
    expect(container.querySelector('.damage-popup')).toHaveTextContent('-1')
    expect(
      screen.getByText(`${capital.name}에 1 피해, ${capital.name} 점령`),
    ).toBeInTheDocument()

    act(() => vi.advanceTimersByTime(50))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText('CAMPAIGN COMPLETE')).toBeInTheDocument()
    expect(screen.getByRole('dialog').querySelectorAll('button')).toHaveLength(2)
    expect(container.querySelector(`[data-unit-id="${winner.id}"]`))
      .toHaveClass('unit-token--acted')
    vi.useRealTimers()
  })

  it('besieges the fortified site instead of the garrisoned unit on the same tile', () => {
    vi.useFakeTimers()
    const initial = createInitialGameState('ui-site-unit-priority')
    const capital = initial.sites.find((site) => site.capitalFor === 'enemy')!
    const attacker: Unit = {
      id: 'siege-archer', name: 'siege archer', factionId: 'player', type: 'archer',
      position: getHexNeighbors(capital.position)[0],
      hp: 100, maxHp: 100, movementRemaining: 2, hasActed: false,
    }
    const defender: Unit = {
      id: 'city-guard', name: 'city guard', factionId: 'enemy', type: 'infantry',
      position: capital.position,
      hp: 100, maxHp: 100, movementRemaining: 2, hasActed: false,
    }
    const state = {
      ...initial,
      selectedUnitId: attacker.id,
      units: [attacker, defender],
      sites: initial.sites.map((site) =>
        site.id === capital.id ? { ...site, hp: 120, maxHp: 120 } : site,
      ),
    }
    const { container } = renderApp(state)

    const target = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(capital.position)}"]`,
    )!
    hoverTile(target)
    expect(combatPreview()).toHaveTextContent(capital.name)
    expect(combatPreview()).not.toHaveTextContent(defender.name)
    fireEvent.contextMenu(target)
    expect(container.querySelector('[data-testid="arrow-volley"]')).toBeInTheDocument()
    expect(container.querySelector(`[data-unit-id="${attacker.id}"]`))
      .not.toHaveClass('unit-token--striking')
    act(() => vi.advanceTimersByTime(20))
    expect(container.querySelector('[data-testid="arrow-volley"]')).toBeNull()
    expect(container.querySelector(`[data-site-id="${capital.id}"]`))
      .toHaveClass('site-marker--hit')
    expect(container.querySelector(`[data-unit-id="${defender.id}"]`))
      .not.toHaveClass('unit-token--hit')
    expect(container.querySelector('.damage-popup')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(50))

    expect(container.querySelector(`[data-unit-id="${defender.id}"]`))
      .toHaveAttribute('data-health', '100/100')
    expect(container.querySelector(`[data-site-id="${capital.id}"]`))
      .not.toHaveAttribute('data-health', '120/120')
    vi.useRealTimers()
  })

  it.each(['right-click', 'Enter', 'Space'])('starts a melee attack with %s', async (input) => {
    const initial = createInitialGameState('ui-melee-strike')
    const defender = initial.units.find(
      (unit) => unit.factionId !== initial.humanFactionId,
    )!
    const attacker: Unit = {
      id: 'melee-attacker',
      name: 'melee attacker',
      factionId: initial.humanFactionId,
      type: 'infantry',
      position: getHexNeighbors(defender.position, initial.boardSize)[0],
      hp: 100,
      maxHp: 100,
      movementRemaining: 2,
      hasActed: false,
    }
    const state = {
      ...initial,
      selectedUnitId: attacker.id,
      units: [attacker, defender],
    }
    const { container } = renderApp(state)

    const target = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(defender.position)}"]`,
    )!
    if (input === 'right-click') {
      fireEvent.contextMenu(target)
    } else {
      const user = userEvent.setup()
      act(() => target.focus())
      expect(combatPreview()).toHaveTextContent(defender.name)
      await user.keyboard(input === 'Enter' ? '{Enter}' : '[Space]')
    }
    expect(container.querySelector('[data-testid="arrow-volley"]')).toBeNull()
    expect(container.querySelector(`[data-unit-id="${attacker.id}"]`))
      .toHaveClass('unit-token--striking')
  })

  it('applies an archer attack once when the unit panel close button is pressed mid-volley', () => {
    vi.useFakeTimers()
    try {
      const initial = createInitialGameState('archer-close', { boardSize: BOARD_SIZE_PRESETS.tiny })
      const defender = initial.units.find((unit) => unit.factionId === 'f2' && unit.type === 'infantry')!
      const attacker: Unit = {
        ...initial.units.find((unit) => unit.factionId === 'f1')!,
        type: 'archer', position: getHexNeighbors(defender.position, initial.boardSize)[0],
      }
      const state = { ...initial, units: [attacker, defender], selectedUnitId: attacker.id }
      const expectedHp = resolveCombat(state, attacker, defender).defenderHp
      const { container } = renderApp(state)
      const target = container.querySelector<HTMLButtonElement>(`.map-tile[data-coordinate="${positionKey(defender.position)}"]`)!
      hoverTile(target)
      const preview = combatPreview()
      expect(preview).toHaveTextContent('HP 100 → 100 · 피해 0')
      expect(preview).toHaveTextContent(`HP ${defender.hp} → ${expectedHp} · 피해 ${defender.hp - expectedHp}`)
      fireEvent.contextMenu(target)
      fireEvent.contextMenu(target)
      expect(screen.getByTestId('arrow-volley')).toBeInTheDocument()
      const close = screen.getByRole('button', { name: '부대 정보 닫기' })
      expect(close).toBeDisabled()
      fireEvent.click(close)
      act(() => vi.advanceTimersByTime(200))
      expect(container.querySelector(`[data-unit-id="${defender.id}"]`))
        .toHaveAttribute('data-health', `${expectedHp}/${defender.maxHp}`)
      expect(container.querySelector(`[data-unit-id="${attacker.id}"]`)).toHaveClass('unit-token--acted')
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['quick', 'standard'] as const)('shows and reopens the original %s turn summary without taking focus', (gameMode) => {
    vi.useFakeTimers()
    try {
      const game = createInitialGameState('return-to-player', { gameMode, boardSize: BOARD_SIZE_PRESETS.tiny })
      const units = game.units.filter((unit) => unit.factionId === game.humanFactionId)
      const { container } = renderApp({
        ...game, activeFactionId: game.humanFactionId, units,
        resources: { ...game.resources, f2: 0 },
      })
      fireEvent.click(screen.getByRole('button', { name: '턴 종료' }))
      const tile = container.querySelector<HTMLButtonElement>('.map-tile')!
      act(() => tile.focus())
      act(() => vi.advanceTimersByTime(50))
      const toggle = screen.getByRole('button', { name: '2턴 시작 요약' })
      const panel = () => container.querySelector('.turn-summary__panel')
      expect(tile).toHaveFocus()
      const figures = panel()!.textContent
      expect(figures).toContain(`행동 가능 부대 ${units.length}개`)
      fireEvent.pointerDown(tile)
      act(() => vi.advanceTimersByTime(5999))
      expect(panel()).toBeVisible()
      act(() => vi.advanceTimersByTime(1))
      expect(panel()).toBeNull()
      const next = screen.getByRole('button', { name: /다음 부대 선택/ })
      fireEvent.click(next)
      fireEvent.click(screen.getByRole('button', { name: '대기' }))
      expect(next).toHaveTextContent(String(units.length - 1))
      fireEvent.click(toggle)
      expect(panel()!.textContent).toBe(figures)
      act(() => vi.advanceTimersByTime(6000))
      expect(panel()).toBeVisible()
      fireEvent.click(toggle)
      expect(panel()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a compact net income summary with an accessible economy popover', async () => {
    const user = userEvent.setup()
    const initial = createEasyPlayerState('ui-upkeep-status')
    const factionId = initial.humanFactionId
    const income = getFactionIncome(initial, factionId)
    const upkeep = getFactionUpkeep(initial, factionId)
    const netIncome = getFactionNetIncome(initial, factionId)
    const signedNetIncome = netIncome > 0 ? `+${netIncome}` : `${netIncome}`
    const initialView = renderApp(initial)
    const status = initialView.container.querySelector<HTMLElement>('.status-bar')!
    const economyToggle = within(status).getByRole('button', {
      name: `자원 20, 턴 순수입 ${signedNetIncome}`,
    })

    expect(economyToggle.querySelector('.status-bar__resource-image')).toHaveAttribute(
      'src',
      expect.stringContaining('resource-medallion'),
    )
    expect(economyToggle.querySelector('.status-bar__resource-value')).toHaveTextContent(/^20$/)
    expect(economyToggle.querySelector('.status-bar__net-income')).toHaveTextContent(
      signedNetIncome,
    )
    expect(economyToggle.querySelector('.status-bar__net-income')?.tagName).toBe('SUP')
    expect(status.querySelector('.status-bar__turn-image')).toHaveAttribute(
      'src',
      expect.stringContaining('turn-medallion'),
    )
    expect(status).not.toHaveTextContent('자원')
    expect(status).not.toHaveTextContent('순수입')
    expect(status).not.toHaveTextContent(`수입 ${income}`)
    expect(status).not.toHaveTextContent('유지비')
    expect(status).not.toHaveTextContent('예약')
    expect(economyToggle).toHaveAttribute('aria-expanded', 'false')

    await user.click(economyToggle)

    const economyDetails = screen.getByRole('region', { name: '경제 상세' })
    expect(economyToggle).toHaveAttribute('aria-expanded', 'true')
    expect(economyDetails).toHaveTextContent(`수입+${income}`)
    expect(economyDetails).toHaveTextContent(`유지비${upkeep}`)
    expect(economyDetails).toHaveTextContent(`순수입${signedNetIncome}`)
    expect(economyDetails).not.toHaveTextContent('예약 유지비')

    await user.click(economyToggle)
    expect(screen.queryByRole('region', { name: '경제 상세' })).not.toBeInTheDocument()

    await user.click(economyToggle)
    await user.click(document.body)
    expect(screen.queryByRole('region', { name: '경제 상세' })).not.toBeInTheDocument()

    await user.click(economyToggle)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: '경제 상세' })).not.toBeInTheDocument()
    initialView.unmount()

    const deficitState = {
      ...initial,
      sites: initial.sites.filter(
        (site) => site.ownerId !== initial.humanFactionId,
      ),
    }
    const deficitNetIncome = getFactionNetIncome(deficitState, factionId)
    const deficitReserve = getFactionUpkeepReserve(deficitState, factionId)
    const deficitView = renderApp(deficitState)
    const deficitStatus = deficitView.container.querySelector<HTMLElement>(
      '.status-bar',
    )!
    const deficitToggle = within(deficitStatus).getByRole('button', {
      name: `자원 20, 턴 순수입 ${deficitNetIncome}`,
    })

    expect(deficitToggle).not.toHaveClass('status-bar__deficit')
    expect(deficitStatus).not.toHaveTextContent('예약 유지비')

    await user.click(deficitToggle)

    const deficitDetails = screen.getByRole('region', { name: '경제 상세' })
    expect(deficitDetails).toHaveTextContent(`순수입${deficitNetIncome}`)
    expect(deficitReserve).toBe(0)
    expect(deficitDetails).not.toHaveTextContent('예약 유지비')
    deficitView.unmount()
  })

  it('confirms player disbanding, clears selection, and gives no refund', async () => {
    const user = userEvent.setup()
    const initial = createEasyPlayerState('ui-unit-disband')
    const unit = initial.units.find(
      (candidate) => candidate.factionId === initial.humanFactionId,
    )!
    const confirm = vi.spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true)
    const { container } = renderApp({
      ...initial,
      selectedUnitId: unit.id,
    })

    const info = screen.getByLabelText('부대 정보')
    expect(info).toHaveTextContent('유지비')
    expect(within(info).getByText('유지비').nextElementSibling).toHaveTextContent(
      /^0$/,
    )
    expect(info).not.toHaveTextContent('자원/턴')
    const disband = screen.getByRole('button', { name: '해산' })
    await user.click(disband)
    expect(container.querySelector(`[data-unit-id="${unit.id}"]`))
      .toBeInTheDocument()

    await user.click(disband)
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(container.querySelector(`[data-unit-id="${unit.id}"]`))
      .not.toBeInTheDocument()
    expect(screen.queryByLabelText('부대 정보')).not.toBeInTheDocument()
    expect(
      screen.getByLabelText('현재 게임 상태')
        .querySelector('.status-bar__resource-value'),
    ).toHaveTextContent(/^20$/)
  })

  it('disables disbanding outside the player active turn', () => {
    const initial = createInitialGameState('ui-unit-disband-inactive')
    const unit = initial.units.find(
      (candidate) => candidate.factionId === initial.humanFactionId,
    )!
    const enemyFactionId = initial.factionOrder.find(
      (factionId) => factionId !== initial.humanFactionId,
    )!

    renderApp({
      ...initial,
      activeFactionId: enemyFactionId,
      selectedUnitId: unit.id,
    })

    expect(screen.getByRole('button', { name: '해산' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /다음 부대 선택/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: '대기' })).toBeDisabled()
  })

  it('waives projected upkeep and production costs for the player', async () => {
    const user = userEvent.setup()
    const initial = createEasyPlayerState('ui-production-reserve')
    const city = initial.sites.find(
      (site) =>
        site.ownerId === initial.humanFactionId && site.kind === 'city',
    )!
    const humanUnits = initial.units
      .filter((unit) => unit.factionId === initial.humanFactionId)
      .map((unit) => ({ ...unit, type: 'cavalry' as const }))
    const extraPosition = initial.tiles.find(
      (tile) =>
        !initial.units.some(
          (unit) =>
            unit.position.q === tile.position.q &&
            unit.position.r === tile.position.r,
        ) &&
        !initial.sites.some(
          (site) =>
            site.position.q === tile.position.q &&
            site.position.r === tile.position.r,
        ),
    )!.position
    const extra = {
      ...humanUnits[0],
      id: 'reserve-cavalry-extra',
      position: extraPosition,
    }
    const state = {
      ...initial,
      resources: { ...initial.resources, [initial.humanFactionId]: 11 },
      units: [
        ...initial.units.filter(
          (unit) => unit.factionId !== initial.humanFactionId,
        ),
        ...humanUnits,
        extra,
      ],
    }
    const { container } = renderApp(state)

    await user.click(container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(city.position)}"]`,
    )!)
    await user.click(screen.getByRole('tab', { name: '생산' }))
    const production = screen.getByLabelText('부대 생산')
    const infantry = within(production).getByRole('button', { name: /보병/ })
    expect(infantry).toBeEnabled()
    expect(infantry).toHaveTextContent('0 자원')
    expect(infantry).not.toHaveTextContent('다음 유지비')
  })

  it('waives upkeep reservation on player development and construction', async () => {
    const user = userEvent.setup()
    const initial = createEasyPlayerState('ui-investment-reserve')
    const city = initial.sites.find(
      (site) =>
        site.ownerId === initial.humanFactionId && site.kind === 'city',
    )!
    const cavalry = initial.units
      .filter((unit) => unit.factionId === initial.humanFactionId)
      .map((unit) => ({ ...unit, type: 'cavalry' as const }))
    const developmentState = {
      ...initial,
      resources: { ...initial.resources, [initial.humanFactionId]: 10 },
      units: [
        ...initial.units.filter(
          (unit) => unit.factionId !== initial.humanFactionId,
        ),
        ...cavalry,
      ],
      sites: initial.sites.map((site) =>
        site.id === city.id
          ? {
              ...site,
              kind: 'outpost' as const,
              footprint: undefined,
              hp: 50,
              maxHp: 50,
            }
          : site,
      ),
    }
    const development = renderApp(developmentState)
    await user.click(development.container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(city.position)}"]`,
    )!)
    await user.click(screen.getByRole('tab', { name: '발전' }))
    expect(screen.getByLabelText('거점 발전')).toHaveTextContent('비용0 자원')
    expect(screen.getByRole('button', { name: '발전 확인' })).toBeEnabled()
    development.unmount()

    const constructionState = {
      ...initial,
      resources: { ...initial.resources, [initial.humanFactionId]: 15 },
      units: [
        ...initial.units.filter(
          (unit) => unit.factionId !== initial.humanFactionId,
        ),
        ...cavalry,
        {
          ...cavalry[0],
          id: 'construction-reserve-extra',
          position: initial.tiles.find(
            (tile) =>
              !initial.units.some(
                (unit) =>
                  unit.position.q === tile.position.q &&
                  unit.position.r === tile.position.r,
              ) &&
              !initial.sites.some(
                (site) =>
                  site.position.q === tile.position.q &&
                  site.position.r === tile.position.r,
              ),
          )!.position,
        },
      ],
    }
    const construction = renderApp(constructionState)
    await user.click(construction.container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(city.position)}"]`,
    )!)
    await user.click(screen.getByRole('tab', { name: '건설' }))
    const granary = within(screen.getByLabelText('도시 건설')).getByRole(
      'button',
      { name: /곡창/ },
    )
    expect(granary).toBeEnabled()
    expect(granary).toHaveTextContent('0 자원')
    expect(granary).not.toHaveTextContent('다음 유지비')
    construction.unmount()
  })

  it('confirms settlement inline, highlights candidates, and consumes the settler', () => {
    const state = createInitialGameState('ui-settlement', {
      boardSize: BOARD_SIZE_PRESETS.tiny,
    })
    const factionId = state.humanFactionId
    state.resources[factionId] = 100
    state.units = []
    const position = getSettleablePositions(state, factionId)[0]
    const settler: Unit = {
      id: 'ui-settler',
      name: '개척자',
      factionId,
      type: 'settler',
      position,
      hp: 100,
      maxHp: 100,
      movementRemaining: 2,
      hasActed: false,
    }
    state.units = [settler]
    state.selectedUnitId = settler.id
    const { container } = renderApp(state)

    expect(screen.getByLabelText('부대 정보')).toHaveTextContent('비전투')
    expect(screen.getByLabelText('부대 정보')).not.toHaveTextContent('사거리')
    expect(container.querySelectorAll('[data-founding-candidate="true"].map-tile').length)
      .toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: '정착' }))
    expect(screen.getByLabelText('정착 및 건설 확인')).toHaveTextContent(
      '개척자가 소모됩니다.',
    )
    const confirm = screen.getByRole('button', { name: '건설 확인' })
    expect(confirm).toBeEnabled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByLabelText('정착 및 건설 확인')).not.toBeInTheDocument()
    expect(screen.getByLabelText('부대 정보')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: '정착' }))
    fireEvent.click(screen.getByRole('button', { name: '건설 확인' }))
    expect(container.querySelector(`[data-unit-id="${settler.id}"]`)).toBeNull()
    expect(container.querySelector('[data-site-icon="village"]')).toBeInTheDocument()
  })

  it('constructs for free while keeping the builder after its action ends', () => {
    const state = createEasyPlayerState('ui-builder-construction', {
      boardSize: BOARD_SIZE_PRESETS.tiny,
    })
    const factionId = state.humanFactionId
    state.resources[factionId] = 0
    state.units = []
    const position = getConstructiblePositions(state, factionId, 'outpost')[0]
    const builder: Unit = {
      id: 'ui-builder',
      name: '건설자',
      factionId,
      type: 'builder',
      position,
      hp: 100,
      maxHp: 100,
      movementRemaining: 2,
      hasActed: false,
    }
    state.units = [builder]
    state.selectedUnitId = builder.id
    const { container } = renderApp(state)

    expect(container.querySelector('[data-unit-icon="builder"]')).toBeInTheDocument()
    const builderToken = container.querySelector(`[data-unit-id="${builder.id}"]`)!
    expect(builderToken).toHaveClass(
      'unit-token--civilian',
      'unit-token--selected',
    )
    expect(builderToken).toHaveAttribute('data-unit-role', 'civilian')
    expect(builderToken.querySelector('.unit-health-bar')).toBeInTheDocument()
    const builderTile = container.querySelector<HTMLButtonElement>(
      `.map-tile[data-coordinate="${positionKey(position)}"]`,
    )!
    expect(builderTile).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: /전초기지.*0 자원/ }))
    expect(screen.getByLabelText('정착 및 건설 확인')).toHaveTextContent(
      '0 자원을 지불하고 건설자는 행동을 종료합니다.',
    )
    expect(container.querySelectorAll('[data-founding-candidate="true"].map-tile').length)
      .toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: '건설 확인' }))

    expect(container.querySelector(`[data-unit-id="${builder.id}"]`))
      .toHaveClass('unit-token--civilian', 'unit-token--acted')
    expect(container.querySelector('[data-site-icon="outpost"]')).toBeInTheDocument()
    expect(builderTile).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(builderTile)
    expect(builderTile).toHaveAttribute('aria-pressed', 'true')
    expect(builderToken).toHaveClass('unit-token--selected', 'unit-token--acted')
  })
})
