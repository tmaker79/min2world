import type { Policy } from './tacticalSearch'

export function quickAiPolicy(): Policy {
  if (import.meta.env.DEV) {
    const candidate = new URLSearchParams(window.location.search).get('ai')
    if (candidate === 'baseline' || candidate === 'search' || candidate === 'learned') return candidate
  }
  return 'learned'
}
