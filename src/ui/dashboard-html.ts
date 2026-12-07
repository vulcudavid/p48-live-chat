import type { AuthUser } from "../auth/session.js";

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderDashboardHtml(user: AuthUser): string {
  const safeName = escapeHtmlAttr(user.name);
  const safeRole = escapeHtmlAttr(user.role);

  return `<!doctype html>
<html lang="ro">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>P48 · Consolă Agenți</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #f1f5f9; color: #0f172a; height: 100vh; display: flex; flex-direction: column; }
    header { background: #0f172a; color: #fff; padding: 0.75rem 1.25rem; display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
    .brand { font-weight: 700; font-size: 1rem; display: flex; align-items: center; gap: 0.6rem; }
    .ws-pill { font-size: 0.75rem; padding: 0.2rem 0.55rem; border-radius: 999px; background: #1e293b; color: #cbd5e1; }
    .ws-pill.live { background: #14532d; color: #bbf7d0; }
    .user-bar { display: flex; align-items: center; gap: 0.75rem; font-size: 0.875rem; }
    .btn-ghost { background: #1e293b; color: #fff; border: 1px solid #334155; border-radius: 8px; padding: 0.4rem 0.75rem; cursor: pointer; font-size: 0.82rem; }
    .layout { flex: 1; min-height: 0; display: grid; grid-template-columns: 340px 1fr; }
    .sidebar { background: #fff; border-right: 1px solid #e2e8f0; display: flex; flex-direction: column; min-height: 0; }
    .filters { padding: 0.75rem; border-bottom: 1px solid #e2e8f0; display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; }
    select, button, input, textarea { font-family: inherit; }
    .filters select { padding: 0.45rem; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 0.85rem; background: #fff; }
    .conv-list { flex: 1; overflow-y: auto; }
    .conv-item { padding: 0.85rem 0.9rem; border-bottom: 1px solid #f1f5f9; cursor: pointer; display: flex; flex-direction: column; gap: 0.35rem; }
    .conv-item:hover { background: #f8fafc; }
    .conv-item.active { background: #e2e8f0; }
    .conv-top { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
    .conv-title { font-weight: 600; font-size: 0.9rem; }
    .conv-badges { display: flex; align-items: center; gap: 0.35rem; }
    .pill { font-size: 0.72rem; font-weight: 600; padding: 0.15rem 0.45rem; border-radius: 999px; }
    .p-urgentă { background: #fee2e2; color: #991b1b; }
    .p-normală { background: #dbeafe; color: #1e40af; }
    .p-scăzută { background: #f1f5f9; color: #475569; }
    .s-resolved { background: #dcfce7; color: #166534; }
    .unread { background: #ef4444; color: #fff; font-size: 0.72rem; font-weight: 700; padding: 0.1rem 0.45rem; border-radius: 999px; }
    .conv-preview { font-size: 0.8rem; color: #475569; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .main { display: flex; flex-direction: column; min-height: 0; background: #f8fafc; }
    .empty { flex: 1; display: grid; place-items: center; color: #64748b; font-size: 0.95rem; }
    .chat-header { background: #fff; border-bottom: 1px solid #e2e8f0; padding: 0.75rem 1rem; display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; }
    .chat-controls { display: flex; align-items: center; gap: 0.5rem; }
    .chat-controls select, .chat-controls button { padding: 0.45rem 0.75rem; border-radius: 8px; border: 1px solid #cbd5e1; background: #fff; font-size: 0.85rem; cursor: pointer; }
    .btn-primary { background: #0f172a !important; color: #fff; border-color: #0f172a !important; font-weight: 600; }
    .messages { flex: 1; overflow-y: auto; padding: 1rem; display: flex; flex-direction: column; gap: 0.65rem; }
    .msg { max-width: 72%; padding: 0.65rem 0.85rem; border-radius: 12px; font-size: 0.9rem; line-height: 1.4; }
    .msg.visitor { align-self: flex-start; background: #fff; border: 1px solid #e2e8f0; }
    .msg.agent { align-self: flex-end; background: #0f172a; color: #fff; }
    .msg-meta { font-size: 0.72rem; opacity: 0.72; margin-top: 0.3rem; }
    .canned-bar { background: #fff; border-top: 1px solid #e2e8f0; padding: 0.5rem 0.9rem; display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center; }
    .canned-chip { background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 999px; padding: 0.3rem 0.7rem; font-size: 0.78rem; cursor: pointer; }
    .canned-chip:hover { background: #e2e8f0; }
    .composer { background: #fff; border-top: 1px solid #e2e8f0; padding: 0.75rem 0.9rem; display: flex; gap: 0.6rem; }
    .composer input { flex: 1; padding: 0.6rem 0.8rem; border: 1px solid #cbd5e1; border-radius: 10px; font-size: 0.9rem; }
    @media (max-width: 820px) { .layout { grid-template-columns: 1fr; } .sidebar { max-height: 40vh; } }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span>P48 · Consolă Agenți</span>
      <span id="ws-status" class="ws-pill">Conectare WS...</span>
    </div>
    <div class="user-bar">
      <span>${safeName} (${safeRole})</span>
      <button id="logout-btn" class="btn-ghost" type="button">Deconectare</button>
    </div>
  </header>

  <div class="layout">
    <aside class="sidebar">
      <div class="filters">
        <select id="filter-status" aria-label="Filtrează după status">
          <option value="open">Deschise (open)</option>
          <option value="resolved">Rezolvate (resolved)</option>
          <option value="all">Toate statusurile</option>
        </select>
        <select id="filter-priority" aria-label="Filtrează după prioritate">
          <option value="all">Toate prioritățile</option>
          <option value="urgentă">Urgentă</option>
          <option value="normală">Normală</option>
          <option value="scăzută">Scăzută</option>
        </select>
      </div>
      <div id="conv-list" class="conv-list"></div>
    </aside>

    <main id="chat-main" class="main">
      <div class="empty">Selectează o conversație din stânga pentru a răspunde.</div>
    </main>
  </div>

  <script>
    const state = {
      conversations: [],
      cannedResponses: [],
      selectedId: null,
      messages: [],
      ws: null
    };

    const convListEl = document.getElementById("conv-list");
    const chatMainEl = document.getElementById("chat-main");
    const statusFilterEl = document.getElementById("filter-status");
    const priorityFilterEl = document.getElementById("filter-priority");
    const wsStatusEl = document.getElementById("ws-status");

    function esc(s) {
      return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    }

    function fmtTime(iso) {
      try { return new Date(iso).toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit" }); } catch (_) { return ""; }
    }

    async function loadCanned() {
      const res = await fetch("/api/canned-responses");
      if (!res.ok) return;
      const data = await res.json();
      state.cannedResponses = data.cannedResponses || [];
    }

    async function loadConversations() {
      const status = statusFilterEl.value;
      const priority = priorityFilterEl.value;
      const res = await fetch("/api/conversations?status=" + encodeURIComponent(status) + "&priority=" + encodeURIComponent(priority));
      if (res.status === 401) { window.location.href = "/login"; return; }
      const data = await res.json();
      state.conversations = data.conversations || [];
      renderConversationList();
    }

    function renderConversationList() {
      if (state.conversations.length === 0) {
        convListEl.innerHTML = "<div style='padding:1rem;color:#64748b;font-size:0.85rem;'>Nicio conversație pentru filtrele selectate.</div>";
        return;
      }
      convListEl.innerHTML = state.conversations.map((c) => {
        const active = c.id === state.selectedId ? " active" : "";
        const unread = c.unreadAgentCount > 0 ? "<span class='unread'>" + c.unreadAgentCount + "</span>" : "";
        const resolved = c.status === "resolved" ? "<span class='pill s-resolved'>rezolvat</span>" : "";
        return (
          "<div class='conv-item" + active + "' data-id='" + esc(c.id) + "'>" +
          "  <div class='conv-top'>" +
          "    <span class='conv-title'>" + esc(c.visitorLabel) + (c.category ? " · " + esc(c.category) : "") + "</span>" +
          "    <div class='conv-badges'>" + unread + resolved + "<span class='pill p-" + esc(c.priority) + "'>" + esc(c.priority) + "</span></div>" +
          "  </div>" +
          "  <div class='conv-preview'>" + esc(c.lastMessagePreview || "(fără mesaje)") + "</div>" +
          "</div>"
        );
      }).join("");

      convListEl.querySelectorAll(".conv-item").forEach((el) => {
        el.addEventListener("click", () => selectConversation(el.getAttribute("data-id")));
      });
    }

    async function selectConversation(id) {
      if (!id) return;
      state.selectedId = id;
      const res = await fetch("/api/conversations/" + encodeURIComponent(id));
      if (!res.ok) return;
      const data = await res.json();
      state.messages = data.messages || [];
      const idx = state.conversations.findIndex((c) => c.id === id);
      if (idx >= 0) state.conversations[idx] = data.conversation;
      renderConversationList();
      renderChatPane(data.conversation);
    }

    function renderChatPane(conv) {
      if (!conv) return;
      const nextStatus = conv.status === "open" ? "resolved" : "open";
      const statusBtnLabel = conv.status === "open" ? "Marchează rezolvat" : "Redeschide";
      const cannedHtml = state.cannedResponses.map((cr, idx) =>
        "<button type='button' class='canned-chip' data-cr-idx='" + idx + "' title='" + esc(cr.body) + "'>" + esc(cr.title) + "</button>"
      ).join("");

      chatMainEl.innerHTML =
        "<div class='chat-header'>" +
        "  <div>" +
        "    <strong>" + esc(conv.visitorLabel) + "</strong>" +
        (conv.category ? " <span style='color:#475569;font-size:0.85rem;'>(" + esc(conv.category) + ")</span>" : "") +
        "  </div>" +
        "  <div class='chat-controls'>" +
        "    <label for='priority-select' style='font-size:0.8rem;color:#475569;'>Prioritate:</label>" +
        "    <select id='priority-select'>" +
        "      <option value='urgentă'" + (conv.priority === "urgentă" ? " selected" : "") + ">urgentă</option>" +
        "      <option value='normală'" + (conv.priority === "normală" ? " selected" : "") + ">normală</option>" +
        "      <option value='scăzută'" + (conv.priority === "scăzută" ? " selected" : "") + ">scăzută</option>" +
        "    </select>" +
        "    <button id='status-btn' type='button' class='btn-primary'>" + statusBtnLabel + "</button>" +
        "  </div>" +
        "</div>" +
        "<div id='msg-list' class='messages'></div>" +
        "<div class='canned-bar'><span style='font-size:0.75rem;color:#64748b;font-weight:600;'>Răspunsuri rapide:</span>" + cannedHtml + "</div>" +
        "<form id='reply-form' class='composer'>" +
        "  <input id='reply-input' type='text' placeholder='Scrie un răspuns către vizitator...' maxlength='4000' autocomplete='off' />" +
        "  <button type='submit' class='btn-primary' style='padding:0.6rem 1rem;border-radius:10px;border:0;cursor:pointer;'>Trimite</button>" +
        "</form>";

      renderMessagesOnly();

      document.getElementById("priority-select").addEventListener("change", async (e) => {
        const res = await fetch("/api/conversations/" + encodeURIComponent(conv.id), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ priority: e.target.value })
        });
        if (res.ok) await loadConversations();
      });

      document.getElementById("status-btn").addEventListener("click", async () => {
        const res = await fetch("/api/conversations/" + encodeURIComponent(conv.id), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus })
        });
        if (res.ok) {
          const data = await res.json();
          await loadConversations();
          renderChatPane(data.conversation);
        }
      });

      chatMainEl.querySelectorAll(".canned-chip").forEach((btn) => {
        btn.addEventListener("click", () => {
          const item = state.cannedResponses[Number(btn.getAttribute("data-cr-idx"))];
          const input = document.getElementById("reply-input");
          if (item && input) {
            input.value = item.body;
            input.focus();
          }
        });
      });

      document.getElementById("reply-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const input = document.getElementById("reply-input");
        const body = input.value.trim();
        if (!body) return;
        input.value = "";
        const res = await fetch("/api/conversations/" + encodeURIComponent(conv.id) + "/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body, clientMsgId: crypto.randomUUID() })
        });
        if (res.ok) {
          const data = await res.json();
          if (data.message && !state.messages.some((m) => m.id === data.message.id)) {
            state.messages.push(data.message);
            renderMessagesOnly();
          }
          await loadConversations();
        }
      });
    }

    function renderMessagesOnly() {
      const listEl = document.getElementById("msg-list");
      if (!listEl) return;
      listEl.innerHTML = state.messages.map((m) =>
        "<div class='msg " + esc(m.senderType) + "'>" +
        "  <div>" + esc(m.body) + "</div>" +
        "  <div class='msg-meta'>" + esc(m.senderName) + " · " + fmtTime(m.createdAt) + "</div>" +
        "</div>"
      ).join("");
      listEl.scrollTop = listEl.scrollHeight;
    }

    function connectWs() {
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(proto + "//" + window.location.host + "/ws?role=agent");
      state.ws = ws;
      ws.onopen = () => {
        wsStatusEl.textContent = "Live WS";
        wsStatusEl.classList.add("live");
      };
      ws.onmessage = async (ev) => {
        let frame;
        try { frame = JSON.parse(ev.data); } catch (_) { return; }
        if (frame.type === "message:new" && frame.payload) {
          const msg = frame.payload.message;
          if (msg && msg.conversationId === state.selectedId) {
            if (!state.messages.some((m) => m.id === msg.id)) {
              state.messages.push(msg);
              renderMessagesOnly();
            }
          }
          await loadConversations();
        } else if (frame.type === "conversation:created" || frame.type === "conversation:updated") {
          await loadConversations();
        }
      };
      ws.onclose = () => {
        wsStatusEl.textContent = "Reconectare...";
        wsStatusEl.classList.remove("live");
        setTimeout(connectWs, 2500);
      };
    }

    statusFilterEl.addEventListener("change", () => void loadConversations());
    priorityFilterEl.addEventListener("change", () => void loadConversations());
    document.getElementById("logout-btn").addEventListener("click", async () => {
      await fetch("/api/auth/logout", { method: "POST" });
      window.location.href = "/login";
    });

    void loadCanned().then(loadConversations).then(connectWs);
  </script>
</body>
</html>`;
}
