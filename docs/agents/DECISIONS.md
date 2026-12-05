# Registrul de Decizii de Arhitectură (ADR)

Registrul deciziilor de arhitectură pentru proiectul **P48 · Live chat de suport cu consolă de agenți**.

> **Format obligatoriu** (validat de `docs/agents/tools/ledger-lint.py`):
> - Titlu: `## ADR-NNN: Titlu scurt` (sau `## D-NNN: Titlu scurt`)
> - Câmpuri: `Data`, `Status` (`PROPOSAL` -> `approved` | `superseded`), `Autor`

---

## ADR-000: Inițializare registru de decizii (P48)

- **Data**: 2026-12-05
- **Status**: approved
- **Autor**: Echipa P48

### 1. Context
Repository-ul a fost inițializat din scheletul de documentație pentru proiectul **P48 · Live chat de suport cu consolă de agenți**, cu registrul curățat de deciziile proiectului anterior.

### 2. Decizia Adoptată
Toate deciziile de arhitectură și tehnice pentru modulele P48 vor fi înregistrate cronologic în acest fișier începând cu `ADR-001`, urmând ciclul `PROPOSAL` -> `approved` după fazele de `brainstorming` și `writing-plans`.

---

## D-001: Stack tehnic, schelet de producție Railway (web + worker) și CI inițial (Pasul A & B)

- **Data**: 2026-12-06
- **Status**: approved
- **Autor**: Agent AI / Echipa P48

### 1. Context
Proiectul **P48 · Live chat de suport cu consolă de agenți** necesită comunicare bidirecțională WebSocket stateful, prezență consistentă a agenților cu timeout și redistribuire, cozi prioritare, SLA/alerte periodice, widget izolat `<50 KB`, și livrare continuă live pe Railway + CI cu PostgreSQL real din ziua 1.

### 2. Alternative Analizate
- **Opțiunea A (Aleasă)**: **Node.js 22 LTS + TypeScript (ESM strict) + Fastify v5 + PostgreSQL 16 (`pg` + migrări SQL brute versionate) + `ws` + hosting Railway cu serviciu `web` și serviciu `worker` din același Dockerfile multi-stage**. Oferă control direct asupra serverului HTTP/WS, imagini Docker mici fără binare native grele (`crypto.scrypt` nativ pentru parole), pornire rapidă, zero overhead ORM și separare curată a job-urilor de fundal (timeout prezență, SLA, curățare sesiuni, email tichete offline).
- **Opțiunea B (Respinsă)**: Next.js full-stack + Prisma. Next.js nu este optim pentru servere WebSocket long-lived stateful cu reconectare/resincronizare și adaugă binare native Prisma + dimensiune mare de bundle și dependențe suplimentare nenecesare pentru widget `<50 KB`.
- **Opțiunea C (Respinsă)**: Express + Drizzle/Sequelize + un singur proces fără worker. Express are suport TypeScript/schema/performanță mai slab decât Fastify; rularea job-urilor de fundal în același proces cu HTTP/WS complică scalarea și izolarea erorilor.

### 3. Decizia Propusă
- **Runtime & Limbaj**: Node.js 22 LTS (`node:22-alpine` în Docker, `node-version: 22` în CI), TypeScript 5 (`strict: true`, `module: NodeNext`, ESM).
- **Server HTTP & WS**: Fastify v5 (`trustProxy: true`, listen pe `0.0.0.0` și `process.env.PORT || 3000`), `@fastify/cookie`, `@fastify/formbody`, `@fastify/rate-limit`, `ws` (pentru transportul real-time din modulele următoare).
- **Bază de date & Migrări**: PostgreSQL 16 accesat prin `pg` (`Pool`), migrări SQL versionate în `migrations/*.sql` aplicate tranzacțional cu advisory lock (`pg_advisory_lock`) și urmărite în tabela `schema_migrations`; script de seed idempotent pentru cele 4 roluri (`admin`, `supervizor`, `agent`, `vizitator`) cu parole citite exclusiv din variabile de mediu (`SEED_*_PASSWORD`).
- **Autentificare & Securitate**: Parole hash-uite cu `node:crypto` `scrypt` + salt aleatoriu + `timingSafeEqual` (zero dependențe native); sesiuni server-side în PostgreSQL cu token opac aleatoriu hash-uit cu `HMAC-SHA256(SESSION_SECRET, rawToken)`; cookie `p48_session` (`HttpOnly`, `SameSite=Lax`, `Secure` în `NODE_ENV=production`); refuz strict de pornire fără `SESSION_SECRET` (minim 32 caractere în producție), fără fallback hardcodat.
- **Deploy & Procese (Railway)**: Dockerfile multi-stage (`builder` -> `runner` non-root `USER node`). Serviciul `web` rulează prin `CMD` secvența `migrate -> seed -> exec node dist/server.js`; serviciul `worker` folosește aceeași imagine cu comanda `npm run worker` (heartbeat + curățare sesiuni expirate, extensibil pentru timeout prezență/SLA/email).
- **CI (GitHub Actions)**: `.github/workflows/ci.yml` cu container real `postgres:16`, rulează lint (`eslint` + `tsc --noEmit`), teste (`vitest`), build (`npm run build`), `npm audit --omit=dev` și `python3 docs/agents/tools/ledger-lint.py`.

### 4. Consecințe
- Necesită configurarea variabilelor de mediu în Railway (`DATABASE_URL`, `SESSION_SECRET`, `SEED_*_PASSWORD`) înainte de primul deploy.
- Testele de integrare au nevoie de o instanță PostgreSQL 16 (furnizată de `docker-compose.yml` local și `services.postgres` în GitHub Actions).
- Fiecare modul viitor își va adăuga propria migrare SQL incrementală (`002_*.sql`, etc.) și contractele în `docs/agents/CONTRACTS.md`.
