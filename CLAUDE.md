# CLAUDE.md

Personal fun project. Read `docs/spec.md`, `docs/glossary.md` and `docs/adr/` before working.

## Workflow (always)
- **Grill first:** before building anything non-trivial, ask clarifying questions and wait for answers.
- **Spec → tickets:** work one ticket from `docs/tickets/` at a time. Keep each task small (about 150k tokens of context max).
- **Glossary + ADRs:** use the terms in `docs/glossary.md`. When a decision is made, write a short ADR in `docs/adr/NNNN-title.md`.
- **Prefer automated checks over judgment:** strict TypeScript, tests (vitest), lint (eslint), and CI on every push.
- **Review:** check the work against the spec and these standards. Call out **one-way doors** (hard to reverse) separately from two-way doors.
- **Retro:** finish each ticket with a short retro. Turn any lesson into a standard in this file or an automated check.
- **Effort:** default to medium.

## Standards
- TypeScript strict, Node 22+, ESM. No `any`.
- Keep anything specific to one person in `.env`; nothing personal goes in code. Never commit `.env`, browser profiles or logs.
- LinkedIn safety rails are non-negotiable: daily cap, random delays, stop on any checkpoint or captcha.
- Claude only connects automatically when it's confident about the match. Otherwise it returns `needs_confirmation`.

## Commands
- `npm run check`: typecheck, lint and test (must pass before every commit)

## Agent skills

### Issue tracker

GitHub Issues on this repo, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five labels (needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `docs/glossary.md` + `docs/adr/`. See `docs/agents/domain.md`.
