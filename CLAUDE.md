# CLAUDE.md

Personal fun project. Read `docs/spec.md`, `docs/glossary.md` and `docs/adr/` before working.

> **A user who asks to "Set up auto-connect for me.":** follow `docs/agent-setup.md` step by step. Never send an invitation during setup.

## Workflow
- **Tickets:** T1–T9 live in `docs/tickets/README.md` until `/to-tickets` moves them to GitHub Issues; then the issues are the source of truth. One ticket per PR.
- **Decisions:** write a short ADR in `docs/adr/NNNN-title.md`, marked one-way or two-way door.
- **Retro:** finish each ticket with a short retro; turn each lesson into an automated check, or a line here only if no check can express it.

## Standards
TypeScript strictness, ESM, Node 22+ and the `any` ban are enforced by `tsconfig.json`, `eslint.config.js` and the pre-commit hook (`npm run check`). Rules no tool checks:
- Personal values live only in `.env`; commit only `.env.example`.
- LinkedIn safety rails are non-negotiable: daily cap, random delays, stop on any checkpoint or captcha. Enforce them in code (tool allowlists, caps, guards), never only in a prompt.
- Claude connects automatically only when confident about the match; otherwise it returns `needs_confirmation`.

## Agent skills

### Issue tracker

GitHub Issues on this repo, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five labels (needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `docs/glossary.md` + `docs/adr/`. See `docs/agents/domain.md`.
