/**
 * Crowd-captain tie-break — ticket #296.
 *
 * The solver captains whichever starter has the highest projected points.
 * When that lead is small, the projection is noise more than signal, and a
 * backtest over GW1–12 (decisions/ticket-296.md) showed that following the
 * most-captained player from the last finished gameweek did better in the
 * close calls. This module applies that rule to ONE plan's current-gameweek
 * picks. Pure: no I/O, the caller supplies the crowd captain and minutes.
 *
 * The rule — swap only if ALL hold:
 *   - there is a crowd captain (a finished gameweek before the target one);
 *   - the crowd captain is in this plan's starting XI and isn't captain already;
 *   - the crowd captain's projected minutes are at least CROWD_CAPTAIN_MIN_MINUTES;
 *   - the crowd captain is projected no more than CROWD_CAPTAIN_MARGIN below
 *     the solver's captain.
 * On a swap the crowd captain becomes captain and the old captain becomes
 * vice. If the crowd captain was vice, the two simply trade places.
 */

/** How far (in projected points) the crowd captain may trail the solver's captain and still take the armband. */
export const CROWD_CAPTAIN_MARGIN = 1.0

/** The crowd captain must be projected to play at least this many minutes. */
export const CROWD_CAPTAIN_MIN_MINUTES = 60

export interface CrowdCaptainPick {
  playerId: number
  isLineup: boolean
  isCaptain: boolean
  isViceCaptain: boolean
  expectedPoints: number
}

export interface CrowdCaptainInput<P extends CrowdCaptainPick> {
  /** One plan's picks for the target gameweek only. */
  picks: readonly P[]
  /** gameweeks.most_captained of the latest finished gameweek before the target one; null when there is none. */
  crowdCaptainId: number | null
  /** The crowd captain's projected minutes for the target gameweek; null when unknown. */
  crowdCaptainProjectedMinutes: number | null
}

export interface CrowdCaptainSwap {
  oldCaptainId: number
  newCaptainId: number
  oldCaptainProjection: number
  newCaptainProjection: number
}

export type CrowdCaptainSkipReason =
  | 'no-crowd-captain'
  | 'no-solver-captain'
  | 'already-captain'
  | 'not-in-xi'
  | 'minutes-unknown'
  | 'minutes-too-low'
  | 'gap-too-large'

export interface CrowdCaptainResult<P extends CrowdCaptainPick> {
  /** The picks with captain/vice flags updated (a new array; the input is untouched). Same array contents as the input when no swap happens. */
  picks: P[]
  swap: CrowdCaptainSwap | null
  skipReason: CrowdCaptainSkipReason | null
}

// Small tolerance so a gap of exactly the margin (stored as floats) still counts.
const EPSILON = 1e-9

export function applyCrowdCaptainTieBreak<P extends CrowdCaptainPick>(input: CrowdCaptainInput<P>): CrowdCaptainResult<P> {
  const { picks, crowdCaptainId, crowdCaptainProjectedMinutes } = input
  const unchanged = (skipReason: CrowdCaptainSkipReason): CrowdCaptainResult<P> => ({ picks: [...picks], swap: null, skipReason })

  if (crowdCaptainId === null) return unchanged('no-crowd-captain')
  const solverCaptain = picks.find((p) => p.isLineup && p.isCaptain)
  if (!solverCaptain) return unchanged('no-solver-captain')
  if (solverCaptain.playerId === crowdCaptainId) return unchanged('already-captain')
  const crowd = picks.find((p) => p.isLineup && p.playerId === crowdCaptainId)
  if (!crowd) return unchanged('not-in-xi')
  if (crowdCaptainProjectedMinutes === null || !Number.isFinite(crowdCaptainProjectedMinutes)) return unchanged('minutes-unknown')
  if (crowdCaptainProjectedMinutes < CROWD_CAPTAIN_MIN_MINUTES) return unchanged('minutes-too-low')
  if (solverCaptain.expectedPoints - crowd.expectedPoints > CROWD_CAPTAIN_MARGIN + EPSILON) return unchanged('gap-too-large')

  const updated = picks.map((p) => {
    if (p.playerId === crowd.playerId) return { ...p, isCaptain: true, isViceCaptain: false }
    if (p.playerId === solverCaptain.playerId) return { ...p, isCaptain: false, isViceCaptain: true }
    if (p.isViceCaptain) return { ...p, isViceCaptain: false }
    return p
  })
  return {
    picks: updated,
    swap: {
      oldCaptainId: solverCaptain.playerId,
      newCaptainId: crowd.playerId,
      oldCaptainProjection: solverCaptain.expectedPoints,
      newCaptainProjection: crowd.expectedPoints,
    },
    skipReason: null,
  }
}
