// Generate the weekly recommendation — ticket #47 (feature-list item 13,
// "the loop's last piece of thinking"). Runs after "Store solver output" in
// .github/workflows/solver-run.yml. Reads solver_runs/solver_picks
// (written by ticket #41's scripts/store-solver-output.ts) and
// public.player_match_stats (for the data-coverage check, product-brief.md
// §8), and writes Plan A/B/C to public.recommendations /
// public.recommendation_reasons.
//
// It does not run the solver and does not re-derive its picks — every
// number here comes from what ticket #41 already stored. See
// src/lib/recommendation/ for the pure functions this job wires together:
// the confidence band, the hit-cost arithmetic, bench-order interpretation,
// "what changed" (transfer in/out or an explicit roll), plan ranking, and
// the coverage check.
//
// ============================================================================
// `ft` and `transfer_count` — why this job derives them instead of reading
// the solver's own CSV columns.
// ============================================================================
// The solver's results CSV carries a `ft` (free transfers available) and a
// `transfer_count` (transfers made) column per row, and both arrive as
// floats with binary noise (`0.9999999999999996` for a true value of `1` —
// see this ticket's own Context section). But `scripts/store-solver-
// output.ts` (ticket #41, already merged and out of this ticket's scope —
// see its own Scope constraint) never persists either column into
// `solver_picks`; only `id, week, name, pos, type, team, buy_price,
// sell_price, xP, xMin, squad, lineup, bench, captain, vicecaptain,
// transfer_in, transfer_out, iter` are stored (verified by reading that
// migration and script directly). Re-deriving these two facts from data
// this job already has avoids touching #41's script or its migration,
// which this ticket's Scope constraint does not list:
//   - transfers made: the COUNT of `is_transfer_in` picks for a plan's
//     current gameweek — an exact integer, no floating-point noise enters
//     the picture at all.
//   - free transfers available: `squads.free_transfers` for the current
//     gameweek — the same integer value the solver itself was given via
//     `team.json`'s `transfers.limit` when scripts/build-solver-input.ts
//     built it.
// Both are still routed through src/lib/recommendation/rounding.ts's
// `roundSolverCount` before use regardless (a no-op on an already-exact
// integer) — see this ticket's DoD and that module's own tests
// (`0.9999999999999996` / `1.0000000000000044`) for the guard this
// defends, in case a future ticket wires the solver's raw columns in
// directly. This is a Tier 2 (HIGH-IMPACT) decision — see
// decisions/ticket-47.md.
//
// ============================================================================
// Which run's picks. solver_picks is "the current best plan", not history —
// except it isn't quite, and that gap is a real bug this ticket also fixes.
// ============================================================================
// solver_picks is upserted keyed on (solution_index, gameweek_id, player_id)
// — see scripts/store-solver-output.ts — so a row whose player differs from
// a NEWER run's pick for that same slot is never overwritten by the upsert;
// it just sits in the table forever under its OLDER run_id. Two solver_runs
// executions' worth of rows can coexist for the same gameweek as a result
// (ticket #60, found 20 Aug 2026 — the same fact src/lib/verdict/api.ts's
// own copy of this bug, fixed separately by ticket #72, is built on). This
// job discovers the HIGHEST run_id present with a minimal `run_id`-only
// read, then fetches every OTHER solver_picks column filtered to exactly
// that run_id at the query level (`.eq('run_id', latestRunId)`) — never an
// unfiltered read of the full row data. `filterPicksToRun` re-applies the
// same filter in memory as a second, independently-testable guard (see this
// file's own test for the two-runs-vs-one-run proof) — belt and suspenders,
// not a substitute for the query-level filter. The current gameweek is then
// the LOWEST gameweek_id among that run's own rows — "the first week in the
// solver's own output," never a hardcoded gameweek 1 and never today's
// wall-clock date (see this ticket's Notes).
//
// ============================================================================
// Plan distinctness (ticket #60) — collapsing, not padding.
// ============================================================================
// #47's own iteration_criteria bug (fixed in scripts/build-solver-input.ts,
// ticket #60) let the solver return "alternatives" that were really the
// same decision wearing a different bench player. Every solution the solver
// returns is still ranked and built into a full plan (unchanged from #47),
// but before anything is stored, src/lib/recommendation/distinctness.ts's
// collapseSameDecisionPlans() collapses any plans that share the same
// incoming player, the same captain, and a score within SCORE_TOLERANCE —
// keeping the highest-scoring survivor — and plan_index is re-assigned
// contiguously from 0 over what survives. Storing one or two plans instead
// of three is normal, not a shortfall: see detectIterationShortfall (which
// still separately reports when the SOLVER returned fewer than three raw
// solutions — a different fact from how many of those solutions turned out
// to be distinct decisions).
//
// ============================================================================
// Stale plan_index rows — now wired in. See decisions/ticket-60.md.
// ============================================================================
// Collapsing can shrink the stored set for a gameweek (e.g. last run stored
// plan_index 0/1/2, this run's collapse only produces 0/1). Upserting alone
// does not remove the now-stale plan_index 2 row. src/lib/recommendation/
// staleness.ts's computeStalePlanIndices() is the pure logic for deciding
// which rows are stale; RECOMMENDATIONS_DELETE_GRANT_MIGRATION (already
// applied to live Supabase — the Tier 1 question this ticket was blocked on
// is resolved, see decisions/ticket-60.md) grants service_role DELETE on
// public.recommendations. `writeRecommendationsWithStaleCleanup` (below)
// enforces the two required conditions: the new plans are upserted FIRST —
// so a crash or a failed delete never leaves the gameweek without its
// just-written Plan A — and any delete that does run is scoped to exactly
// this gameweek, at plan_index values at or above this run's new plan count
// (never a bare delete, never cross-gameweek). recommendation_reasons rows
// for a deleted plan follow via that table's own ON DELETE CASCADE FK
// (20260817090000_recommendations.sql) — Postgres performs a cascade
// without needing a DELETE grant on the child table itself, so no separate
// delete against recommendation_reasons is issued or needed.
//
// ============================================================================
// Wiring
// ============================================================================
// Reads exactly SUPABASE_URL and SUPABASE_SECRET_KEY. No VITE_-prefixed
// variable. Writes recommendations/recommendation_reasons: upserts every
// run, and — since ticket #60 — deletes stale plan_index rows for the
// current gameweek only, always AFTER the upsert (see "Stale plan_index
// rows" above). Also writes one job_runs row per execution, job_name
// 'solver-run' (matching build-solver-input.ts and store-solver-output.ts —
// every script in this one workflow shares a job_name so the workflow's
// history reads as one execution log).

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { assertRowCountMatches, fetchAllPages } from './lib/paginate.ts'
import { readActiveModelVersionConfig } from './lib/activeModelVersion.ts'
import {
  applyCoverageFloor,
  applyCrowdCaptainTieBreak,
  assignContiguousPlanIndices,
  buildReasonLines,
  checkCoverage,
  collapseSameDecisionPlans,
  computeHitCost,
  computeNetPoints,
  computePlanScore,
  computeStalePlanIndices,
  deriveConfidenceBand,
  deriveLineup,
  deriveTransferSummary,
  detectIterationShortfall,
  findCaptain,
  findViceCaptain,
  hasAnyCoverageGap,
  rankSolutions,
  roundSolverCount,
  SCORE_TOLERANCE,
  type ConfidenceBand,
  type CoveragePlayerRef,
  type CrowdCaptainSkipReason,
  type CoverageCheckedRole,
  type PlanDecisionKey,
} from '../src/lib/recommendation/index.ts'

const JOB_NAME = 'solver-run'
const RECOMMENDATIONS_MIGRATION = 'supabase/migrations/20260817090000_recommendations.sql'
const RECOMMENDATIONS_DELETE_GRANT_MIGRATION = 'supabase/migrations/20260820100000_recommendations_delete_grant.sql'
const SOLVER_OUTPUT_MIGRATION = 'supabase/migrations/20260816090000_solver_output.sql'
const SQUAD_STATE_MIGRATION = 'supabase/migrations/20260811180000_squad_state.sql'

/** Must match scripts/build-solver-input.ts's own `num_iterations` (3) — duplicated, not imported (scripts/*.ts jobs are standalone entry points, same convention as PROJECTION_HORIZON in scripts/emit-projections-csv.ts). Used only to size the shortfall report in job_runs.details; a solve that returns fewer distinct solutions than this is not a failure — see detectIterationShortfall. */
export const NUM_ITERATIONS_REQUESTED = 3

// ============================================================================
// Env
// ============================================================================

interface SupabaseEnv {
  url: string
  secretKey: string
}

function readSupabaseEnv(): SupabaseEnv | null {
  const url = process.env.SUPABASE_URL
  const secretKey = process.env.SUPABASE_SECRET_KEY
  const missing: string[] = []
  if (!url) missing.push('SUPABASE_URL')
  if (!secretKey) missing.push('SUPABASE_SECRET_KEY')

  if (missing.length > 0) {
    console.error(
      `${JOB_NAME}/generate-recommendations: required environment variables are not set. ` +
        `Both SUPABASE_URL and SUPABASE_SECRET_KEY must be set (missing: ${missing.join(', ')}). Making no network call.`,
    )
    return null
  }
  return { url: url as string, secretKey: secretKey as string }
}

// ============================================================================
// Errors
// ============================================================================

export class GenerateRecommendationsError extends Error {
  context: string
  constructor(message: string, context: string) {
    super(message)
    this.name = 'GenerateRecommendationsError'
    this.context = context
  }
}

interface PostgrestLikeError {
  code?: string
  message?: string
}

function isMissingTable(error: PostgrestLikeError, tableName: string): boolean {
  if (error.code === 'PGRST205' || error.code === '42P01') return true
  const message = error.message ?? ''
  return new RegExp(tableName).test(message) && /schema cache|does not exist|relation.*does not exist/i.test(message)
}

// ============================================================================
// job_runs
// ============================================================================

type JsonRecord = Record<string, unknown>

interface JobRunInput {
  status: 'success' | 'failure'
  message: string
  details: JsonRecord | null
  startedAt: Date
}

async function recordJobRun(supabase: SupabaseClient, input: JobRunInput): Promise<void> {
  const finishedAt = new Date()
  const { error } = await supabase.from('job_runs').insert({
    job_name: JOB_NAME,
    status: input.status,
    message: input.message,
    details: input.details,
    started_at: input.startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
  })
  if (error) {
    if (isMissingTable(error, 'job_runs')) {
      console.error(`${JOB_NAME}/generate-recommendations: table "job_runs" does not exist. Apply its migration before running this script.`)
    }
    throw new Error(`failed to record job_runs row: ${error.message}`)
  }
}

// ============================================================================
// Row shapes read from Supabase — only the fields this job uses.
// ============================================================================

interface SolverPickRow {
  solution_index: number
  gameweek_id: number
  player_id: number
  player_code: number | null
  is_lineup: boolean
  bench_order: number | null
  is_captain: boolean
  is_vice_captain: boolean
  is_transfer_in: boolean
  is_transfer_out: boolean
  expected_points: number
  run_id: number | null
}

interface SolverRunRow {
  id: number
  gameweek_id: number
  solver_status: string
}

interface SquadRow {
  gameweek_id: number
  free_transfers: number
}

interface PlayerRow {
  id: number
  web_name: string
}

interface MatchStatsCodeRow {
  player_code: number | null
}

// ============================================================================
// Pure helpers — no I/O, unit-testable with no database. Everything below
// this point that touches SolverPickRow[] is provable without Supabase.
// ============================================================================

/**
 * Which run's picks to build a recommendation from — the HIGHEST run_id
 * present among the given rows. `solver_picks` is upserted per-row by
 * `scripts/store-solver-output.ts`, so a horizon shift can leave rows from
 * an OLDER run under an older run_id sitting alongside a newer run's rows
 * (see this file's own header). Selecting the max run_id, then filtering
 * to only rows carrying it, is what keeps this job reading one execution's
 * complete, self-consistent output and never a mix of two. Returns null
 * when every row has a null run_id (should not happen for any row written
 * by ticket #41's script, but this function does not assume it).
 */
export function findLatestRunId(picks: readonly { run_id: number | null }[]): number | null {
  return picks.reduce<number | null>((max, p) => (p.run_id !== null && (max === null || p.run_id > max) ? p.run_id : max), null)
}

/**
 * The current gameweek — "the FIRST week in the solver's own output, not
 * gameweek 1 and not today's date" (this ticket's own Notes). The lowest
 * `gameweek_id` among the rows passed in — callers pass only the latest
 * run's own rows (see `findLatestRunId`), never the whole table, so this
 * cannot pick up a stale gameweek left over from an older, unrelated run.
 */
export function deriveCurrentGameweekId(runPicks: readonly { gameweek_id: number }[]): number {
  return runPicks.reduce((min, p) => Math.min(min, p.gameweek_id), Number.POSITIVE_INFINITY)
}

/**
 * Filters `picks` down to exactly the rows carrying `runId` — the single execution's rows this
 * job's recommendation is built from. Ticket #60 (found 20 Aug 2026): `solver_picks` is upserted
 * keyed on (solution_index, gameweek_id, player_id) — see scripts/store-solver-output.ts — so a
 * row whose player differs from a newer run's pick for that same slot is never overwritten and
 * can sit in the table under its OLDER run_id indefinitely. Two solver_runs executions' worth of
 * rows can therefore coexist for the same gameweek; without this filter, transfers_made (and
 * every other per-plan figure this job derives) would double-count across both. The main data
 * fetch in `main()` already filters at the query level (`.eq('run_id', runId)`); this function
 * re-applies the same filter in memory as a second, independently-testable guard — see this
 * file's test for the two-runs-vs-one-run proof.
 */
export function filterPicksToRun<T extends { run_id: number | null }>(picks: readonly T[], runId: number): T[] {
  return picks.filter((p) => p.run_id === runId)
}

// ============================================================================
// Stale plan_index rows — ticket #60. Pure orchestration: WHAT to write and
// delete, and in what order, decided here; the actual Supabase calls are
// injected by main() so this ordering and scoping is provable with no real
// database — same injection pattern as scripts/lib/paginate.ts's
// `fetchAllPages`.
// ============================================================================

export interface StaleRecommendationsDeleteSpec {
  gameweekId: number
  stalePlanIndices: number[]
}

/**
 * Upserts this run's new plans, then — ONLY once that upsert has succeeded — deletes any
 * previously-stored plan_index rows for this gameweek that the new set no longer covers. Never
 * the reverse: a crash or a failed delete must never leave a gameweek without its just-written
 * Plan A. `deleteStalePlans` is called only when there is something concrete to remove (never a
 * bare, unconditional delete), and only ever receives `gameweekId` (this run's own gameweek —
 * never another one) and the exact stale `plan_index` values (see `computeStalePlanIndices`) — a
 * caller wiring `deleteStalePlans` to a real Supabase call still owns adding its own filters, but
 * has no argument here it could use to build a delete spanning more than this one gameweek's
 * stale rows.
 */
export async function writeRecommendationsWithStaleCleanup(params: {
  gameweekId: number
  previousPlanIndices: readonly number[]
  newPlanIndices: readonly number[]
  upsertNewPlans: () => Promise<void>
  deleteStalePlans: (spec: StaleRecommendationsDeleteSpec) => Promise<void>
}): Promise<{ stalePlanIndices: number[] }> {
  await params.upsertNewPlans()
  const stalePlanIndices = computeStalePlanIndices(params.previousPlanIndices, params.newPlanIndices)
  if (stalePlanIndices.length > 0) {
    await params.deleteStalePlans({ gameweekId: params.gameweekId, stalePlanIndices })
  }
  return { stalePlanIndices }
}

// ============================================================================
// Pure-ish local helpers — thin glue between the DB row shapes above and
// src/lib/recommendation/'s pure input types. No I/O.
// ============================================================================

export interface PlanPlayerRef {
  playerId: number
  playerCode: number | null
}

/** Extracts the {playerId, playerCode} pair from any of src/lib/recommendation/'s already-camelCase pick shapes (transfer summary, lineup/bench entries, captain/vice-captain) — never from a raw snake_case SolverPickRow, which is mapped to those shapes first. */
function toPlayerRef(pick: { playerId: number; playerCode: number | null }): PlanPlayerRef {
  return { playerId: pick.playerId, playerCode: pick.playerCode }
}

/** Builds the coverage refs for one plan: transfer-in/out (skipped for a roll) plus captain and vice-captain — the players actually named in the recommendation (product-brief.md §8). */
export function buildCoverageRefs(params: {
  isRoll: boolean
  transferIn: PlanPlayerRef | null
  transferOut: PlanPlayerRef | null
  captain: PlanPlayerRef
  viceCaptain: PlanPlayerRef
}): CoveragePlayerRef[] {
  const refs: CoveragePlayerRef[] = []
  const push = (role: CoverageCheckedRole, ref: PlanPlayerRef | null) => {
    if (ref) refs.push({ role, playerId: ref.playerId, playerCode: ref.playerCode })
  }
  if (!params.isRoll) {
    push('transferIn', params.transferIn)
    push('transferOut', params.transferOut)
  }
  push('captain', params.captain)
  push('viceCaptain', params.viceCaptain)
  return refs
}

/** One plan's crowd-captain swap, as recorded in job_runs.details (ticket #296). */
export interface CrowdCaptainSwapRecord {
  gameweekId: number
  solutionIndex: number
  oldCaptainId: number
  newCaptainId: number
  oldCaptainProjection: number
  newCaptainProjection: number
}

/**
 * Ticket #296: apply the crowd-captain tie-break (src/lib/recommendation/
 * crowdCaptain.ts) to every solution's CURRENT-gameweek picks, before the
 * plans are scored and ranked, so the plan score, the ranking, the stored
 * captain/vice and the Telegram message all agree on the final captain.
 * Later gameweeks in the horizon are left exactly as the solver chose them.
 * Pure — returns a new map; the input rows are not mutated.
 */
export function applyCrowdCaptainToSolutions<T extends SolverPickRowLike>(params: {
  picksBySolution: ReadonlyMap<number, readonly T[]>
  currentGw: number
  crowdCaptainId: number | null
  crowdCaptainProjectedMinutes: number | null
}): { picksBySolution: Map<number, T[]>; swaps: CrowdCaptainSwapRecord[]; skipReasons: Record<number, CrowdCaptainSkipReason> } {
  const { currentGw, crowdCaptainId, crowdCaptainProjectedMinutes } = params
  const out = new Map<number, T[]>()
  const swaps: CrowdCaptainSwapRecord[] = []
  const skipReasons: Record<number, CrowdCaptainSkipReason> = {}
  for (const [solutionIndex, picks] of params.picksBySolution) {
    const current = picks.filter((p) => p.gameweek_id === currentGw)
    const result = applyCrowdCaptainTieBreak({
      picks: current.map((p) => ({
        playerId: p.player_id,
        isLineup: p.is_lineup,
        isCaptain: p.is_captain,
        isViceCaptain: p.is_vice_captain,
        expectedPoints: p.expected_points,
      })),
      crowdCaptainId,
      crowdCaptainProjectedMinutes,
    })
    if (!result.swap) {
      out.set(solutionIndex, [...picks])
      if (result.skipReason) skipReasons[solutionIndex] = result.skipReason
      continue
    }
    const flags = new Map(result.picks.map((p) => [p.playerId, p]))
    out.set(
      solutionIndex,
      picks.map((p) => {
        if (p.gameweek_id !== currentGw) return p
        const f = flags.get(p.player_id)
        return f ? { ...p, is_captain: f.isCaptain, is_vice_captain: f.isViceCaptain } : p
      }),
    )
    swaps.push({ gameweekId: currentGw, solutionIndex, ...result.swap })
  }
  return { picksBySolution: out, swaps, skipReasons }
}

/** The fields of a solver_picks row the crowd-captain step reads and rewrites. */
export interface SolverPickRowLike {
  gameweek_id: number
  player_id: number
  is_lineup: boolean
  is_captain: boolean
  is_vice_captain: boolean
  expected_points: number
}

/** What the crowd-captain step needs from the database (ticket #296). */
export interface CrowdCaptainInputs {
  sourceGameweekId: number | null
  crowdCaptainId: number | null
  projectedMinutes: number | null
  minutesModelVersion: string | null
  warning: string | null
}

/**
 * Reads gameweeks.most_captained for the latest FINISHED gameweek before
 * `currentGw`, and that player's projected minutes for `currentGw` from
 * player_projections (active model first, then the fallback model — the
 * same pair scripts/lib/activeModelVersion.ts names). A failed read never
 * fails the job: the tie-break is an adjustment, so it is skipped with a
 * warning and the solver's own captain stands.
 */
async function fetchCrowdCaptainInputs(supabase: SupabaseClient, currentGw: number): Promise<CrowdCaptainInputs> {
  const none = (warning: string | null): CrowdCaptainInputs => ({
    sourceGameweekId: null,
    crowdCaptainId: null,
    projectedMinutes: null,
    minutesModelVersion: null,
    warning,
  })
  const { data: gwRow, error: gwError } = await supabase
    .from('gameweeks')
    .select('id, most_captained')
    .eq('finished', true)
    .lt('id', currentGw)
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle<{ id: number; most_captained: number | null }>()
  if (gwError) {
    const warning = `crowd-captain tie-break skipped: gameweeks lookup failed: ${gwError.message}`
    console.warn(`${JOB_NAME}/generate-recommendations: ${warning}`)
    return none(warning)
  }
  if (!gwRow || gwRow.most_captained === null) {
    return { ...none(null), sourceGameweekId: gwRow?.id ?? null }
  }

  let models: { active: string; fallback: string }
  try {
    models = readActiveModelVersionConfig()
  } catch (err) {
    const warning = `crowd-captain tie-break skipped: ${err instanceof Error ? err.message : String(err)}`
    console.warn(`${JOB_NAME}/generate-recommendations: ${warning}`)
    return { ...none(warning), sourceGameweekId: gwRow.id, crowdCaptainId: gwRow.most_captained }
  }
  const { data: projRows, error: projError } = await supabase
    .from('player_projections')
    .select('model_version, expected_minutes')
    .eq('gameweek_id', currentGw)
    .eq('player_id', gwRow.most_captained)
    .in('model_version', [models.active, models.fallback])
    .returns<{ model_version: string; expected_minutes: number | string | null }[]>()
  if (projError) {
    const warning = `crowd-captain tie-break skipped: player_projections lookup failed: ${projError.message}`
    console.warn(`${JOB_NAME}/generate-recommendations: ${warning}`)
    return { ...none(warning), sourceGameweekId: gwRow.id, crowdCaptainId: gwRow.most_captained }
  }
  const row =
    (projRows ?? []).find((r) => r.model_version === models.active) ?? (projRows ?? []).find((r) => r.model_version === models.fallback)
  const minutes = row && row.expected_minutes !== null ? Number(row.expected_minutes) : null
  return {
    sourceGameweekId: gwRow.id,
    crowdCaptainId: gwRow.most_captained,
    projectedMinutes: minutes !== null && Number.isFinite(minutes) ? minutes : null,
    minutesModelVersion: row?.model_version ?? null,
    warning: null,
  }
}

// ============================================================================
// Main
// ============================================================================

async function main(): Promise<void> {
  const startedAt = new Date()
  const env = readSupabaseEnv()
  if (!env) {
    process.exit(1)
    return
  }
  const supabase = createClient(env.url, env.secretKey)

  try {
    // --------------------------------------------------------------------
    // 1a. Discover the latest run — a minimal `run_id`-only read, paginated
    //     and count-verified same as any other read this job does (scripts/
    //     lib/paginate.ts's file header). This is necessarily unfiltered
    //     (there is no run to filter BY yet); ticket #60's "filter every
    //     read of solver_picks to the run the recommendation is built from"
    //     applies to the substantive data fetch in step 1b, which this
    //     step's only job is to make possible without ever reading the full
    //     row data for more than one run.
    // --------------------------------------------------------------------
    const {
      rows: runIdRows,
      error: runIdError,
      pages: runIdPagesFetched,
    } = await fetchAllPages<{ run_id: number | null }>((from, to) =>
      supabase
        .from('solver_picks')
        .select('run_id')
        .order('solution_index', { ascending: true })
        .order('gameweek_id', { ascending: true })
        .order('player_id', { ascending: true })
        .range(from, to)
        .returns<{ run_id: number | null }[]>(),
    )
    if (runIdError) {
      if (isMissingTable(runIdError, 'solver_picks')) {
        throw new GenerateRecommendationsError(`the "solver_picks" table does not exist. Apply ${SOLVER_OUTPUT_MIGRATION} first.`, 'solver_picks')
      }
      throw new GenerateRecommendationsError(`solver_picks run_id lookup failed: ${runIdError.message}`, 'solver_picks')
    }
    const { count: runIdExpectedByCount, error: runIdCountError } = await supabase
      .from('solver_picks')
      .select('*', { count: 'exact', head: true })
    if (runIdCountError) {
      throw new GenerateRecommendationsError(`solver_picks count check failed: ${runIdCountError.message}`, 'solver_picks')
    }
    assertRowCountMatches('solver_picks (run discovery)', runIdRows.length, runIdExpectedByCount ?? 0)

    // --------------------------------------------------------------------
    // 2. No solve at all yet — a normal state (e.g. before #41's workflow
    //    has ever produced output), not a failure. Exit 0, write nothing —
    //    same shape as scripts/build-solver-input.ts's "no squad" path.
    // --------------------------------------------------------------------
    if (runIdRows.length === 0) {
      console.log(
        `${JOB_NAME}/generate-recommendations: "solver_picks" has no rows at all. Nothing to build a recommendation from — ` +
          'making no further request. Run the solver (scripts/store-solver-output.ts) before this job.',
      )
      process.exit(0)
      return
    }

    const latestRunId = findLatestRunId(runIdRows)
    if (latestRunId === null) {
      throw new GenerateRecommendationsError('every "solver_picks" row has a null run_id — cannot determine the latest solve.', 'solver_picks')
    }

    // --------------------------------------------------------------------
    // 1b. Every column, filtered at the query level to exactly the latest
    //     run (ticket #60) — never the whole table. `filterPicksToRun`
    //     re-applies the same filter in memory as a second, independently
    //     -testable guard (see this file's test); it is not a substitute
    //     for the `.eq('run_id', ...)` below, which is what keeps this job
    //     from ever pulling another execution's rows over the wire at all.
    // --------------------------------------------------------------------
    const {
      rows: fetchedRunPicks,
      error: picksError,
      pages: picksPagesFetched,
    } = await fetchAllPages<SolverPickRow>((from, to) =>
      supabase
        .from('solver_picks')
        .select(
          'solution_index, gameweek_id, player_id, player_code, is_lineup, bench_order, is_captain, is_vice_captain, is_transfer_in, is_transfer_out, expected_points, run_id',
        )
        .eq('run_id', latestRunId)
        .order('solution_index', { ascending: true })
        .order('gameweek_id', { ascending: true })
        .order('player_id', { ascending: true })
        .range(from, to)
        .returns<SolverPickRow[]>(),
    )
    if (picksError) {
      if (isMissingTable(picksError, 'solver_picks')) {
        throw new GenerateRecommendationsError(`the "solver_picks" table does not exist. Apply ${SOLVER_OUTPUT_MIGRATION} first.`, 'solver_picks')
      }
      throw new GenerateRecommendationsError(`solver_picks lookup failed: ${picksError.message}`, 'solver_picks')
    }
    const { count: picksExpectedByCount, error: picksCountError } = await supabase
      .from('solver_picks')
      .select('*', { count: 'exact', head: true })
      .eq('run_id', latestRunId)
    if (picksCountError) {
      throw new GenerateRecommendationsError(`solver_picks count check failed: ${picksCountError.message}`, 'solver_picks')
    }
    assertRowCountMatches('solver_picks', fetchedRunPicks.length, picksExpectedByCount ?? 0)
    const runPicks = filterPicksToRun(fetchedRunPicks, latestRunId)

    const currentGw = deriveCurrentGameweekId(runPicks)

    // Cross-check against solver_runs.gameweek_id — logged, not enforced,
    // since the picks themselves are the source of truth here (file
    // header). A mismatch would mean this job's assumption about which
    // rows belong together has drifted from ticket #41's own bookkeeping.
    const { data: solverRunRow, error: solverRunError } = await supabase
      .from('solver_runs')
      .select('id, gameweek_id, solver_status')
      .eq('id', latestRunId)
      .maybeSingle<SolverRunRow>()
    if (solverRunError) {
      if (isMissingTable(solverRunError, 'solver_runs')) {
        throw new GenerateRecommendationsError(`the "solver_runs" table does not exist. Apply ${SOLVER_OUTPUT_MIGRATION} first.`, 'solver_runs')
      }
      throw new GenerateRecommendationsError(`solver_runs lookup failed: ${solverRunError.message}`, 'solver_runs')
    }
    if (solverRunRow && solverRunRow.gameweek_id !== currentGw) {
      console.warn(
        `${JOB_NAME}/generate-recommendations: solver_runs.id=${latestRunId} recorded gameweek_id ${solverRunRow.gameweek_id}, but its ` +
          `own solver_picks rows' lowest gameweek_id is ${currentGw}. Using ${currentGw} (derived from the picks themselves — see file header).`,
      )
    }

    // --------------------------------------------------------------------
    // 4. squads.free_transfers for the current gameweek — the same figure
    //    the solver itself was given (team.json's transfers.limit), not
    //    the solver's own noisy `ft` CSV column (file header). A single-
    //    row lookup, not paginated (squads.gameweek_id is a primary key).
    // --------------------------------------------------------------------
    const { data: squadRow, error: squadError } = await supabase
      .from('squads')
      .select('gameweek_id, free_transfers')
      .eq('gameweek_id', currentGw)
      .maybeSingle<SquadRow>()
    if (squadError) {
      if (isMissingTable(squadError, 'squads')) {
        throw new GenerateRecommendationsError(`the "squads" table does not exist. Apply ${SQUAD_STATE_MIGRATION} first.`, 'squads')
      }
      throw new GenerateRecommendationsError(`squads lookup failed: ${squadError.message}`, 'squads')
    }
    if (!squadRow) {
      throw new GenerateRecommendationsError(
        `no "squads" row for gameweek ${currentGw}, but solver_picks already holds a solve for it — the squad the solver was ` +
          'given is missing from this app\'s own record. Re-check squads/squad_picks before re-running.',
        'squads',
      )
    }
    const freeTransfersAvailable = roundSolverCount(squadRow.free_transfers)

    // --------------------------------------------------------------------
    // 5. Score and rank every distinct solution present, across the WHOLE
    //    solve horizon (not just the current gameweek) — the same
    //    quantity the multi-period solver itself was optimising for. See
    //    src/lib/recommendation/score.ts and ranking.ts.
    // --------------------------------------------------------------------
    const solverPicksBySolution = new Map<number, SolverPickRow[]>()
    for (const pick of runPicks) {
      const list = solverPicksBySolution.get(pick.solution_index) ?? []
      list.push(pick)
      solverPicksBySolution.set(pick.solution_index, list)
    }

    // Ticket #296: crowd-captain tie-break, applied BEFORE scoring so the
    // plan score and ranking count the final captain double.
    const crowd = await fetchCrowdCaptainInputs(supabase, currentGw)
    const crowdCaptainResult = applyCrowdCaptainToSolutions({
      picksBySolution: solverPicksBySolution,
      currentGw,
      crowdCaptainId: crowd.crowdCaptainId,
      crowdCaptainProjectedMinutes: crowd.projectedMinutes,
    })
    const picksBySolution = crowdCaptainResult.picksBySolution
    for (const swap of crowdCaptainResult.swaps) {
      console.log(
        `${JOB_NAME}/generate-recommendations: crowd-captain tie-break — solution ${swap.solutionIndex}, gameweek ${swap.gameweekId}: ` +
          `captain ${swap.oldCaptainId} (${swap.oldCaptainProjection}) -> ${swap.newCaptainId} (${swap.newCaptainProjection}).`,
      )
    }

    const scoresBySolution = new Map<number, number>()
    for (const [solutionIndex, picks] of picksBySolution) {
      scoresBySolution.set(
        solutionIndex,
        computePlanScore(picks.map((p) => ({ isLineup: p.is_lineup, isCaptain: p.is_captain, expectedPoints: p.expected_points }))),
      )
    }

    const ranked = rankSolutions(scoresBySolution)
    const shortfall = detectIterationShortfall(NUM_ITERATIONS_REQUESTED, ranked.length)
    if (shortfall.isShortfall) {
      console.warn(
        `${JOB_NAME}/generate-recommendations: requested ${shortfall.requested} solutions, found ${shortfall.found} distinct ` +
          `solution_index value(s) for gameweek ${currentGw}. Storing what was found — not a failure (see ticket #47's DoD).`,
      )
    }

    // --------------------------------------------------------------------
    // 6. Per-plan facts: lineup, transfer summary, hit cost, gross/net —
    //    one PlanBuild per RAW solver solution (not yet collapsed).
    // --------------------------------------------------------------------
    interface PlanBuild {
      planIndex: number
      solutionIndex: number
      score: number
      isRoll: boolean
      transferIn: PlanPlayerRef | null
      transferOut: PlanPlayerRef | null
      captain: PlanPlayerRef
      viceCaptain: PlanPlayerRef
      startingXI: PlanPlayerRef[]
      bench: PlanPlayerRef[]
      transfersMade: number
      hitCost: number
      grossPoints: number
      netPoints: number
    }

    const rawPlans: PlanBuild[] = []
    for (const { solutionIndex, score, planIndex } of ranked) {
      const currentGwPicks = (picksBySolution.get(solutionIndex) ?? []).filter((p) => p.gameweek_id === currentGw)

      const { startingXI, bench } = deriveLineup(
        currentGwPicks.map((p) => ({
          playerId: p.player_id,
          playerCode: p.player_code,
          isLineup: p.is_lineup,
          benchOrder: p.bench_order,
          isCaptain: p.is_captain,
          isViceCaptain: p.is_vice_captain,
        })),
      )
      if (startingXI.length !== 11) {
        throw new GenerateRecommendationsError(
          `solution ${solutionIndex}, gameweek ${currentGw}: expected 11 starting players, found ${startingXI.length}. ` +
            'The stored solver output for this gameweek looks incomplete — re-check solver_picks before re-running.',
          'solver_picks',
        )
      }
      const captain = findCaptain(startingXI)
      const viceCaptain = findViceCaptain(startingXI)
      if (!captain || !viceCaptain) {
        throw new GenerateRecommendationsError(
          `solution ${solutionIndex}, gameweek ${currentGw}: missing a captain or vice-captain in the starting XI. ` +
            'The stored solver output for this gameweek looks incomplete — re-check solver_picks before re-running.',
          'solver_picks',
        )
      }

      const transferSummary = deriveTransferSummary(
        currentGwPicks.map((p) => ({
          playerId: p.player_id,
          playerCode: p.player_code,
          isTransferIn: p.is_transfer_in,
          isTransferOut: p.is_transfer_out,
        })),
      )
      const transfersMade = roundSolverCount(transferSummary.transfersMade)
      const hitCost = computeHitCost(transfersMade, freeTransfersAvailable)
      const grossPoints = score
      const netPoints = computeNetPoints(grossPoints, hitCost)

      rawPlans.push({
        planIndex,
        solutionIndex,
        score,
        isRoll: transferSummary.isRoll,
        transferIn: transferSummary.transferIn ? toPlayerRef(transferSummary.transferIn) : null,
        transferOut: transferSummary.transferOut ? toPlayerRef(transferSummary.transferOut) : null,
        captain: toPlayerRef(captain),
        viceCaptain: toPlayerRef(viceCaptain),
        startingXI: startingXI.map(toPlayerRef),
        bench: bench.map(toPlayerRef),
        transfersMade,
        hitCost,
        grossPoints,
        netPoints,
      })
    }

    // --------------------------------------------------------------------
    // 6b. Collapse same-decision plans (ticket #60) — see file header
    //     "Plan distinctness". rawPlans is already score-descending (it was
    //     built by iterating `ranked` in that order), which
    //     collapseSameDecisionPlans relies on to keep each group's
    //     highest-scoring member automatically. plan_index is re-assigned
    //     contiguously from 0 over whatever survives — never a gap like
    //     {0, 2} — and the outgoing player never enters the comparison (see
    //     distinctness.ts's own header).
    // --------------------------------------------------------------------
    const collapseCandidates: (PlanBuild & PlanDecisionKey)[] = rawPlans.map((p) => ({
      ...p,
      transferInPlayerId: p.transferIn?.playerId ?? null,
      captainPlayerId: p.captain.playerId,
    }))
    const { survivors, collapsedCount } = collapseSameDecisionPlans(collapseCandidates)
    const distinctPlans: PlanBuild[] = assignContiguousPlanIndices(survivors)

    // Storing fewer than three plans is normal — a partial collapse (e.g. 3 raw solutions ->
    // 2 distinct plans) errors and warns for nothing; ticket #60's DoD only asks for a notable
    // event in the specific case where EVERY raw solution turned out to be the same decision,
    // leaving nothing to choose between.
    if (rawPlans.length > 1 && distinctPlans.length === 1) {
      console.warn(
        `${JOB_NAME}/generate-recommendations: all ${rawPlans.length} raw solution(s) the solver returned for gameweek ` +
          `${currentGw} collapsed to a single distinct plan (same incoming player, same captain, score within ` +
          `${SCORE_TOLERANCE} point(s) of each other) — one clear course of action, no meaningfully different alternative ` +
          'this gameweek.',
      )
    }

    // Base confidence band: the gap between Plan A (best score) and Plan B
    // (second-best) AMONG THE DISTINCT PLANS, across the horizon — not the
    // raw solver solutions, which can disagree with the distinct count once
    // a collapse has happened. A single-distinct-plan solve has no "B" to
    // compare against — treated as maximally confident (Infinity gap ->
    // 'clear') since there is no competing alternative to hedge against;
    // the coverage floor below still applies per plan regardless (ticket
    // #60's DoD: not forced to 'coin-flip' merely for lack of a comparison).
    // Tier 3, logged in decisions/ticket-47.md and decisions/ticket-60.md.
    const scoreGap =
      distinctPlans.length >= 2 ? Math.abs(distinctPlans[0].score - distinctPlans[1].score) : Number.POSITIVE_INFINITY
    const baseBand: ConfidenceBand = deriveConfidenceBand(scoreGap)

    // --------------------------------------------------------------------
    // 7. Data-coverage check (product-brief.md §8) — every player named in
    //    a recommendation (transfer in/out, captain, vice-captain) across
    //    every DISTINCT plan, checked once in a single batch query.
    // --------------------------------------------------------------------
    const coverageRefsByPlan = new Map<number, CoveragePlayerRef[]>()
    const allCoverageCodes = new Set<number>()
    for (const plan of distinctPlans) {
      const refs = buildCoverageRefs(plan)
      coverageRefsByPlan.set(plan.planIndex, refs)
      for (const ref of refs) {
        if (ref.playerCode !== null) allCoverageCodes.add(ref.playerCode)
      }
    }

    const codesWithHistory = new Set<number>()
    let matchStatsRowsFetched = 0
    let matchStatsPagesFetchedTotal = 0
    if (allCoverageCodes.size > 0) {
      const codesArray = [...allCoverageCodes]
      const {
        rows: matchStatsRows,
        error: matchStatsError,
        pages: matchStatsPagesFetched,
      } = await fetchAllPages<MatchStatsCodeRow>((from, to) =>
        supabase
          .from('player_match_stats')
          .select('player_code')
          .in('player_code', codesArray)
          .order('player_id', { ascending: true })
          .order('match_id', { ascending: true })
          .range(from, to)
          .returns<MatchStatsCodeRow[]>(),
      )
      if (matchStatsError) {
        throw new GenerateRecommendationsError(`player_match_stats lookup failed: ${matchStatsError.message}`, 'player_match_stats')
      }
      const { count: matchStatsExpectedByCount, error: matchStatsCountError } = await supabase
        .from('player_match_stats')
        .select('*', { count: 'exact', head: true })
        .in('player_code', codesArray)
      if (matchStatsCountError) {
        throw new GenerateRecommendationsError(`player_match_stats count check failed: ${matchStatsCountError.message}`, 'player_match_stats')
      }
      assertRowCountMatches('player_match_stats (coverage check)', matchStatsRows.length, matchStatsExpectedByCount ?? 0)
      matchStatsRowsFetched = matchStatsRows.length
      matchStatsPagesFetchedTotal = matchStatsPagesFetched
      for (const row of matchStatsRows) {
        if (row.player_code !== null) codesWithHistory.add(row.player_code)
      }
    }

    // --------------------------------------------------------------------
    // 8. Player names for the reason lines — every player referenced by
    //    any plan (transfer in/out, captain, vice-captain, and every
    //    coverage-checked player, which is the same set).
    // --------------------------------------------------------------------
    const allPlayerIds = new Set<number>()
    for (const plan of distinctPlans) {
      if (plan.transferIn) allPlayerIds.add(plan.transferIn.playerId)
      if (plan.transferOut) allPlayerIds.add(plan.transferOut.playerId)
      allPlayerIds.add(plan.captain.playerId)
      allPlayerIds.add(plan.viceCaptain.playerId)
    }
    const playerIdsArray = [...allPlayerIds]
    const {
      rows: playerRows,
      error: playersError,
      pages: playersPagesFetched,
    } = await fetchAllPages<PlayerRow>((from, to) =>
      supabase.from('players').select('id, web_name').in('id', playerIdsArray).order('id', { ascending: true }).range(from, to).returns<PlayerRow[]>(),
    )
    if (playersError) {
      throw new GenerateRecommendationsError(`players lookup failed: ${playersError.message}`, 'players')
    }
    const { count: playersExpectedByCount, error: playersCountError } = await supabase
      .from('players')
      .select('*', { count: 'exact', head: true })
      .in('id', playerIdsArray)
    if (playersCountError) {
      throw new GenerateRecommendationsError(`players count check failed: ${playersCountError.message}`, 'players')
    }
    assertRowCountMatches('players (name lookup)', playerRows.length, playersExpectedByCount ?? 0)
    const playerNameById = new Map<number, string>(playerRows.map((p) => [p.id, p.web_name]))
    const nameFor = (ref: PlanPlayerRef): string => playerNameById.get(ref.playerId) ?? `Player ${ref.playerId}`

    // --------------------------------------------------------------------
    // 8b. What plan_index values are currently stored for this gameweek —
    //     read BEFORE this run's upsert below, so the ticket #60 staleness
    //     comparison reflects the prior state, not what we are about to
    //     write. Never used to gate the upsert itself.
    // --------------------------------------------------------------------
    const { data: previousPlanRows, error: previousPlansError } = await supabase
      .from('recommendations')
      .select('plan_index')
      .eq('gameweek_id', currentGw)
      .returns<{ plan_index: number }[]>()
    if (previousPlansError) {
      if (isMissingTable(previousPlansError, 'recommendations')) {
        throw new GenerateRecommendationsError(`the "recommendations" table does not exist. Apply ${RECOMMENDATIONS_MIGRATION} first.`, 'recommendations')
      }
      throw new GenerateRecommendationsError(`recommendations previous plan_index lookup failed: ${previousPlansError.message}`, 'recommendations')
    }
    const previousPlanIndices = (previousPlanRows ?? []).map((r) => r.plan_index)

    // --------------------------------------------------------------------
    // 9. Assemble and upsert. Each plan's own confidence band is the
    //    shared base band, floored (never raised) by ITS OWN coverage gap
    //    — product-brief.md §8: "a recommendation whose transfer-in has no
    //    history drops one confidence band," which is a per-recommendation
    //    fact, not a whole-gameweek one.
    // --------------------------------------------------------------------
    const recommendationRows: JsonRecord[] = []
    const reasonRows: JsonRecord[] = []
    let plansWithCoverageGap = 0
    const isOnlyDistinctPlan = distinctPlans.length === 1

    for (const plan of distinctPlans) {
      const coverageRefs = coverageRefsByPlan.get(plan.planIndex) ?? []
      const coverageResults = checkCoverage(coverageRefs, codesWithHistory)
      const coverageGap = hasAnyCoverageGap(coverageResults)
      if (coverageGap) plansWithCoverageGap++
      const confidenceBand = applyCoverageFloor(baseBand, coverageGap)

      const grossPointsRounded = Math.round(plan.grossPoints)
      const netPointsRounded = Math.round(plan.netPoints)

      recommendationRows.push({
        gameweek_id: currentGw,
        plan_index: plan.planIndex,
        solution_index: plan.solutionIndex,
        solver_run_id: latestRunId,
        is_roll: plan.isRoll,
        transfer_in_player_id: plan.transferIn?.playerId ?? null,
        transfer_in_player_code: plan.transferIn?.playerCode ?? null,
        transfer_out_player_id: plan.transferOut?.playerId ?? null,
        transfer_out_player_code: plan.transferOut?.playerCode ?? null,
        captain_player_id: plan.captain.playerId,
        captain_player_code: plan.captain.playerCode,
        vice_captain_player_id: plan.viceCaptain.playerId,
        vice_captain_player_code: plan.viceCaptain.playerCode,
        starting_xi: plan.startingXI,
        bench_order: plan.bench,
        free_transfers_available: freeTransfersAvailable,
        transfers_made: plan.transfersMade,
        hit_cost: plan.hitCost,
        gross_points: plan.grossPoints,
        gross_points_rounded: grossPointsRounded,
        net_points: plan.netPoints,
        net_points_rounded: netPointsRounded,
        confidence_band: confidenceBand,
        coverage: coverageResults,
        updated_at: new Date().toISOString(),
      })

      const coverageGapNames = coverageResults
        .filter((r) => !r.hasHistory)
        .map((r) => ({ role: r.role, name: playerNameById.get(r.playerId) ?? `Player ${r.playerId}` }))

      const lines = buildReasonLines({
        isRoll: plan.isRoll,
        transferInName: plan.transferIn ? nameFor(plan.transferIn) : null,
        transferOutName: plan.transferOut ? nameFor(plan.transferOut) : null,
        captainName: nameFor(plan.captain),
        viceCaptainName: nameFor(plan.viceCaptain),
        hitCost: plan.hitCost,
        transfersMade: plan.transfersMade,
        freeTransfersAvailable,
        grossPointsRounded,
        netPointsRounded,
        confidenceBand,
        isOnlyDistinctPlan,
        coverageGaps: coverageGapNames,
      })

      lines.forEach((reason, orderIndex) => {
        reasonRows.push({ gameweek_id: currentGw, plan_index: plan.planIndex, order_index: orderIndex, reason, updated_at: new Date().toISOString() })
      })
    }

    // Ticket #60: the new plans are upserted FIRST; only once that has
    // succeeded is anything stale (a previous run's plan_index this run's
    // collapse no longer produces) deleted — see writeRecommendationsWithStaleCleanup's
    // own header for why the order matters and decisions/ticket-60.md for the "because".
    const { stalePlanIndices } = await writeRecommendationsWithStaleCleanup({
      gameweekId: currentGw,
      previousPlanIndices,
      newPlanIndices: distinctPlans.map((p) => p.planIndex),
      upsertNewPlans: async () => {
        const { error: recUpsertError } = await supabase.from('recommendations').upsert(recommendationRows, { onConflict: 'gameweek_id,plan_index' })
        if (recUpsertError) {
          if (isMissingTable(recUpsertError, 'recommendations')) {
            throw new GenerateRecommendationsError(`the "recommendations" table does not exist. Apply ${RECOMMENDATIONS_MIGRATION} first.`, 'recommendations')
          }
          throw new GenerateRecommendationsError(`recommendations upsert failed: ${recUpsertError.message}`, 'recommendations')
        }

        const { error: reasonsUpsertError } = await supabase
          .from('recommendation_reasons')
          .upsert(reasonRows, { onConflict: 'gameweek_id,plan_index,order_index' })
        if (reasonsUpsertError) {
          if (isMissingTable(reasonsUpsertError, 'recommendation_reasons')) {
            throw new GenerateRecommendationsError(
              `the "recommendation_reasons" table does not exist. Apply ${RECOMMENDATIONS_MIGRATION} first.`,
              'recommendation_reasons',
            )
          }
          throw new GenerateRecommendationsError(`recommendation_reasons upsert failed: ${reasonsUpsertError.message}`, 'recommendation_reasons')
        }
      },
      deleteStalePlans: async (spec) => {
        // Scoped to exactly this gameweek, at plan_index values at or above this run's new plan
        // count — never a bare delete, never cross-gameweek (ticket #60 condition B). The
        // `.gte(...)` filter is redundant with `.in('plan_index', spec.stalePlanIndices)` given
        // plan_index is always stored contiguously from 0 (assignContiguousPlanIndices) — kept
        // anyway so the query itself states the literal condition, not just the array that
        // happens to satisfy it today.
        const { error: staleDeleteError } = await supabase
          .from('recommendations')
          .delete()
          .eq('gameweek_id', spec.gameweekId)
          .in('plan_index', spec.stalePlanIndices)
          .gte('plan_index', distinctPlans.length)
        if (staleDeleteError) {
          throw new GenerateRecommendationsError(
            `deleting stale recommendations rows for gameweek ${spec.gameweekId} (plan_index ${spec.stalePlanIndices.join(', ')}) failed: ` +
              `${staleDeleteError.message}. If this is "permission denied for table recommendations", apply ` +
              `${RECOMMENDATIONS_DELETE_GRANT_MIGRATION} first.`,
            'recommendations',
          )
        }
      },
    })

    const details: JsonRecord = {
      gameweekId: currentGw,
      solverRunId: latestRunId,
      solverStatus: solverRunRow?.solver_status ?? null,
      iterationsRequested: shortfall.requested,
      iterationShortfall: shortfall.isShortfall,
      // Ticket #60's three named counts: how many raw solutions the solver
      // returned, how many of those turned out to be distinct decisions
      // (same incoming player + captain + score-within-tolerance collapsed
      // together), and how many were collapsed away.
      rawSolutionsReturned: rawPlans.length,
      distinctPlansStored: distinctPlans.length,
      plansCollapsed: collapsedCount,
      baseConfidenceBand: baseBand,
      scoreGapPlanAToB: Number.isFinite(scoreGap) ? scoreGap : null,
      plansWithCoverageGap,
      freeTransfersAvailable,
      // Ticket #60: previously/now-stored plan_index rows for this gameweek, and which of the
      // previous ones were removed as stale — see writeRecommendationsWithStaleCleanup above.
      previousPlanIndices,
      stalePlanIndicesRemoved: stalePlanIndices,
      picksRowsFetched: runPicks.length,
      picksRowsExpectedByCount: picksExpectedByCount ?? 0,
      picksPagesFetched,
      runIdRowsScanned: runIdRows.length,
      runIdPagesFetched,
      playersRowsFetched: playerRows.length,
      playersPagesFetched,
      matchStatsRowsFetched,
      matchStatsPagesFetched: matchStatsPagesFetchedTotal,
      coverageCodesChecked: allCoverageCodes.size,
      // Ticket #296: the crowd-captain tie-break's inputs and every swap it made.
      crowdCaptain: {
        sourceGameweekId: crowd.sourceGameweekId,
        crowdCaptainId: crowd.crowdCaptainId,
        projectedMinutes: crowd.projectedMinutes,
        minutesModelVersion: crowd.minutesModelVersion,
        swaps: crowdCaptainResult.swaps.map((swap) => ({
          ...swap,
          planIndex: ranked.find((r) => r.solutionIndex === swap.solutionIndex)?.planIndex ?? null,
        })),
        skipReasons: crowdCaptainResult.skipReasons,
        warning: crowd.warning,
      },
    }
    const message =
      `${JOB_NAME}/generate-recommendations: stored ${distinctPlans.length} distinct plan(s) for gameweek ${currentGw} ` +
      `(solver returned ${rawPlans.length} raw solution(s) against ${shortfall.requested} requested, ${collapsedCount} collapsed ` +
      `as the same decision). Base confidence band: ${baseBand}.`
    console.log(message)
    await recordJobRun(supabase, { status: 'success', message, details, startedAt })
  } catch (err) {
    const message =
      err instanceof GenerateRecommendationsError
        ? err.message
        : err instanceof Error
          ? `unexpected failure: ${err.message}`
          : `unexpected failure: ${String(err)}`

    console.error(`${JOB_NAME}/generate-recommendations: failed: ${message}`)

    try {
      await recordJobRun(supabase, { status: 'failure', message, details: null, startedAt })
    } catch (recordErr) {
      const recordMessage = recordErr instanceof Error ? recordErr.message : String(recordErr)
      console.error(`${JOB_NAME}/generate-recommendations: additionally failed to record the failed job_runs row: ${recordMessage}`)
    }

    process.exit(1)
  }
}

// Guarded, matching every other scripts/*.ts job: importing this module
// (e.g. from a test file) must not trigger a real run.
const isMainModule = process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`
if (isMainModule) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`${JOB_NAME}/generate-recommendations: unexpected top-level failure: ${message}`)
    process.exit(1)
  })
}
