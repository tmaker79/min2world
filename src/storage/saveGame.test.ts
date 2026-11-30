import { describe, expect, it } from 'vitest'
import { BOARD_SIZE_PRESETS, getHexNeighbors, HEX_TILE_COUNT, positionKey } from '../game/hex'
import { createInitialGameState } from '../game/initialState'
import { gameReducer } from '../game/reducer'
import {
  getSiteMaxHp,
  isFortifiedSiteKind,
  TERRAIN_MOVEMENT_COST,
} from '../game/rules'
import { getTownFootprintCandidates } from '../game/siteFootprint'
import { createTerritoryIndex } from '../game/territory'
import { GAME_SCHEMA_VERSION, MAP_GENERATION_VERSION } from '../game/types'
import type { GameState } from '../game/types'
import {
  deleteSavedGame,
  inspectSavedGame,
  loadGame,
  QUICK_SAVE_STORAGE_KEY,
  SAVE_STORAGE_KEY,
  saveGame,
  type StorageLike,
} from './saveGame'

class MemoryStorage implements StorageLike {
  values = new Map<string, string>()

  getItem(key: string) {
    return this.values.get(key) ?? null
  }

  setItem(key: string, value: string) {
    this.values.set(key, value)
  }

  removeItem(key: string) {
    this.values.delete(key)
  }
}

function storeEnvelope(
  storage: MemoryStorage,
  gameState: unknown,
  schemaVersion = GAME_SCHEMA_VERSION,
) {
  storage.setItem(SAVE_STORAGE_KEY, JSON.stringify({
    schemaVersion,
    savedAt: '2026-08-13T00:00:00.000Z',
    gameState,
  }))
}

function createSchema8State(seed: string): GameState {
  const state = createInitialGameState(seed)
  const renamedSiteIds = new Map(
    state.sites
      .filter((site) => site.kind === 'blacksmith')
      .map((site) => [site.id, site.id.replace('blacksmith', 'village')]),
  )
  return {
    ...state,
    schemaVersion: 8,
    tiles: state.tiles.map((tile) =>
      tile.siteId && renamedSiteIds.has(tile.siteId)
        ? { ...tile, siteId: renamedSiteIds.get(tile.siteId) }
        : tile,
    ),
    sites: state.sites
      .map(({ level: _level, lastDevelopedTurn: _lastDevelopedTurn, ...site }) => {
        void _level
        void _lastDevelopedTurn
        if (site.kind === 'city') {
          return { ...site, kind: 'castle' as never }
        }
        return site.kind === 'blacksmith'
          ? {
              ...site,
              id: renamedSiteIds.get(site.id)!,
              name: site.name.replace('대장간', '마을'),
              kind: 'village' as const,
            }
          : site
      }),
  }
}

describe('saved games', () => {
  it('keeps quick saves separate without overwriting the legacy standard slot', () => {
    const storage = new MemoryStorage()
    const standard = createInitialGameState('standard-save-slot')
    const quick = createInitialGameState('quick-save-slot', {
      gameMode: 'quick',
    })

    expect(saveGame(standard, storage).ok).toBe(true)
    const legacyValue = storage.getItem(SAVE_STORAGE_KEY)
    expect(saveGame({ ...quick, activeFactionId: quick.humanFactionId }, storage).ok).toBe(true)

    expect(storage.getItem(SAVE_STORAGE_KEY)).toBe(legacyValue)
    expect(storage.getItem(QUICK_SAVE_STORAGE_KEY)).not.toBeNull()
    expect(inspectSavedGame(storage, 'quick')).toMatchObject({
      ok: true,
      value: { gameState: { gameMode: 'quick' } },
    })
    expect(deleteSavedGame(storage, 'quick').ok).toBe(true)
    expect(storage.getItem(SAVE_STORAGE_KEY)).toBe(legacyValue)
  })

  it('round-trips the seed, hex map, sites, and fractional movement', () => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('save-roundtrip', {
      mapType: 'forested',
      humanFactionId: 'f1',
    })
    state.units[0].movementRemaining = 1.5

    expect(saveGame(state, storage, new Date('2026-08-13T00:00:00Z')).ok).toBe(true)
    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.gameState).toEqual(JSON.parse(JSON.stringify(state)))
      expect(loaded.value.gameState.mapGenerationVersion).toBe(25)
      expect(loaded.value.gameState.tiles).toHaveLength(HEX_TILE_COUNT)
      expect(loaded.value.gameState.sites).toHaveLength(8)
      expect(loaded.value.gameState.mapSeed).toBe('save-roundtrip')
      expect(loaded.value.gameState.mapType).toBe('forested')
      expect([...createTerritoryIndex(loaded.value.gameState)]).toEqual([
        ...createTerritoryIndex(state),
      ])
      expect(
        loaded.value.gameState.sites
          .filter((site) => isFortifiedSiteKind(site.kind))
          .every(
            (site) =>
              site.maxHp === getSiteMaxHp(site.kind) &&
              site.hp === getSiteMaxHp(site.kind),
          ),
      ).toBe(true)
    }
  })

  it('round-trips a developed farm and recovers its older single-anchor save', () => {
    const storage = new MemoryStorage()
    const initial = createInitialGameState('farm-roundtrip', { difficulty: 'easy' })
    const farm = initial.sites.find((site) => site.kind === 'farm')!
    farm.ownerId = initial.humanFactionId
    const state = gameReducer(initial, { type: 'siteDeveloped', siteId: farm.id })
    const developed = state.sites.find((site) => site.id === farm.id)!
    expect(developed.level).toBe(2)
    expect(developed.footprint).toBeUndefined()
    expect(saveGame(state, storage).ok).toBe(true)
    expect(loadGame(storage).ok).toBe(true)

    storeEnvelope(storage, {
      ...state,
      sites: state.sites.map((site) =>
        site.id === farm.id ? { ...site, footprint: [site.position] } : site,
      ),
    })
    const recovered = loadGame(storage)
    expect(recovered.ok).toBe(true)
    if (recovered.ok) {
      const restored = recovered.value.gameState
      expect(restored.sites.find((site) => site.id === farm.id)).toEqual(developed)
      expect(saveGame(restored, storage).ok).toBe(true)
      expect(loadGame(storage).ok).toBe(true)
    }
  })

  it.each([3, 4] as const)('resumes the surviving factions in a %i-faction game', (factionCount) => {
    const storage = new MemoryStorage()
    let state = createInitialGameState('surviving-factions', {
      boardSize: BOARD_SIZE_PRESETS.standard, factionCount,
    })
    const lastFaction = state.factionOrder[factionCount - 1]
    const attacker = state.units.find((unit) => unit.factionId === state.humanFactionId)!
    for (const defeated of state.factionOrder.slice(1, -1)) {
      const capital = state.sites.find((site) => site.capitalFor === defeated)!
      const adjacent = getHexNeighbors(capital.position, state.boardSize).find((position) =>
        state.tiles.some((tile) => positionKey(tile.position) === positionKey(position) &&
          TERRAIN_MOVEMENT_COST[tile.terrain] !== null),
      )!
      state = gameReducer({
        ...state,
        units: [{ ...attacker, type: 'archer', position: adjacent, movementRemaining: 2 }],
        selectedUnitId: attacker.id,
        sites: state.sites.map((site) => site.id === capital.id ? { ...site, hp: 1 } : site),
      }, { type: 'siteAttacked', attackerId: attacker.id, siteId: capital.id })
    }
    expect(state.phase).toBe('playing')
    expect(state.factionOrder).toEqual([state.humanFactionId, lastFaction])
    expect(saveGame(state, storage).ok).toBe(true)
    const loaded = loadGame(storage)
    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      const next = gameReducer(loaded.value.gameState, { type: 'turnEnded' })
      expect(next.activeFactionId).toBe(lastFaction)
      expect(gameReducer(next, { type: 'turnEnded' })).toMatchObject({
        activeFactionId: state.humanFactionId, turn: state.turn + 1,
      })
    }
    storeEnvelope(storage, { ...state, factionOrder: [state.humanFactionId, 'f2'] })
    expect(loadGame(storage)).toMatchObject({ ok: false, code: 'invalidData' })
  })

  it('round-trips completed buildings and an active City construction queue', () => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('save-buildings')
    const city = state.sites.find((site) => site.kind === 'city')!
    city.buildings = ['wall', 'granary']
    city.hp = 150
    city.maxHp = 150
    city.constructionQueue = {
      buildingId: 'market',
      turnsRemaining: 1,
      startedTurn: state.turn,
    }

    expect(saveGame(state, storage).ok).toBe(true)
    const loaded = loadGame(storage)
    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(
        loaded.value.gameState.sites.find((site) => site.id === city.id),
      ).toMatchObject({
        buildings: ['wall', 'granary'],
        hp: 150,
        maxHp: 150,
        constructionQueue: {
          buildingId: 'market',
          turnsRemaining: 1,
          startedTurn: state.turn,
        },
      })
    }
  })

  it('ignores legacy production-turn metadata on military sites without a schema change', () => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('save-military-no-production')
    const site = state.sites.find((candidate) => candidate.kind === 'farm')!
    site.kind = 'keep'
    site.level = undefined
    site.hp = 75
    site.maxHp = 75
    site.lastProducedTurn = state.turn

    expect(saveGame(state, storage).ok).toBe(true)
    const loaded = loadGame(storage)
    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.schemaVersion).toBe(GAME_SCHEMA_VERSION)
      expect(
        loaded.value.gameState.sites.find((candidate) => candidate.id === site.id)
          ?.lastProducedTurn,
      ).toBeUndefined()
    }
  })

  it('migrates schema 11 sites with empty building state', () => {
    const storage = new MemoryStorage()
    const current = createInitialGameState('schema-11-buildings')
    const legacy = {
      ...current,
      schemaVersion: 11,
      sites: current.sites.map(
        ({ buildings: _buildings, constructionQueue: _queue, ...site }) => {
          void _buildings
          void _queue
          return site
        },
      ),
    }
    storeEnvelope(storage, legacy, 11)

    const loaded = loadGame(storage)
    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.schemaVersion).toBe(GAME_SCHEMA_VERSION)
      expect(
        loaded.value.gameState.sites.every(
          (site) =>
            site.buildings.length === 0 &&
            site.constructionQueue === undefined,
        ),
      ).toBe(true)
    }
  })

  it('migrates schema 12 without inventing founders for existing sites', () => {
    const storage = new MemoryStorage()
    const current = createInitialGameState('schema-12-settlement')
    const legacy = { ...current, schemaVersion: 12 }
    storeEnvelope(storage, legacy, 12)

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.schemaVersion).toBe(GAME_SCHEMA_VERSION)
      expect(loaded.value.gameState.schemaVersion).toBe(GAME_SCHEMA_VERSION)
      expect(
        loaded.value.gameState.sites.every((site) => site.foundedBy === undefined),
      ).toBe(true)
    }
  })

  it('migrates schema 14 saves to easy difficulty', () => {
    const storage = new MemoryStorage()
    const current = createInitialGameState('schema-14-difficulty')
    const { difficulty: _difficulty, ...withoutDifficulty } = current
    void _difficulty
    const legacy = { ...withoutDifficulty, schemaVersion: 14 }
    storeEnvelope(storage, legacy, 14)

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.schemaVersion).toBe(GAME_SCHEMA_VERSION)
      expect(loaded.value.gameState.difficulty).toBe('easy')
    }
  })

  it('migrates schema 15 saves to standard mode', () => {
    const storage = new MemoryStorage()
    const current = createInitialGameState('schema-15-mode')
    const { gameMode: _gameMode, ...withoutGameMode } = current
    void _gameMode
    storeEnvelope(
      storage,
      { ...withoutGameMode, schemaVersion: 15 },
      15,
    )

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.gameState.gameMode).toBe('standard')
    }
  })

  it('migrates schema 13 towns and cities to their anchor tile', () => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('schema-13-single-tile-settlements')
    state.schemaVersion = 13
    const city = state.sites.find((site) => site.kind === 'city')!
    const town = state.sites.find((site) => site.kind === 'farm')!
    town.kind = 'town'
    delete town.level
    const freeTiles = state.tiles.filter((tile) => tile.siteId === undefined)
    const cityExtra = freeTiles[0]
    const townExtra = freeTiles[1]
    city.footprint = [city.position, cityExtra.position]
    town.footprint = [town.position, townExtra.position]
    cityExtra.siteId = city.id
    townExtra.siteId = town.id
    storeEnvelope(storage, state, 13)

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      const loadedCity = loaded.value.gameState.sites.find(
        (site) => site.id === city.id,
      )!
      const loadedTown = loaded.value.gameState.sites.find(
        (site) => site.id === town.id,
      )!
      expect(loadedCity.footprint).toEqual([city.position])
      expect(loadedTown.footprint).toEqual([town.position])
      expect(
        loaded.value.gameState.tiles.find((tile) => tile.id === cityExtra.id)
          ?.siteId,
      ).toBeUndefined()
      expect(
        loaded.value.gameState.tiles.find((tile) => tile.id === townExtra.id)
          ?.siteId,
      ).toBeUndefined()
    }
  })

  it('round-trips civilian units and founded site ownership metadata', () => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('schema-13-settlement')
    const unit = state.units.find((candidate) => candidate.factionId === 'player')!
    unit.type = 'builder'
    unit.movementRemaining = 2
    const site = state.sites.find((candidate) => candidate.ownerId === 'player')!
    site.foundedBy = 'player'

    expect(saveGame(state, storage).ok).toBe(true)
    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.gameState.units.find(({ id }) => id === unit.id)?.type).toBe(
        'builder',
      )
      expect(
        loaded.value.gameState.sites.find(({ id }) => id === site.id)?.foundedBy,
      ).toBe('player')
    }
  })

  it('defaults schema 8 saves without a map type to balanced', () => {
    const storage = new MemoryStorage()
    const state = createSchema8State('legacy-map-type')
    const legacyState: Partial<typeof state> = { ...state }
    delete legacyState.mapType
    storeEnvelope(storage, legacyState, 8)

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) expect(loaded.value.gameState.mapType).toBe('balanced')
  })

  it.each([5, 20, 22, 23])(
    'loads and re-saves map generation version %s games',
    (mapGenerationVersion) => {
    const storage = new MemoryStorage()
    const state = createInitialGameState(`generation-v${mapGenerationVersion}`)
    state.mapGenerationVersion = mapGenerationVersion
    storeEnvelope(storage, state)

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.gameState.mapGenerationVersion).toBe(
        mapGenerationVersion,
      )
      expect(saveGame(loaded.value.gameState, storage).ok).toBe(true)
    }
    expect(MAP_GENERATION_VERSION).toBe(25)
    },
  )

  it('loads schema 8 saves created with the previous 15x10 board', () => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('legacy-tiny-board', {
      boardSize: { columns: 15, rows: 10 },
      factionCount: 2,
    })
    state.schemaVersion = 8
    const removed = new Set(
      state.sites
        .filter((site) => site.kind === 'outpost' || site.kind === 'blacksmith')
        .map((site) => site.id),
    )
    state.sites = state.sites
      .filter((site) => !removed.has(site.id))
      .map(({ level: _level, ...site }) => {
        void _level
        return site.kind === 'city'
          ? { ...site, kind: 'castle' as never }
          : site
      })
    state.tiles = state.tiles.map((tile) => {
      if (!tile.siteId || !removed.has(tile.siteId)) return tile
      const { siteId: _siteId, ...withoutSite } = tile
      void _siteId
      return withoutSite
    })
    storeEnvelope(storage, state, 8)

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.gameState.boardSize).toEqual({ columns: 15, rows: 10 })
    }
  })

  it('loads schema 8 saves created with the previous 21x14 board', () => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('legacy-small-board', {
      boardSize: { columns: 21, rows: 14 },
      factionCount: 2,
    })
    state.schemaVersion = 8
    const removed = new Set(
      state.sites
        .filter((site) => site.kind === 'outpost' || site.kind === 'blacksmith')
        .map((site) => site.id),
    )
    state.sites = state.sites
      .filter((site) => !removed.has(site.id))
      .map(({ level: _level, lastDevelopedTurn: _lastDevelopedTurn, ...site }) => {
        void _level
        void _lastDevelopedTurn
        return site.kind === 'city'
          ? { ...site, kind: 'castle' as never }
          : site
      })
    state.tiles = state.tiles.map((tile) => {
      if (!tile.siteId || !removed.has(tile.siteId)) return tile
      const { siteId: _siteId, ...withoutSite } = tile
      void _siteId
      return withoutSite
    })
    storeEnvelope(storage, state, 8)

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.gameState.boardSize).toEqual({ columns: 21, rows: 14 })
    }
  })

  it('migrates schema 7 town and farm site IDs to their explicit types', () => {
    const storage = new MemoryStorage()
    const state = createSchema8State('site-type-migration')
    const legacyState = {
      ...state,
      schemaVersion: 7,
      sites: state.sites.map((site) => ({
        ...site,
        kind: site.kind === 'village' ? 'city' : site.kind === 'farm' ? 'village' : site.kind,
      })),
    }
    storeEnvelope(storage, legacyState, 7)

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.gameState.sites.filter((site) => site.kind === 'village')).toHaveLength(2)
      expect(loaded.value.gameState.sites.filter((site) => site.kind === 'farm')).toHaveLength(2)
      expect(loaded.value.gameState.sites.filter((site) => site.kind === 'town')).toHaveLength(0)
      expect(
        loaded.value.gameState.sites
          .filter((site) => site.kind === 'farm' || site.kind === 'mine')
          .every((site) => site.level === 1),
      ).toBe(true)
    }
  })

  it('migrates an eight-site schema 8 save to the current schema with one-tile cities', () => {
    const storage = new MemoryStorage()
    const state = createSchema8State('schema-8-migration')
    state.mapGenerationVersion = 21
    storeEnvelope(storage, state, 8)

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.schemaVersion).toBe(GAME_SCHEMA_VERSION)
      expect(loaded.value.gameState.schemaVersion).toBe(GAME_SCHEMA_VERSION)
      expect(loaded.value.gameState.mapGenerationVersion).toBe(21)
      expect(loaded.value.gameState.sites).toHaveLength(8)
      expect(
        loaded.value.gameState.sites
          .filter((site) => site.kind === 'farm' || site.kind === 'mine')
          .every((site) => site.level === 1),
      ).toBe(true)
      expect(
        loaded.value.gameState.sites
          .filter((site) => site.kind === 'city')
          .map((site) => site.footprint),
      ).toEqual(
        loaded.value.gameState.sites
          .filter((site) => site.kind === 'city')
          .map((site) => [site.position]),
      )
      expect(loaded.value.gameState.sites.every((site) => site.lastDevelopedTurn === undefined)).toBe(true)
    }
  })

  it('migrates schema 9 fortified sites to full kind-specific hp while preserving site data', () => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('schema-9-site-hp')
    state.schemaVersion = 9
    state.mapGenerationVersion = 21
    const city = state.sites.find((site) => site.kind === 'city')!
    const farm = state.sites.find((site) => site.kind === 'farm')!
    farm.level = 2
    farm.lastDevelopedTurn = 1
    state.sites = state.sites.map(({ hp: _hp, maxHp: _maxHp, ...site }) => {
      void _hp
      void _maxHp
      return site.kind === 'city'
        ? { ...site, kind: 'castle' as never }
        : site
    })
    storeEnvelope(storage, state, 9)

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.schemaVersion).toBe(GAME_SCHEMA_VERSION)
      expect(loaded.value.gameState.schemaVersion).toBe(GAME_SCHEMA_VERSION)
      expect(loaded.value.gameState.mapGenerationVersion).toBe(21)
      expect(loaded.value.gameState.sites.find((site) => site.id === city.id)?.footprint).toEqual([
        city.position,
      ])
      expect(loaded.value.gameState.sites.find((site) => site.id === farm.id)).toMatchObject({
        level: 2,
        lastDevelopedTurn: 1,
      })
      for (const site of loaded.value.gameState.sites) {
        if (isFortifiedSiteKind(site.kind)) {
          expect(site).toMatchObject({
            hp: getSiteMaxHp(site.kind),
            maxHp: getSiteMaxHp(site.kind),
          })
        } else {
          expect(site.hp).toBeUndefined()
          expect(site.maxHp).toBeUndefined()
        }
      }
    }
  })

  it('migrates schema 10 city and castle kinds to town and city', () => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('schema-10-site-kinds')
    state.schemaVersion = 10
    const capital = state.sites.find((site) => site.kind === 'city')!
    state.sites = state.sites.map((site) =>
      site.kind === 'city'
        ? {
            ...site,
            kind: 'castle' as never,
            name: site.id === capital.id ? '청색 성' : site.name,
          }
        : site,
    )
    const settlement = state.sites.find((site) => site.kind === 'farm')!
    const footprint = getTownFootprintCandidates(
      settlement.position,
      state.boardSize,
    ).find((candidate) =>
      candidate.every((position) => {
        const tile = state.tiles.find(
          (candidateTile) =>
            positionKey(candidateTile.position) === positionKey(position),
        )
        return tile && (tile.siteId === undefined || tile.siteId === settlement.id)
      }),
    )!
    settlement.kind = 'city'
    delete settlement.level
    settlement.footprint = footprint
    const footprintKeys = new Set(footprint.map(positionKey))
    state.tiles = state.tiles.map((tile) =>
      footprintKeys.has(positionKey(tile.position))
        ? { ...tile, siteId: settlement.id }
        : tile,
    )
    storeEnvelope(storage, state, 10)

    const loaded = loadGame(storage)

    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.schemaVersion).toBe(GAME_SCHEMA_VERSION)
      expect(
        loaded.value.gameState.sites.find((site) => site.id === settlement.id),
      ).toMatchObject({ kind: 'town', footprint: [settlement.position] })
      expect(
        loaded.value.gameState.sites.find((site) => site.id === capital.id),
      ).toMatchObject({
        kind: 'city',
        name: '청색 도시',
        hp: 120,
        maxHp: 120,
      })
    }
  })

  it('round-trips a valid town footprint and development turn', () => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('city-roundtrip')
    state.turn = 3
    const village = state.sites.find((site) => site.kind === 'farm')!
    village.kind = 'village'
    delete village.level
    const footprint = getTownFootprintCandidates(village.position, state.boardSize).find(
      (candidate) =>
        candidate.every((position) => {
          const tile = state.tiles.find(
            (candidateTile) => positionKey(candidateTile.position) === positionKey(position),
          )
          return (
            tile &&
            TERRAIN_MOVEMENT_COST[tile.terrain] !== null &&
            (tile.siteId === undefined || tile.siteId === village.id)
          )
        }),
    )!
    village.kind = 'town'
    village.footprint = footprint
    village.lastDevelopedTurn = 2
    const footprintKeys = new Set(footprint.map(positionKey))
    state.tiles = state.tiles.map((tile) =>
      footprintKeys.has(positionKey(tile.position))
        ? { ...tile, siteId: village.id }
        : tile,
    )

    expect(saveGame(state, storage).ok).toBe(true)
    const loaded = loadGame(storage)
    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.gameState.sites.find((site) => site.id === village.id)).toMatchObject({
        kind: 'town',
        footprint,
        lastDevelopedTurn: 2,
      })
    }
  })

  it.each([
    ['missing level', (state: GameState) => { delete state.sites.find((site) => site.kind === 'farm')!.level }],
    ['invalid level', (state: GameState) => { state.sites.find((site) => site.kind === 'mine')!.level = 4 as never }],
    ['invalid town footprint', (state: GameState) => {
      const village = state.sites.find((site) => site.kind === 'farm')!
      village.kind = 'town'
      delete village.level
      village.footprint = [village.position, { q: village.position.q + 1, r: village.position.r }]
    }],
    ['shifted footprint on a farm', (state: GameState) => {
      state.sites.find((site) => site.kind === 'farm')!.footprint =
        [state.sites.find((site) => site.kind === 'mine')!.position]
    }],
    ['multi-tile footprint on a farm', (state: GameState) => {
      const farm = state.sites.find((site) => site.kind === 'farm')!
      farm.footprint = [farm.position, state.sites.find((site) => site.kind === 'mine')!.position]
    }],
    ['future development turn', (state: GameState) => { state.sites[0].lastDevelopedTurn = state.turn + 1 }],
    ['invalid founder', (state: GameState) => { state.sites[0].foundedBy = 'neutral' as never }],
    ['missing fortified hp', (state: GameState) => { delete state.sites.find((site) => site.kind === 'city')!.hp }],
    ['fractional fortified hp', (state: GameState) => { state.sites.find((site) => site.kind === 'city')!.hp = 1.5 }],
    ['zero fortified hp', (state: GameState) => { state.sites.find((site) => site.kind === 'city')!.hp = 0 }],
    ['hp above max', (state: GameState) => {
      const site = state.sites.find((candidate) => candidate.kind === 'city')!
      site.hp = site.maxHp! + 1
    }],
    ['wrong fortified max hp', (state: GameState) => { state.sites.find((site) => site.kind === 'city')!.maxHp = 1 }],
    ['hp on nonfortified site', (state: GameState) => { state.sites.find((site) => site.kind === 'farm')!.hp = 1 }],
    ['max hp on nonfortified site', (state: GameState) => { state.sites.find((site) => site.kind === 'farm')!.maxHp = 1 }],
    ['duplicate buildings', (state: GameState) => {
      state.sites.find((site) => site.kind === 'city')!.buildings = ['market', 'market']
    }],
    ['building on a non-City site', (state: GameState) => {
      state.sites.find((site) => site.kind === 'farm')!.buildings = ['granary']
    }],
    ['queue duplicates a completed building', (state: GameState) => {
      const city = state.sites.find((site) => site.kind === 'city')!
      city.buildings = ['market']
      city.constructionQueue = { buildingId: 'market', turnsRemaining: 1, startedTurn: state.turn }
    }],
    ['future construction turn', (state: GameState) => {
      const city = state.sites.find((site) => site.kind === 'city')!
      city.constructionQueue = { buildingId: 'market', turnsRemaining: 1, startedTurn: state.turn + 1 }
    }],
  ])('rejects current-schema sites with %s', (_, mutate) => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('invalid-site-schema')
    mutate(state)
    storeEnvelope(storage, state)

    expect(loadGame(storage)).toMatchObject({ ok: false, code: 'invalidData' })
  })

  it.each([4, 5])('safely rejects legacy square-map schema %s', (schemaVersion) => {
    const storage = new MemoryStorage()
    storeEnvelope(storage, {}, schemaVersion)

    const result = loadGame(storage)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('unsupportedVersion')
      expect(result.message).toContain('재시작')
    }
  })

  it.each([
    ['empty seed', (state: ReturnType<typeof createInitialGameState>) => { state.mapSeed = '' }],
    ['generation version', (state: ReturnType<typeof createInitialGameState>) => { state.mapGenerationVersion = 1 }],
    ['unknown map type', (state: ReturnType<typeof createInitialGameState>) => { state.mapType = 'oceanic' as never }],
    ['out-of-board coordinate', (state: ReturnType<typeof createInitialGameState>) => { state.tiles[0].position = { q: 20, r: 0 } }],
    ['unknown terrain', (state: ReturnType<typeof createInitialGameState>) => { state.tiles[0].terrain = 'lava' as never }],
    ['broken site reference', (state: ReturnType<typeof createInitialGameState>) => { state.tiles.find((tile) => tile.siteId)!.siteId = 'missing' }],
  ])('rejects invalid %s data', (_, mutate) => {
    const storage = new MemoryStorage()
    const state = createInitialGameState('invalid-save')
    mutate(state)
    storeEnvelope(storage, state)

    expect(loadGame(storage)).toMatchObject({ ok: false, code: 'invalidData' })
  })

  it('reports malformed, missing, and unavailable storage safely', () => {
    const empty = new MemoryStorage()
    expect(inspectSavedGame(empty)).toMatchObject({ ok: false, code: 'notFound' })
    empty.setItem(SAVE_STORAGE_KEY, '{bad json')
    expect(loadGame(empty)).toMatchObject({ ok: false, code: 'invalidData' })

    const throwing: StorageLike = {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
      removeItem: () => { throw new Error('blocked') },
    }
    expect(saveGame(createInitialGameState('blocked'), throwing)).toMatchObject({ ok: false, code: 'storageUnavailable' })
    expect(loadGame(throwing)).toMatchObject({ ok: false, code: 'storageUnavailable' })
    expect(deleteSavedGame(throwing)).toMatchObject({ ok: false, code: 'storageUnavailable' })
  })

  it('deletes an existing save', () => {
    const storage = new MemoryStorage()
    saveGame(createInitialGameState('delete'), storage)
    expect(deleteSavedGame(storage)).toEqual({ ok: true, value: undefined })
    expect(loadGame(storage)).toMatchObject({ ok: false, code: 'notFound' })
  })
})
