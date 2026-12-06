# agentyear

Local-first year-in-review and retention ledger for AI coding agents. Zero accounts, zero cloud uploads, and honest coverage per provider.

> Status: architecture and v0.1 spec locked. Implementation targeting December 2026.

## What it does

- **`npx agentyear`** scans local coding agent history on your machine, prints a compact terminal summary, and opens an ephemeral local browser studio to customize and export a 1200x675 PNG recap card.
- **`npx agentyear keep`** protects next year's history without a background daemon. It shows an explicit diff before raising native retention settings (`cleanupPeriodDays` in Claude Code, `usageHistoryRetentionDays` in T3 Code when installed) and optionally installs a reversible session-end hook (`--uninstall`) that updates an idempotent local per-session ledger.

## Why another usage tool

Existing CLIs such as `tokscale` and `ccusage` already cover broad multi-agent token tables and leaderboards. `agentyear` focuses on three gaps:

1. **Honest coverage and metrics.** Total tokens inflated by 85%+ cache reads mislead across providers. `agentyear` leads with clean metrics (output tokens, sessions, active days, streaks, top models, and API-equivalent cost with a one-click **Hide USD** privacy toggle) and prints the real covered date span per provider on the card.
2. **Behavioral stats from transcripts.** Raw session transcripts contain the details that make a recap memorable: peak coding hour, longest session, and top tool calls.
3. **Retention for next year.** Claude Code deletes transcripts after 30 days by default. `agentyear keep` prevents silent history loss so next December reflects all 12 months.

## Planned v0.1 providers

Built on an extensible `ProviderAdapter` contract with fixed source precedence per provider to prevent double counting:

- Claude Code (`~/.claude/projects`)
- Codex (`~/.codex/sessions`)
- OpenCode (local SQLite and JSON history)
- Antigravity (local conversation databases)
- T3 Code scan cache (`~/.t3/userdata/usage-scan-cache-v*.json`, optional fallback to recover pruned Claude sessions)

## Documentation

- [ARCHITECTURE.md](./ARCHITECTURE.md) defines the domain model, `ProviderAdapter` contract, token normalization rules, idempotent session ledger, pricing versioning, and v0.1 build milestones.
- [docs/prototype/card-reference.html](./docs/prototype/card-reference.html) is a throwaway visual reference for the 1200x675 export card.

## License

[MIT](./LICENSE)
