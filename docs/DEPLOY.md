# Ghid de Deploy pe Railway (P48 · Live chat de suport)

Acest document descrie pașii exacți pentru publicarea aplicației **P48** pe Railway cu serviciu web, worker de fundal și bază de date PostgreSQL 16.

- **URL live de producție**: `https://p48-live-chat-production.up.railway.app`

---

## 1. Crearea proiectului și a bazei de date

1. Creează un proiect nou în Railway și conectează repository-ul GitHub `p48-live-chat`.
2. Adaugă un serviciu **PostgreSQL** (versiunea 16) în același proiect Railway.

---

## 2. Configurarea serviciului `web`

1. Selectează serviciul creat din repository-ul GitHub (Railway va detecta automat `Dockerfile`).
2. În **Settings -> Deploy**:
   - **Healthcheck Path**: `/health`
   - **Healthcheck Timeout**: `100` secunde (permite rularea migrărilor și a seed-ului la pornire)
   - **Start Command**: lasă implicit (folosește `CMD` din `Dockerfile`: `node dist/db/migrate.js && node dist/db/seed.js && exec node dist/server.js`).
3. În **Variables**, adaugă:
   - `NODE_ENV=production`
   - `DATABASE_URL=${{Postgres.DATABASE_URL}}`
   - `SESSION_SECRET=<valoare generată cu: openssl rand -hex 32>`
   - `SEED_ADMIN_PASSWORD=<parolă puternică>`
   - `SEED_SUPERVISOR_PASSWORD=<parolă puternică>`
   - `SEED_AGENT_PASSWORD=<parolă puternică>`
   - `SEED_VISITOR_PASSWORD=<parolă puternică>`
   - `LOGIN_RATE_LIMIT_MAX=10` (opțional)
4. Activează **Public Networking -> Generate Domain** pentru a obține URL-ul public `https://p48-live-chat-production.up.railway.app`.
   > **Important (evitare `HTTP 502`):** În **Settings -> Public Networking**, mapează portul public pe **`8080`** (portul pe care ascultă Fastify via `PORT` injectat de Railway), nu pe `3000`. O neconcordanță între portul din Public Networking (`3000`) și portul procesului (`8080`) produce `HTTP 502`.

---

## 3. Configurarea serviciului `worker`

1. În același proiect Railway, adaugă un al doilea serviciu (**+ New -> GitHub Repo -> p48-live-chat**).
2. În **Settings -> Deploy**:
   - **Custom Start Command**: `npm run worker`
   - Nu activa domeniu public (**Public Networking** rămâne dezactivat — `worker` nu expune port HTTP).
3. În **Variables**, adaugă:
   - `NODE_ENV=production`
   - `DATABASE_URL=${{Postgres.DATABASE_URL}}`
   - `SESSION_SECRET=${{web.SESSION_SECRET}}`
   - `WORKER_INTERVAL_MS=60000` (opțional)

---

## 4. Verificare Live (Smoke Test)

După ce serviciul `web` este `Active` și `/health` returnează `200`, rulează local:

```bash
export SEED_ADMIN_PASSWORD="<parola>"
export SEED_SUPERVISOR_PASSWORD="<parola>"
export SEED_AGENT_PASSWORD="<parola>"
export SEED_VISITOR_PASSWORD="<parola>"

./scripts/smoke.sh "https://<domeniu>.up.railway.app"
```

Toate liniile trebuie să afișeze `PASS`.

---

## 5. Depanare rapidă

- **Crash la pornire cu `SESSION_SECRET is required` / `at least 32 characters`**: verifică variabila `SESSION_SECRET` în serviciul `web` și `worker` (nu există fallback hardcodat în producție).
- **`/health` returnează `503`**: verifică `DATABASE_URL` și dacă baza PostgreSQL este pornită. Dacă Railway impune SSL pe conexiunea internă/externă, setează `DATABASE_SSL=true`.
- **Cookie-ul nu se păstrează în browser**: în producție (`NODE_ENV=production`), cookie-ul `p48_session` are `Secure=true` și funcționează exclusiv peste HTTPS (domeniul Railway oferă HTTPS automat).
