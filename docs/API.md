# docs/API.md — Exemple Request / Response (Widget & Dashboard)

Referință rapidă cu exemple JSON pentru rutele HTTP/REST ale proiectului **P48 · Live chat de suport cu consolă de agenți**. Contractele complete de date, securitate și WebSocket sunt în [`docs/agents/CONTRACTS.md`](./agents/CONTRACTS.md).

---

## 1. Rute Publice Widget (`/api/widget/*`)

Toate rutele widget necesită `workspaceKey` (query, body sau header `X-Workspace-Key`) și validează header-ul `Origin` față de `workspaces.allowed_origins` (`403 Forbidden` la refuz).

### `C-001`: `GET /api/widget/bootstrap?workspaceKey=camin-pilot`

**Response `200 OK`:**
```json
{
  "workspace": {
    "name": "Cămin Pilot",
    "publicKey": "camin-pilot"
  },
  "cannedResponses": [
    {
      "id": "uuid",
      "slug": "echipament-defect",
      "category": "Echipamente de rezervat",
      "title": "Echipament defect (mașină spălat/uscat)",
      "shortcut": "/echipament",
      "body": "Am înregistrat sesizarea pentru echipamentul defect...",
      "quickPrompt": "Semnalează un echipament defect",
      "sortOrder": 1
    }
  ]
}
```

### `POST /api/widget/conversations?workspaceKey=camin-pilot`

**Request:**
```json
{
  "category": "Echipamente de rezervat",
  "pageUrl": "https://app-camin-rehearsal.vercel.app/echipamente",
  "initialMessage": "Mașina 2 nu pornește",
  "clientMsgId": "550e8400-e29b-41d4-a716-446655440000"
}
```

**Response `201 Created` (`200 OK` la reluare):**
```json
{
  "visitorToken": "<opaque-token>",
  "conversation": {
    "id": "<uuid>",
    "workspaceId": "<uuid>",
    "visitorLabel": "Vizitator #A1B2",
    "category": "Echipamente de rezervat",
    "status": "open",
    "priority": "normală",
    "assignedAgentId": null,
    "assignedAgentName": null,
    "lastSeq": 1,
    "unreadAgentCount": 1
  },
  "messages": [
    {
      "id": "<uuid>",
      "conversationId": "<uuid>",
      "seq": 1,
      "clientMsgId": "550e8400-e29b-41d4-a716-446655440000",
      "senderType": "visitor",
      "senderName": "Vizitator #A1B2",
      "body": "Mașina 2 nu pornește",
      "createdAt": "2026-12-10T00:00:00.000Z"
    }
  ],
  "created": true
}
```

### `GET /api/widget/conversations/:id/messages?workspaceKey=camin-pilot&afterSeq=0`

Necesită `X-Visitor-Token: <opaque-token>`. Nu returnează niciodată mesajele cu `senderType = "internal_note"`.

**Response `200 OK`:**
```json
{
  "conversation": { "id": "<uuid>", "status": "open", "lastSeq": 2 },
  "messages": [
    {
      "id": "<uuid>",
      "seq": 1,
      "senderType": "visitor",
      "senderName": "Vizitator #A1B2",
      "body": "Mașina 2 nu pornește"
    }
  ]
}
```

### `POST /api/widget/conversations/:id/messages?workspaceKey=camin-pilot`

**Request (`X-Visitor-Token: <opaque-token>`):**
```json
{
  "body": "Am încercat și la priza de lângă.",
  "clientMsgId": "client-msg-2"
}
```

**Response `201 Created` (`200 OK` cu `"deduplicated": true` la retry):**
```json
{
  "message": { "id": "<uuid>", "seq": 2, "senderType": "visitor", "body": "Am încercat și la priza de lângă." },
  "conversation": { "id": "<uuid>", "lastSeq": 2 },
  "deduplicated": false
}
```

---

## 2. Rute Dashboard & Coordonare Agenți (`/api/conversations/*`, `/api/agents/*`)

Necesită cookie `p48_session` valid și rol `agent`, `supervizor` sau `admin` (`401` / `403` altfel).

### `C-002`: `GET /api/conversations?status=open&priority=all`

**Response `200 OK`:**
```json
{
  "workspace": { "id": "<uuid>", "name": "Cămin Pilot", "publicKey": "camin-pilot" },
  "conversations": [
    {
      "id": "<uuid>",
      "visitorLabel": "Vizitator #A1B2",
      "category": "Echipamente de rezervat",
      "status": "open",
      "priority": "urgentă",
      "assignedAgentId": "<uuid>",
      "assignedAgentName": "Agent P48",
      "lastSeq": 2,
      "unreadAgentCount": 0
    }
  ]
}
```

### `POST /api/conversations/:id/claim`

Preia exclusiv conversația pentru agentul curent (`409 Conflict` dacă este deja preluată de alt agent sau s-a atins `maxConcurrentChats`).

**Response `200 OK`:**
```json
{
  "conversation": {
    "id": "<uuid>",
    "assignedAgentId": "<agent-uuid>",
    "assignedAgentName": "Agent P48"
  }
}
```

### `POST /api/conversations/:id/transfer`

**Request:**
```json
{
  "targetAgentId": "<agent2-uuid>",
  "category": "Instalații"
}
```

**Response `200 OK`:**
```json
{
  "conversation": {
    "id": "<uuid>",
    "assignedAgentId": "<agent2-uuid>",
    "assignedAgentName": "Administrator Cămin",
    "category": "Instalații"
  },
  "systemMessage": {
    "id": "<uuid>",
    "seq": 3,
    "senderType": "system",
    "senderName": "Sistem",
    "body": "Conversația a fost transferată către Administrator Cămin, categoria \"Instalații\" de Agent P48."
  }
}
```

### `POST /api/conversations/:id/messages`

Trimite răspuns public (`isInternalNote: false`, blocat cu `409 Conflict` dacă aparține altui agent) sau notă internă (`isInternalNote: true`, vizibilă doar agenților).

**Request:**
```json
{
  "body": "Verificăm cu instalatorul mâine dimineață.",
  "isInternalNote": true,
  "clientMsgId": "note-1"
}
```

**Response `201 Created`:**
```json
{
  "message": {
    "id": "<uuid>",
    "seq": 4,
    "senderType": "internal_note",
    "senderName": "Administrator Cămin",
    "body": "Verificăm cu instalatorul mâine dimineață."
  },
  "conversation": { "id": "<uuid>", "lastSeq": 4 },
  "deduplicated": false
}
```

### `C-003`: `GET /api/agents` & `PATCH /api/agents/me/presence`

**Request `PATCH /api/agents/me/presence`:**
```json
{
  "presenceStatus": "ocupat",
  "maxConcurrentChats": 3
}
```

**Response `200 OK`:**
```json
{
  "agent": {
    "userId": "<uuid>",
    "name": "Agent P48",
    "email": "agent@p48.local",
    "role": "agent",
    "presenceStatus": "ocupat",
    "maxConcurrentChats": 3,
    "activeConversationsCount": 1
  }
}
```
