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

## Regula de Jurnal Local (`.ai-log-draft.md`)
- La finalul fiecărui task sau modul finalizat, adaugă automat **4–6 bullet-uri pur factuale** în `.ai-log-draft.md` (fișier strict local, ignorat de git), incluzând: data, obiectivul, deciziile aprobate/respinse, bug-urile reale întâlnite + soluția și rezultatele verificărilor.
- Agentul **NU** are voie să creeze sau să modifice direct `AI_LOG.md` — acela este scris exclusiv de utilizator.
