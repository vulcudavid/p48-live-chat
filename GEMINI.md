@AGENTS.md

## Mandatory Boot & Visibility Protocol
At the start of EVERY task (before editing any file or running code):
1. Silently read `AGENTS.md`, `CONTEXT.md`, `docs/REQUIREMENTS.md` (if present), and the headers/statuses of `docs/agents/DECISIONS.md` and `docs/agents/CONTRACTS.md`.
2. Activate the appropriate workflow mode:
   - **PLANNING MODE** (new feature, architecture, or changes): invoke `brainstorming` + `writing-plans` + `.agents/skills/plan`. Update `DECISIONS.md` (`PROPOSAL`) and `CONTRACTS.md`, then STOP and ask for human approval.
   - **EXECUTION MODE** (after user approves a plan): invoke `executing-plans` + `test-driven-development` + `.agents/skills/build`. Update `docs/REQUIREMENTS.md`, run tests and `python3 docs/agents/tools/ledger-lint.py`, and show command outputs as proof.
3. Begin every response with a 3-line status block:
   - `Mode:` [PLANNING | EXECUTION | DIAGNOSTIC]
   - `Active Skills:` [exact skill names loaded]
   - `Ledger Sync:` [DECISIONS count, CONTRACTS status, ledger-lint status]
