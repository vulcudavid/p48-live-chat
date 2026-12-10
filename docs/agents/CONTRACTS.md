# Contracte de Date, API și WebSocket

Acest document descrie modelele de date, rutele HTTP/REST, evenimentele WebSocket (WS) și contractele de securitate pentru **P48 · Live chat de suport cu consolă de agenți**.

Exemple concrete de request/response JSON sunt documentate în [`docs/API.md`](../API.md):
- `C-001`: Rute publice Widget (`/api/widget/bootstrap`, `/api/widget/conversations`, `/api/widget/conversations/:id/messages`) — [`docs/API.md#1-rute-publice-widget-apiwidget`](../API.md)
- `C-002`: Rute Dashboard & Coordonare (`/api/conversations`, `/claim`, `/transfer`, `/messages` cu `internal_note`) — [`docs/API.md#2-rute-dashboard--coordonare-agenți-apiconversations-apiagents`](../API.md)
- `C-003`: Prezență & Capacitate Agenți (`/api/agents`, `/api/agents/me/presence`) — [`docs/API.md#c-003-get-apiagents--patch-apiagentsmepresence`](../API.md)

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

### PostgreSQL 16 (`migrations/002_conversations_and_widget.sql`)

#### `workspaces`
| Coloană | Tip | Constrângeri |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `slug` | `TEXT` | `NOT NULL UNIQUE` |
| `name` | `TEXT` | `NOT NULL` |
| `public_key` | `TEXT` | `NOT NULL UNIQUE` |
| `allowed_origins` | `TEXT[]` | `NOT NULL DEFAULT '{}'` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

#### `workspace_members`
| Coloană | Tip | Constrângeri |
|---|---|---|
| `workspace_id` | `UUID` | `NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE` |
| `user_id` | `UUID` | `NOT NULL REFERENCES users(id) ON DELETE CASCADE` |
| `role` | `TEXT` | `NOT NULL DEFAULT 'agent' CHECK (role IN ('admin', 'supervizor', 'agent'))` |
| `presence_status` | `TEXT` | `NOT NULL DEFAULT 'online' CHECK (presence_status IN ('online', 'ocupat', 'pauză'))` |
| `max_concurrent_chats` | `INTEGER` | `NOT NULL DEFAULT 3 CHECK (max_concurrent_chats >= 1 AND max_concurrent_chats <= 50)` |
| `presence_updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

Cheie primară compusă: `PRIMARY KEY (workspace_id, user_id)`.

#### `conversations`
| Coloană | Tip | Constrângeri |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `workspace_id` | `UUID` | `NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE` |
| `visitor_token_hash` | `TEXT` | `NOT NULL` |
| `visitor_label` | `TEXT` | `NOT NULL DEFAULT 'Vizitator'` |
| `category` | `TEXT` | nullable |
| `status` | `TEXT` | `NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'offline_ticket', 'resolved'))` |
| `visitor_email` | `TEXT` | nullable (setat pe `offline_ticket`) |
| `priority` | `TEXT` | `NOT NULL DEFAULT 'normală' CHECK (priority IN ('urgentă', 'normală', 'scăzută'))` |
| `assigned_agent_id` | `UUID` | `REFERENCES users(id) ON DELETE SET NULL` |
| `page_url` | `TEXT` | nullable |
| `last_seq` | `BIGINT` | `NOT NULL DEFAULT 0` |
| `unread_agent_count` | `INTEGER` | `NOT NULL DEFAULT 0` |
| `last_message_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `last_message_preview` | `TEXT` | `NOT NULL DEFAULT ''` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `resolved_at` | `TIMESTAMPTZ` | nullable |

#### `messages`
| Coloană | Tip | Constrângeri |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `conversation_id` | `UUID` | `NOT NULL REFERENCES conversations(id) ON DELETE CASCADE` |
| `seq` | `BIGINT` | `NOT NULL` |
| `client_msg_id` | `TEXT` | `NOT NULL` |
| `sender_type` | `TEXT` | `NOT NULL CHECK (sender_type IN ('visitor', 'agent', 'system', 'internal_note'))` |
| `sender_user_id` | `UUID` | `REFERENCES users(id) ON DELETE SET NULL` |
| `sender_name` | `TEXT` | `NOT NULL` |
| `body` | `TEXT` | `NOT NULL` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

Constrângeri unice: `UNIQUE (conversation_id, seq)`, `UNIQUE (conversation_id, client_msg_id)`.

#### `canned_responses`
| Coloană | Tip | Constrângeri |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `workspace_id` | `UUID` | `NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE` |
| `slug` | `TEXT` | `NOT NULL` |
| `category` | `TEXT` | `NOT NULL` |
| `title` | `TEXT` | `NOT NULL` |
| `shortcut` | `TEXT` | `NOT NULL` |
| `body` | `TEXT` | `NOT NULL` |
| `quick_prompt` | `TEXT` | `NOT NULL` |
| `sort_order` | `INTEGER` | `NOT NULL DEFAULT 0` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

Constrângere unică: `UNIQUE (workspace_id, slug)`.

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

### Widget Public & API (`Origin` allowlist per workspace)

- `GET /widget.js` (public): livrează bundle-ul JS Shadow DOM (`Content-Type: application/javascript; charset=utf-8`, `Cross-Origin-Resource-Policy: cross-origin`, dimensiune `< 50 KB`).
- `OPTIONS /api/widget/*`: preflight CORS validat prin `workspaceKey` + `Origin` (`204 No Content` dacă e permis, `403` fără headere CORS dacă e respins).
- `GET /api/widget/bootstrap?workspaceKey=<key>`: returnează configurarea publică a workspace-ului, `cannedResponses` și flag-ul `isOffline` (`true` când niciun agent nu este `online`).
- `POST /api/widget/conversations?workspaceKey=<key>`: creează sau reia conversația deschisă a vizitatorului (`visitorToken`, `category`, `pageUrl`, `initialMessage`, `clientMsgId`) și returnează `{ visitorToken, conversation, messages, created, routing }`.
- `POST /api/widget/offline-tickets?workspaceKey=<key>`: creează un tichet offline (`status = 'offline_ticket'`, `email` validat anti header-injection, `message`) și trimite email de confirmare (`ticket_confirmation`) via SMTP sau `email_outbox` (`201 Created`, rate-limited).
- `GET /api/widget/conversations/:id/messages?workspaceKey=<key>&afterSeq=<n>`: necesită `X-Visitor-Token` sau query `visitorToken`; returnează `{ conversation, messages }`.
- `POST /api/widget/conversations/:id/messages?workspaceKey=<key>`: necesită `X-Visitor-Token` sau `visitorToken` în body; persistă mesajul (`body`, `clientMsgId`) și notifică în timp real agenții (`201` nou / `200` deduplicat).

### Dashboard & API Agenți (protejate: `p48_session` + rol `admin | supervizor | agent`)

- `GET /` și `GET /dashboard`: redirect `302` la `/login` dacă utilizatorul nu este autentificat sau are rol `vizitator`; altfel livrează consola HTML/JS de agenți.
- `GET /api/conversations?status=open|resolved|all&priority=urgentă|normală|scăzută|all`: listează conversațiile workspace-ului ordonate după status, prioritate și activitate.
- `GET /api/conversations/:id?afterSeq=<n>&markRead=true|false`: returnează conversația și mesajele; implicit resetează `unread_agent_count`.
- `POST /api/conversations/:id/messages`: trimite răspuns ca agent (`body`, `clientMsgId`, `isInternalNote?: boolean`), actualizează `unread_agent_count = 0` și transmite prin WS către vizitator (doar dacă nu este `internal_note`) și către agenți. Returnează `409 Conflict` dacă un alt agent încearcă să trimită răspuns public peste o conversație preluată de coleg.
- `POST /api/conversations/:id/claim`: preia exclusiv conversația pentru agentul autentificat (`409 Conflict` dacă e deja preluată de alt agent sau dacă agentul a atins `max_concurrent_chats`).
- `POST /api/conversations/:id/transfer`: transferă conversația către alt agent (`targetAgentId`) și/sau altă categorie (`category`), adăugând un mesaj `system`.
- `PATCH /api/conversations/:id`: actualizează `priority` (`urgentă` | `normală` | `scăzută`), `status` (`open` | `resolved`), `assignToMe`, `markRead`.
- `GET /api/agents`: listează agenții din workspace cu `presenceStatus`, `maxConcurrentChats` și `activeConversationsCount`.
- `PATCH /api/agents/me/presence`: actualizează `presenceStatus` (`online` | `ocupat` | `pauză`) și opțional `maxConcurrentChats` pentru agentul curent.
- `GET /api/canned-responses`: listează răspunsurile rapide ale workspace-ului (suportă variabile `{{agent_name}}`, `{{category}}`).
- `POST /api/canned-responses`: creează sau actualizează un răspuns rapid (`slug`, `category`, `title`, `shortcut`, `body`, `quickPrompt`, `sortOrder`).

---

## 3. Evenimente WebSocket (WS)

Endpoint: `GET /ws` (upgrade HTTP nativ prin `ws`).

- **Autentificare agent**: `?role=agent` + cookie `p48_session` valid (`admin` | `supervizor` | `agent`).
- **Autentificare vizitator**: `?role=visitor&workspaceKey=<key>&visitorToken=<token>&conversationId=<uuid>` + header `Origin` validat față de `workspaces.allowed_origins` (`403` la refuz).

Format cadre JSON `{ "type": string, "payload": object }`:
- `connected`: confirmare conexiune (`role`, `workspaceId`, `conversationId` / `user`).
- `ping` / `pong`: keepalive.
- `chat:send`: trimitere mesaj (`conversationId`, `body`, `clientMsgId`).
- `message:ack`: confirmare persistență către expeditor (`conversationId`, `clientMsgId`, `message`, `deduplicated`).
- `message:new`: difuzare mesaj nou către vizitatorul conversației (exclus pentru `internal_note`) și agenții din workspace (`conversation`, `message`).
- `chat:sync`: cerere (`conversationId`, `afterSeq`) și răspuns cu mesajele lipsă după reconectare (`conversationId`, `messages`, fără `internal_note` pentru vizitator).
- `conversation:created`: notificare către agenți la o conversație nouă.
- `conversation:updated`: notificare către agenți și vizitator la schimbare prioritate/status/citire/claim/transfer.
- `presence:updated`: notificare către agenți la schimbarea statusului de prezență al unui coleg.
- `error`: eroare de validare sau autorizare (`{ message }`).

---

## 4. Contracte de Securitate & Autentificare

- **Cookie sesiune**: nume `p48_session`, `HttpOnly=true`, `SameSite=Lax`, `Path=/`, `Secure=true` când `NODE_ENV=production` (`false` în dev/test HTTP), `Max-Age=604800` (7 zile).
- **Startup fail-fast**: aplicația refuză pornirea (aruncă eroare fatală și iese cu cod non-zero) dacă lipsește `DATABASE_URL` sau dacă lipsește `SESSION_SECRET` (în `NODE_ENV=production` se impune și lungime minimă de 32 de caractere; nu există niciun fallback hardcodat în cod).
- **Reverse proxy**: `Fastify({ trustProxy: true })`, bind pe `0.0.0.0` și `Number(process.env.PORT ?? 3000)`.
- **Parole**: hashing cu `crypto.scrypt` + salt 16 bytes + comparare `crypto.timingSafeEqual`; verificare dummy la email inexistent pentru protecție împotriva timing attacks.
- **Rate limiting**: `@fastify/rate-limit` pe `POST /api/auth/login` pe baza IP-ului real (`request.ip`, rezolvat prin `trustProxy: true`).
- **Variabile de mediu obligatorii (producție)**: `NODE_ENV`, `PORT`, `DATABASE_URL`, `SESSION_SECRET`, `SEED_ADMIN_PASSWORD`, `SEED_SUPERVISOR_PASSWORD`, `SEED_AGENT_PASSWORD`, `SEED_VISITOR_PASSWORD`.
