# Ticket #296 — Captain pick: prefer the crowd's captain when the projections are close

## HIGH-IMPACT

- This changes advice: in a close call the recommended captain is now the player most FPL
  managers captained in the last finished gameweek, not the solver's top projection. Chose this
  because a backtest on the app's own recommended XI over GW1–12 (crowd captain taken from the
  previous finished gameweek's `gameweeks.most_captained`) gained points at every margin tried:
  margin 1.0 → +21 (swaps in GW3 and GW4; 14 of the 21 came from the GW3 Triple Captain week),
  1.5 → +11, 2.0 → +27, always following the crowd → +27. Margin 1.0 was chosen as the most
  conservative setting that still helped, so the solver keeps the armband whenever it has a
  clear lead. The same rule applied to the owner's own XI would have scored −3, so this is a fix
  for the app's captaincy, not a universal rule. 12 gameweeks is a small sample: revisit around
  GW19 with the points-model review.
- The swap happens before plans are scored and ranked, so the plan score, Plan A/B/C order,
  stored captain/vice and the Telegram message all agree. A swap can lower a plan's score by up
  to 1.0 × the captain multiplier, which can in principle reorder close plans. Accepted, because
  showing a score that doesn't match the advised captain would be worse.
- A failed read of `gameweeks` or `player_projections`, or an unreadable model config, skips the
  tie-break with a warning in `job_runs.details.crowdCaptain.warning` instead of failing the job.
  Chose this because the tie-break is an adjustment; losing it is better than losing the night's
  recommendations.

## ROUTINE

- Only the current gameweek's captain is changed; later gameweeks in the solve horizon keep the
  solver's flags.
- Projected minutes come from `player_projections.expected_minutes` for the active model, then
  the fallback model (config/projection-model.json). Unknown minutes means no swap.
- A gap of exactly 1.0 counts as close (small float tolerance).
- When the crowd captain is vice, the two trade places; otherwise the old captain becomes vice
  and the previous vice loses the vice flag.
- Swaps are logged and recorded in `job_runs.details.crowdCaptain.swaps` with solution index,
  raw plan index, both player ids and both projections; per-solution skip reasons are recorded
  too.
