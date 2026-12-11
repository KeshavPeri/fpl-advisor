# Ticket #292 — Chips: stop advising chips already used this set

## HIGH-IMPACT

- Skip the solve rather than run it with no chips. Chose this because a chip-free chip solve just
  repeats the normal solve and writes no rows, so skipping saves Actions minutes and leaves a
  clear `skipped` job_runs row explaining why.
- Drop a whole chip-advisory solution if any chip in it is unavailable. Chose this because the
  stored delta is one figure for the pair (#141) and can't be split between chips.

## ROUTINE

- `FIRST_CHIP_SET_LAST_GAMEWEEK = 19` is duplicated in `scripts/build-solver-input.ts` rather
  than imported from `src/lib/chips/derive.ts`, which imports browser-side helpers.
- A used chip with no gameweek recorded blocks nothing, matching derive.ts's 'unknown' set.
