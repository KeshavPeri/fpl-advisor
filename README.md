# FPL Advisor

A personal Fantasy Premier League advisor that arrives with the decision already made. Before every deadline it tells me which transfer to make, who to captain and when to play a chip, and sends the answer to my phone, so acting on it takes one tap.

[![FPL Advisor demo](docs/media/fpl-advisor-demo.gif)](docs/media/fpl-advisor-demo.mp4)

[Watch the demo](docs/media/fpl-advisor-demo.mp4) · The video uses sample data; the live app reads my own squad and mini-league.

I use it every day. It was built almost entirely by AI agents working overnight, with me as product owner and reviewer.

## Why I built it

My problem was never a lack of information. I already got FPL's deadline reminders and still missed deadlines, and when I did act I made Arsenal-biased picks and mistimed chips. So the product's job is to remove the decision, not to remind me of it: the notification carries the recommendation itself.

## What it does

- **Home:** a deadline countdown, this week's recommended transfer and captain with expected points and a confidence label, and my squad on a pitch with fitness flags.
- **Why:** every recommendation explains itself, with stored reasons, each player's projected points broken down, and the alternatives it turned down (Plan B and Plan C).
- **Chips:** which chips are left and when the model thinks Bench Boost or Triple Captain is worth playing.
- **Record:** a ledger of what was recommended, what I committed and every time I overrode it.
- **Self-measurement:** prediction error tracked every gameweek, plus my mini-league race.
- **Telegram alerts:** 24 hours and 10 hours before each deadline, headline first.

## How it works

Every night, scheduled GitHub Actions pull data from the FPL website's public API and FPL-Core-Insights match data into Supabase. A projection model (a baseline model plus a gradient-boosted model) estimates every player's points for the next five gameweeks, an open-source optimiser ([FPL-Optimization-Tools](https://github.com/sertalpbilal/FPL-Optimization-Tools)) picks the best transfers and captain, and the result is stored with its reasons. The app is a React PWA on Vercel that installs on the iPhone home screen.

## How I built it

FPL Advisor was the first app built by my [App Factory](https://github.com/KeshavPeri/app-factory), a semi-autonomous pipeline I designed on top of Claude Code. I write the product brief and the tickets; each night a scheduled routine runs three agents (an analyst, a builder and a QA agent) that pick up ready tickets, build them on a branch and open draft pull requests with a review packet. I review on my phone in the morning and merge by hand. No agent can merge, touch live data or create accounts.

In numbers: 134 tickets with their own decision logs, 31 database migrations applied by hand, and 10 scheduled workflows.

## Tech

React 19, TypeScript, Vite, PWA · Supabase (Postgres) · GitHub Actions · Python optimiser · Telegram Bot API · Vercel · Claude Code agents.

---

## For developers

- Stack: Vite + React 19 + TypeScript + `vite-plugin-pwa`. Tests: `npm run test` (Vitest). Build: `npm run build`. Lint: `npm run lint` (oxlint).
- Supabase env vars `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are set in Vercel and never committed.
- Branch convention: `claude/ticket-<number>-<slug>`, see `CLAUDE.md`.
- Decisions log: one file per ticket in `decisions/`. Root `decisions.md` is a read-only archive of everything logged before 11 Aug 2026; see `decisions/README.md` for why it split.
- There is no project board. State lives on issue labels: `status:ready`, `status:in-progress`, `status:for-review`, `status:blocked`, and Done means the issue is closed. A cloud run cannot reach GitHub Projects v2 (`deltas.md` D1 in the app-factory repo). Build order is ascending issue number.
- Database migrations live in `supabase/migrations/` and are applied by hand. `supabase/README.md` tracks which have been applied.

### Where the thinking lives

- `product-brief.md`: scope, data sources, escalation pre-answers. The analyst checks this before reasoning about anything.
- `design-reference.md`: visual direction. Read on every ticket.
- `feature-list.md`: the features in build order with status.
- `escalation.md`: the three escalation tiers, the single canonical copy.
- `CLAUDE.md`: how work flows, and the rules a fresh session needs before acting.

`PRODUCT.md` and `DESIGN.md` are Impeccable-generated seeds that predate any built feature; `product-brief.md` and `design-reference.md` supersede them on any question of mechanism, scope or visual direction.
