# Ticket #291 — Squad rebuild fails every night (31 rows, not 15)

## HIGH-IMPACT

None.

## ROUTINE

- Filter on the solver's own `squad` column rather than excluding `transfer_out` rows, because
  `squad = 1` is exactly "in the squad that week" in `dev/solver.py` at the pinned commit, which
  also covers any Free Hit row shapes.
