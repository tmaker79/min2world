import { expect, it } from 'vitest'
import { sequenceGame } from './aiArena'

it('keeps a killed archer at zero HP when production reuses its ID during the reply', () => {
  const { rows } = sequenceGame('quick-ai-sequence-train-v5-0', ['v3', 'search'], 1)
  const scene = rows.find((row) => row.step === 729)!
  const archer = scene.units.findIndex((unit) => unit.id === 'f2-archer-produced-1')
  expect(archer).toBeGreaterThanOrEqual(0)
  expect(scene.initial.hp[archer]).toBeGreaterThan(0)
  expect(scene.branches[0].beforeReply.hp[archer]).toBe(0)
  expect(scene.branches[0].afterReply.hp[archer]).toBe(0)
}, 20_000)
