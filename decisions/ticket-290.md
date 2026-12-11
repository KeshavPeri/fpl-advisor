# Ticket #290 — Work out free transfers from FPL history

## HIGH-IMPACT

- A Wildcard or Free Hit week keeps the free-transfer count unchanged and adds none. Chose this
  because FPL's rule says saved transfers are "retained", and under-counting is the safer error:
  an over-count would let the solver plan a move that actually costs a 4-point hit. The real
  season's no-hit weeks (GW3 2 moves, GW10 3, GW14 2) fit this rule.
- The computed value replaces whatever the existing `squads` row held. Chose this because the
  history is the source of truth and the stored value was never more than a default; the old
  value is kept in `job_runs.details.freeTransfersPrevious` when it differs.

## ROUTINE

- Returns null, and the job keeps the old behaviour, when the history has a gap or doesn't reach
  the gameweek before the target, so missing data can't produce a confident wrong number.
- Capped at 5, the current FPL maximum. Any one-off season top-up would need adding by hand.
- The "picks differ" reconcile path still leaves `squads` untouched, unchanged from before.
