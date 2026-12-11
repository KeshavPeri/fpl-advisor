import { describe, expect, it } from 'vitest'
import {
  applyCrowdCaptainTieBreak,
  CROWD_CAPTAIN_MARGIN,
  CROWD_CAPTAIN_MIN_MINUTES,
  type CrowdCaptainPick,
} from './crowdCaptain.ts'

// Player 1 = solver captain (8.0), 2 = vice (6.0), 3 = crowd captain, 4..11 other starters, 12 on the bench.
function plan(crowdPoints: number, opts: { crowdIsVice?: boolean; crowdOnBench?: boolean } = {}): CrowdCaptainPick[] {
  const picks: CrowdCaptainPick[] = [
    { playerId: 1, isLineup: true, isCaptain: true, isViceCaptain: false, expectedPoints: 8.0 },
    { playerId: 2, isLineup: true, isCaptain: false, isViceCaptain: !opts.crowdIsVice, expectedPoints: 6.0 },
    { playerId: 3, isLineup: !opts.crowdOnBench, isCaptain: false, isViceCaptain: !!opts.crowdIsVice, expectedPoints: crowdPoints },
  ]
  for (let id = 4; id <= 11; id++) picks.push({ playerId: id, isLineup: true, isCaptain: false, isViceCaptain: false, expectedPoints: 4 })
  picks.push({ playerId: 12, isLineup: false, isCaptain: false, isViceCaptain: false, expectedPoints: 2 })
  return picks
}

const captainOf = (picks: CrowdCaptainPick[]) => picks.filter((p) => p.isCaptain).map((p) => p.playerId)
const viceOf = (picks: CrowdCaptainPick[]) => picks.filter((p) => p.isViceCaptain).map((p) => p.playerId)

describe('applyCrowdCaptainTieBreak', () => {
  it('uses a margin of 1.0 and a minutes floor of 60', () => {
    expect(CROWD_CAPTAIN_MARGIN).toBe(1.0)
    expect(CROWD_CAPTAIN_MIN_MINUTES).toBe(60)
  })

  it('changes nothing when there is no finished gameweek (no crowd captain)', () => {
    const r = applyCrowdCaptainTieBreak({ picks: plan(7.5), crowdCaptainId: null, crowdCaptainProjectedMinutes: 90 })
    expect(r.swap).toBeNull()
    expect(r.skipReason).toBe('no-crowd-captain')
    expect(captainOf(r.picks)).toEqual([1])
  })

  it('changes nothing when the crowd captain is not in the XI', () => {
    const r = applyCrowdCaptainTieBreak({ picks: plan(7.5, { crowdOnBench: true }), crowdCaptainId: 3, crowdCaptainProjectedMinutes: 90 })
    expect(r.skipReason).toBe('not-in-xi')
    expect(captainOf(r.picks)).toEqual([1])
  })

  it('changes nothing when the crowd captain is not in the squad at all', () => {
    const r = applyCrowdCaptainTieBreak({ picks: plan(7.5), crowdCaptainId: 999, crowdCaptainProjectedMinutes: 90 })
    expect(r.skipReason).toBe('not-in-xi')
  })

  it('swaps on a gap of 0.9: crowd captain becomes captain, old captain becomes vice', () => {
    const r = applyCrowdCaptainTieBreak({ picks: plan(7.1), crowdCaptainId: 3, crowdCaptainProjectedMinutes: 90 })
    expect(r.swap).toEqual({ oldCaptainId: 1, newCaptainId: 3, oldCaptainProjection: 8.0, newCaptainProjection: 7.1 })
    expect(captainOf(r.picks)).toEqual([3])
    expect(viceOf(r.picks)).toEqual([1])
  })

  it('swaps on a gap of exactly the margin', () => {
    const r = applyCrowdCaptainTieBreak({ picks: plan(7.0), crowdCaptainId: 3, crowdCaptainProjectedMinutes: 90 })
    expect(r.swap).not.toBeNull()
  })

  it('does not swap on a gap of 1.1', () => {
    const r = applyCrowdCaptainTieBreak({ picks: plan(6.9), crowdCaptainId: 3, crowdCaptainProjectedMinutes: 90 })
    expect(r.swap).toBeNull()
    expect(r.skipReason).toBe('gap-too-large')
    expect(captainOf(r.picks)).toEqual([1])
    expect(viceOf(r.picks)).toEqual([2])
  })

  it('does not swap when the crowd captain is projected 59 minutes', () => {
    const r = applyCrowdCaptainTieBreak({ picks: plan(7.9), crowdCaptainId: 3, crowdCaptainProjectedMinutes: 59 })
    expect(r.skipReason).toBe('minutes-too-low')
    expect(captainOf(r.picks)).toEqual([1])
  })

  it('does not swap when the projected minutes are unknown', () => {
    const r = applyCrowdCaptainTieBreak({ picks: plan(7.9), crowdCaptainId: 3, crowdCaptainProjectedMinutes: null })
    expect(r.skipReason).toBe('minutes-unknown')
  })

  it('changes nothing when the crowd captain is already captain', () => {
    const r = applyCrowdCaptainTieBreak({ picks: plan(7.9), crowdCaptainId: 1, crowdCaptainProjectedMinutes: 90 })
    expect(r.skipReason).toBe('already-captain')
    expect(captainOf(r.picks)).toEqual([1])
    expect(viceOf(r.picks)).toEqual([2])
  })

  it('when the crowd captain was vice, the two trade places', () => {
    const r = applyCrowdCaptainTieBreak({ picks: plan(7.5, { crowdIsVice: true }), crowdCaptainId: 3, crowdCaptainProjectedMinutes: 90 })
    expect(captainOf(r.picks)).toEqual([3])
    expect(viceOf(r.picks)).toEqual([1])
  })

  it('leaves exactly one captain and one vice, and does not mutate the input', () => {
    const input = plan(7.5)
    const before = JSON.stringify(input)
    const r = applyCrowdCaptainTieBreak({ picks: input, crowdCaptainId: 3, crowdCaptainProjectedMinutes: 90 })
    expect(captainOf(r.picks)).toHaveLength(1)
    expect(viceOf(r.picks)).toHaveLength(1)
    expect(JSON.stringify(input)).toBe(before)
  })
})
