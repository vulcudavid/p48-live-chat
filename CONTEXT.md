# CONTEXT.md — Context Rapid al Proiectului P48

Acest fișier oferă o hartă rapidă a proiectului **P48 · Live chat de suport cu consolă de agenți** pentru dezvoltatori și agenți AI.

---

## 1. Obiectiv, Domeniu & Reguli Pilot (Cămin)
- **Proiect**: P48 · Live chat de suport cu consolă de agenți.
- **Partener pilot**: Aplicație web de management resurse cămin studențesc (`https://app-camin-rehearsal.vercel.app`), pilot minim 10 zile pornit pe `2026-12-09` cu 2 agenți reali (`agent@p48.local`, `agent2@camin.local`).
- **Vocabular & Categorii**:
  - **Categorii sesizări**: `Echipamente de rezervat` (mașini de spălat/uscat), `Consumabile` (becuri arse, detergent), `Obiecte generale` (uși, geamuri, toalete).
  - **Priorități**: `urgentă`, `normală`, `scăzută`.
  - **Prezență agenți**: `online`, `ocupat`, `pauză` (cu limită configurabilă `max_concurrent_chats`, implicit `3`).
- **Reguli de coordonare și confidențialitate**:
  - Preluare exclusivă (`claim`): un al doilea agent nu poate trimite răspuns public peste o conversație preluată fără transfer explicit.
  - Note interne (`internal_note`): vizibile exclusiv în consola agenților, niciodată expuse pe `/api/widget/*` sau prin `/ws` către vizitatori.
  - Anonimizare pilot (`PILOT.md`): fără nume reale, camere exacte, email-uri, telefoane sau date personale.

---

## 2. Structura Curentă a Repository-ului
- **`AGENTS.md`**: Regulile obligatorii ale agentului AI și fluxul de lucru per modul.
- **`CLAUDE.md`**: Referință rapidă pentru agenți AI.
- **`docs/agents/`**: Registrul de arhitectură, decizii, contracte, pattern-uri și întrebări deschise.
- **`docs/agents/tools/ledger-lint.py`**: Script de validare a registrului de decizii.

---

## 3. Documente de Referință
- [`docs/agents/DECISIONS.md`](docs/agents/DECISIONS.md) — Registru ADR (`PROPOSAL` -> `approved`)
- [`docs/agents/CONTRACTS.md`](docs/agents/CONTRACTS.md) — Contracte de date, rute API și evenimente WebSocket (WS)
- [`docs/agents/ARCHITECTURE.md`](docs/agents/ARCHITECTURE.md) — Arhitectură tehnică și suite de teste
- [`docs/agents/PATTERNS.md`](docs/agents/PATTERNS.md) — Șabloane de cod și bune practici
- [`docs/agents/OPEN-QUESTIONS.md`](docs/agents/OPEN-QUESTIONS.md) — Întrebări deschise (`Q-NNN`)
