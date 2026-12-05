# Contracte de Date, API și WebSocket

Acest document descrie modelele de date, rutele HTTP/REST, evenimentele WebSocket (WS) și contractele de securitate pentru **P48 · Live chat de suport cu consolă de agenți**.

---

## 1. Modele de Date

### PostgreSQL 16 (`migrations/001_init.sql`)

#### `schema_migrations`
| Coloană | Tip | Constrângeri |
|---|---|---|
| `filename` | `TEXT` | `PRIMARY KEY` |
| `applied_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

#### `users`
| Coloană | Tip | Constrângeri |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `email` | `TEXT` | `NOT NULL UNIQUE` (normalizat lowercase + trim) |
| `name` | `TEXT` | `NOT NULL` |
| `role` | `TEXT` | `NOT NULL CHECK (role IN ('admin', 'supervizor', 'agent', 'vizitator'))` |
| `password_hash` | `TEXT` | `NOT NULL` (format `scrypt$<salt_hex>$<hash_hex>`) |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

#### `sessions`
| Coloană | Tip | Constrângeri |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `user_id` | `UUID` | `NOT NULL REFERENCES users(id) ON DELETE CASCADE` |
| `token_hash` | `TEXT` | `NOT NULL UNIQUE` (`HMAC-SHA256(SESSION_SECRET, rawToken)` hex) |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

Indecși:
- `idx_sessions_user_id` pe `sessions(user_id)`
- `idx_sessions_expires_at` pe `sessions(expires_at)`

#### Conturi de seed idempotente (fără date personale reale)
- `admin@p48.local` (`admin`) ← `SEED_ADMIN_PASSWORD`
- `supervizor@p48.local` (`supervizor`) ← `SEED_SUPERVISOR_PASSWORD`
- `agent@p48.local` (`agent`) ← `SEED_AGENT_PASSWORD`
- `vizitator@p48.local` (`vizitator`) ← `SEED_VISITOR_PASSWORD`

---

## 2. Rute API (HTTP/REST)

### `GET /health` (public)
Execută `SELECT 1` real în PostgreSQL.
- `200 OK`:
  ```json
  { "status": "ok", "db": "connected", "timestamp": "<ISO-8601>" }
  ```
- `503 Service Unavailable`:
  ```json
  { "status": "error", "db": "disconnected", "timestamp": "<ISO-8601>" }
  ```

### `GET /login` (public)
- `200 OK`, `Content-Type: text/html; charset=utf-8` — pagină HTML de autentificare (formular `email` + `password` care trimite `POST /api/auth/login`).

### `POST /api/auth/login` (public, rate-limited)
Rate limit: max `10` cereri / `1 min` / IP (configurabil prin `LOGIN_RATE_LIMIT_MAX`).
Acceptă `application/json` și `application/x-www-form-urlencoded`: `{ "email": string, "password": string }`.
- `200 OK` + header `Set-Cookie: p48_session=...`:
  ```json
  {
    "user": {
      "id": "<uuid>",
      "email": "<string>",
      "name": "<string>",
      "role": "admin" | "supervizor" | "agent" | "vizitator"
    }
  }
  ```
- `400 Bad Request`: `{ "error": "Invalid input" }` (email/parolă lipsă sau malformate).
- `401 Unauthorized`: `{ "error": "Invalid credentials" }`.
- `429 Too Many Requests`: `{ "error": "Too many login attempts" }`.

### `POST /api/auth/logout` (opțional autentificat)
Șterge sesiunea curentă din `sessions` (dacă există) și șterge cookie-ul `p48_session`.
- `200 OK`: `{ "ok": true }`.

### `GET /api/me` (protejat)
Necesită cookie `p48_session` valid și neexpirat.
- `200 OK`:
  ```json
  {
    "user": {
      "id": "<uuid>",
      "email": "<string>",
      "name": "<string>",
      "role": "admin" | "supervizor" | "agent" | "vizitator"
    }
  }
  ```
- `401 Unauthorized`: `{ "error": "Unauthorized" }`.

---

## 3. Evenimente WebSocket (WS)

Pasul A pregătește stack-ul (`ws` instalat și compatibil cu sesiunea cookie `p48_session`). Evenimentele WS (`chat:send`, `chat:ack`, `chat:sync`, `presence:heartbeat`, `typing`, etc.) vor fi definite complet în contractul modulului de chat în timp real (`REQ-T01`, `REQ-T02`, `REQ-W01`).

---

## 4. Contracte de Securitate & Autentificare

- **Cookie sesiune**: nume `p48_session`, `HttpOnly=true`, `SameSite=Lax`, `Path=/`, `Secure=true` când `NODE_ENV=production` (`false` în dev/test HTTP), `Max-Age=604800` (7 zile).
- **Startup fail-fast**: aplicația refuză pornirea (aruncă eroare fatală și iese cu cod non-zero) dacă lipsește `DATABASE_URL` sau dacă lipsește `SESSION_SECRET` (în `NODE_ENV=production` se impune și lungime minimă de 32 de caractere; nu există niciun fallback hardcodat în cod).
- **Reverse proxy**: `Fastify({ trustProxy: true })`, bind pe `0.0.0.0` și `Number(process.env.PORT ?? 3000)`.
- **Parole**: hashing cu `crypto.scrypt` + salt 16 bytes + comparare `crypto.timingSafeEqual`; verificare dummy la email inexistent pentru protecție împotriva timing attacks.
- **Rate limiting**: `@fastify/rate-limit` pe `POST /api/auth/login` pe baza IP-ului real (`request.ip`, rezolvat prin `trustProxy: true`).
- **Variabile de mediu obligatorii (producție)**: `NODE_ENV`, `PORT`, `DATABASE_URL`, `SESSION_SECRET`, `SEED_ADMIN_PASSWORD`, `SEED_SUPERVISOR_PASSWORD`, `SEED_AGENT_PASSWORD`, `SEED_VISITOR_PASSWORD`.
