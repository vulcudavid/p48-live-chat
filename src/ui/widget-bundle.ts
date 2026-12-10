export function renderWidgetScript(): string {
  return `(function () {
  if (typeof window === "undefined" || window.__P48_WIDGET_LOADED__) return;
  window.__P48_WIDGET_LOADED__ = true;

  var scriptEl = document.currentScript;
  var workspaceKey = (scriptEl && scriptEl.getAttribute("data-workspace-key")) || "camin-pilot";
  var initialVisitorName = (scriptEl && scriptEl.getAttribute("data-visitor-name")) || "";
  var scriptSrc = (scriptEl && scriptEl.getAttribute("src")) || "";
  var apiOrigin = (scriptEl && scriptEl.getAttribute("data-api-url")) || "";
  if (!apiOrigin) {
    try {
      apiOrigin = scriptSrc ? new URL(scriptSrc, window.location.href).origin : window.location.origin;
    } catch (_) {
      apiOrigin = window.location.origin;
    }
  }
  apiOrigin = apiOrigin.replace(/\\/$/, "");
  var wsOrigin = apiOrigin.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
  var storageKey = "p48_widget:" + workspaceKey;

  var state = {
    open: false,
    visitorToken: "",
    visitorName: initialVisitorName,
    conversationId: "",
    lastSeq: 0,
    messages: [],
    history: [],
    showHistory: false,
    cannedResponses: [],
    ws: null,
    wsConnected: false,
    reconnectAttempts: 0,
    reconnectTimer: null,
    unreadCount: 0,
    sending: false,
    queueInfo: null,
    isOffline: false,
    offlineSubmitted: false
  };

  function loadSession() {
    try {
      var raw = window.localStorage.getItem(storageKey);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed.visitorToken === "string") state.visitorToken = parsed.visitorToken;
      if (parsed && typeof parsed.conversationId === "string") state.conversationId = parsed.conversationId;
      if (parsed && typeof parsed.lastSeq === "number") state.lastSeq = parsed.lastSeq;
    } catch (_) {}
  }

  function saveSession() {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({
        visitorToken: state.visitorToken,
        conversationId: state.conversationId,
        lastSeq: state.lastSeq
      }));
    } catch (_) {}
  }

  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "m-" + Date.now() + "-" + Math.random().toString(16).slice(2, 10);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatTime(iso) {
    try {
      return new Date(iso).toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit" });
    } catch (_) {
      return "";
    }
  }

  var host = document.createElement("div");
  host.id = "p48-chat-root";
  var shadow = host.attachShadow({ mode: "open" });

  shadow.innerHTML = [
    "<style>",
    ":host { all: initial; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }",
    "* { box-sizing: border-box; }",
    ".p48-wrap { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; }",
    ".p48-btn { width: 56px; height: 56px; border-radius: 999px; border: 0; background: #0f172a; color: #fff; font-size: 24px; cursor: pointer; box-shadow: 0 10px 25px rgba(15,23,42,0.28); display: flex; align-items: center; justify-content: center; position: relative; transition: transform .15s ease; }",
    ".p48-btn:hover { transform: scale(1.05); }",
    ".p48-badge { position: absolute; top: -4px; right: -4px; min-width: 20px; height: 20px; padding: 0 6px; border-radius: 999px; background: #ef4444; color: #fff; font-size: 11px; font-weight: 700; display: none; align-items: center; justify-content: center; }",
    ".p48-badge.show { display: flex; }",
    ".p48-panel { width: 360px; max-width: calc(100vw - 24px); height: 520px; max-height: calc(100vh - 96px); background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; box-shadow: 0 20px 45px rgba(15,23,42,0.22); display: none; flex-direction: column; overflow: hidden; margin-bottom: 12px; color: #0f172a; }",
    ".p48-panel.open { display: flex; }",
    ".p48-header { background: #0f172a; color: #fff; padding: 14px 16px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }",
    ".p48-title { font-size: 14px; font-weight: 700; margin: 0; line-height: 1.2; }",
    ".p48-sub { font-size: 11px; color: #cbd5e1; margin-top: 2px; display: flex; align-items: center; gap: 6px; }",
    ".p48-dot { width: 8px; height: 8px; border-radius: 999px; background: #94a3b8; display: inline-block; }",
    ".p48-dot.live { background: #22c55e; }",
    ".p48-close { background: transparent; border: 0; color: #cbd5e1; font-size: 20px; cursor: pointer; padding: 4px; line-height: 1; }",
    ".p48-hist-btn { background: rgba(255,255,255,0.14); border: 0; color: #fff; font-size: 11px; border-radius: 6px; padding: 4px 8px; cursor: pointer; margin-right: 4px; }",
    ".p48-id-box { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 8px 10px; font-size: 12px; display: flex; flex-direction: column; gap: 4px; }",
    ".p48-id-input { border: 1px solid #cbd5e1; border-radius: 6px; padding: 5px 8px; font-size: 12px; font-family: inherit; }",
    ".p48-queue-banner { background: #fef3c7; border: 1px solid #fde68a; color: #92400e; border-radius: 10px; padding: 8px 10px; font-size: 12px; }",
    ".p48-body { flex: 1; overflow-y: auto; padding: 12px; background: #f8fafc; display: flex; flex-direction: column; gap: 8px; }",
    ".p48-faq { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 10px; display: flex; flex-direction: column; gap: 6px; }",
    ".p48-faq-title { font-size: 12px; font-weight: 600; color: #334155; margin: 0 0 2px; }",
    ".p48-faq-btn { text-align: left; background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; font-size: 12px; color: #0f172a; cursor: pointer; font-family: inherit; }",
    ".p48-faq-btn:hover { background: #e2e8f0; }",
    ".p48-msg { max-width: 82%; padding: 8px 11px; border-radius: 12px; font-size: 13px; line-height: 1.4; word-break: break-word; }",
    ".p48-msg.visitor { align-self: flex-end; background: #0f172a; color: #fff; border-bottom-right-radius: 4px; }",
    ".p48-msg.agent { align-self: flex-start; background: #ffffff; color: #0f172a; border: 1px solid #e2e8f0; border-bottom-left-radius: 4px; }",
    ".p48-meta { font-size: 10px; opacity: 0.72; margin-top: 4px; }",
    ".p48-form { display: flex; gap: 8px; padding: 10px; border-top: 1px solid #e2e8f0; background: #fff; }",
    ".p48-input { flex: 1; border: 1px solid #cbd5e1; border-radius: 10px; padding: 8px 10px; font-size: 13px; font-family: inherit; outline: none; color: #0f172a; background: #fff; }",
    ".p48-input:focus { border-color: #0f172a; }",
    ".p48-send { border: 0; background: #0f172a; color: #fff; border-radius: 10px; padding: 0 14px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit; }",
    ".p48-send:disabled { opacity: 0.55; cursor: not-allowed; }",
    "</style>",
    "<div class='p48-wrap'>",
    "  <div class='p48-panel' id='panel' role='dialog' aria-label='Live Chat Suport'>",
    "    <div class='p48-header'>",
    "      <div>",
    "        <div class='p48-title' id='ws-title'>Suport Cămin (Live Chat)</div>",
    "        <div class='p48-sub'><span class='p48-dot' id='status-dot'></span><span id='status-text'>Conectare...</span></div>",
    "      </div>",
    "      <div style='display:flex;align-items:center;'>",
    "        <button class='p48-hist-btn' id='hist-btn' type='button' style='display:none;'>Istoric</button>",
    "        <button class='p48-close' id='close-btn' type='button' aria-label='Închide'>&times;</button>",
    "      </div>",
    "    </div>",
    "    <div class='p48-body' id='messages'></div>",
    "    <form class='p48-form' id='composer'>",
    "      <input class='p48-input' id='msg-input' type='text' placeholder='Scrie un mesaj...' maxlength='4000' autocomplete='off' />",
    "      <button class='p48-send' id='send-btn' type='submit'>Trimite</button>",
    "    </form>",
    "  </div>",
    "  <button class='p48-btn' id='launcher' type='button' aria-label='Deschide chat suport'>",
    "    <span>&#128172;</span>",
    "    <span class='p48-badge' id='badge'>0</span>",
    "  </button>",
    "</div>"
  ].join("");

  var panel = shadow.getElementById("panel");
  var launcher = shadow.getElementById("launcher");
  var closeBtn = shadow.getElementById("close-btn");
  var histBtn = shadow.getElementById("hist-btn");
  var messagesEl = shadow.getElementById("messages");
  var composer = shadow.getElementById("composer");
  var inputEl = shadow.getElementById("msg-input");
  var sendBtn = shadow.getElementById("send-btn");
  var statusDot = shadow.getElementById("status-dot");
  var statusText = shadow.getElementById("status-text");
  var badgeEl = shadow.getElementById("badge");
  var titleEl = shadow.getElementById("ws-title");

  function setStatus(live, label) {
    statusDot.className = live ? "p48-dot live" : "p48-dot";
    statusText.textContent = label;
  }

  function updateBadge() {
    if (state.unreadCount > 0 && !state.open) {
      badgeEl.textContent = String(state.unreadCount);
      badgeEl.classList.add("show");
    } else {
      badgeEl.classList.remove("show");
    }
  }

  function mergeMessages(list) {
    if (!Array.isArray(list)) return;
    var byId = {};
    for (var i = 0; i < state.messages.length; i++) {
      byId[state.messages[i].clientMsgId] = state.messages[i];
    }
    for (var j = 0; j < list.length; j++) {
      var m = list[j];
      byId[m.clientMsgId] = m;
      if (typeof m.seq === "number" && m.seq > state.lastSeq) {
        state.lastSeq = m.seq;
      }
    }
    var merged = Object.keys(byId).map(function (k) { return byId[k]; });
    merged.sort(function (a, b) { return (a.seq || 999999) - (b.seq || 999999); });
    state.messages = merged;
    saveSession();
    renderMessages();
  }

  function renderMessages() {
    if (histBtn) histBtn.style.display = state.visitorToken ? "inline-block" : "none";
    var html = [];
    if (state.showHistory) {
      html.push("<div class='p48-faq'><div class='p48-faq-title'>Istoric conversații anterioare</div>");
      if (state.history.length === 0) {
        html.push("<div style='font-size:12px;color:#64748b;'>Nu există conversații anterioare.</div>");
      } else {
        for (var h = 0; h < state.history.length; h++) {
          var hc = state.history[h];
          html.push(
            "<button type='button' class='p48-faq-btn p48-hist-item' data-hid='" + escapeHtml(hc.id) + "'>" +
            "<strong>" + escapeHtml(hc.status === "resolved" ? "Rezolvată" : "Deschisă") + "</strong>" +
            (hc.category ? " · " + escapeHtml(hc.category) : "") +
            "<div style='font-size:11px;color:#475569;margin-top:2px;'>" + escapeHtml(hc.lastMessagePreview || "(fără mesaje)") + "</div>" +
            "</button>"
          );
        }
      }
      html.push("</div>");
      messagesEl.innerHTML = html.join("");
      var histItems = messagesEl.querySelectorAll(".p48-hist-item");
      for (var hi = 0; hi < histItems.length; hi++) {
        histItems[hi].addEventListener("click", function (ev) {
          var hid = ev.currentTarget.getAttribute("data-hid");
          var found = state.history.find(function (x) { return x.id === hid; });
          if (!found) return;
          state.showHistory = false;
          state.conversationId = found.id;
          state.messages = found.messages || [];
          state.lastSeq = found.lastSeq || 0;
          saveSession();
          renderMessages();
        });
      }
      return;
    }
    if (!state.conversationId) {
      html.push(
        "<div class='p48-id-box'>" +
        "<label for='p48-vname' style='font-weight:600;color:#334155;'>Identificare opțională (ex. Cameră / Alias)</label>" +
        "<input class='p48-id-input' id='p48-vname' type='text' maxlength='60' placeholder='Opțional — poți lăsa gol' value='" + escapeHtml(state.visitorName || "") + "' />" +
        "</div>"
      );
    }
    if (state.queueInfo && state.queueInfo.queued) {
      var secs = Number(state.queueInfo.estimatedWaitSeconds || 120);
      var waitText = secs < 60 ? ("~" + secs + " sec") : ("~" + Math.ceil(secs / 60) + " min");
      html.push(
        "<div class='p48-queue-banner'>" +
        "În coada de așteptare (poziția #" + escapeHtml(state.queueInfo.queuePosition || 1) + ") · Timp estimat: <strong>" + escapeHtml(waitText) + "</strong>" +
        "</div>"
      );
    }
    if (state.isOffline && !state.conversationId) {
      html.push(
        "<div class='p48-faq'>" +
        "<div class='p48-faq-title'>Momentan nu sunt agenți online — lasă un tichet offline</div>" +
        "<form id='p48-offline-form' style='display:flex;flex-direction:column;gap:6px;'>" +
        "<input class='p48-id-input' id='p48-off-email' type='email' required placeholder='Emailul tău (pentru confirmare și răspuns)' />" +
        "<textarea class='p48-id-input' id='p48-off-msg' rows='3' required maxlength='4000' placeholder='Descrie problema ta...'></textarea>" +
        "<button class='p48-send' type='submit' style='padding:8px 10px;'>Trimite tichet offline</button>" +
        "</form></div>"
      );
    }
    if (state.offlineSubmitted) {
      html.push("<div class='p48-queue-banner'>Tichet offline înregistrat! Am trimis confirmarea și vei primi răspunsul pe email.</div>");
    }
    if (state.cannedResponses.length > 0) {
      html.push("<div class='p48-faq'><div class='p48-faq-title'>Întrebări frecvente / Categorii rapide</div>");
      for (var i = 0; i < state.cannedResponses.length; i++) {
        var c = state.cannedResponses[i];
        html.push(
          "<button type='button' class='p48-faq-btn' data-idx='" + i + "'>" +
          "<strong>" + escapeHtml(c.category) + ":</strong> " + escapeHtml(c.title) +
          "</button>"
        );
      }
      html.push("</div>");
    }
    for (var k = 0; k < state.messages.length; k++) {
      var msg = state.messages[k];
      var cls = msg.senderType === "visitor" ? "visitor" : "agent";
      html.push(
        "<div class='p48-msg " + cls + "'>" +
        "<div>" + escapeHtml(msg.body) + "</div>" +
        "<div class='p48-meta'>" + escapeHtml(msg.senderName || "") + " · " + formatTime(msg.createdAt) + "</div>" +
        "</div>"
      );
    }
    messagesEl.innerHTML = html.join("");
    messagesEl.scrollTop = messagesEl.scrollHeight;

    var vnameEl = shadow.getElementById("p48-vname");
    if (vnameEl) {
      vnameEl.addEventListener("input", function (ev) {
        state.visitorName = ev.target.value;
      });
    }

    var offForm = shadow.getElementById("p48-offline-form");
    if (offForm) {
      offForm.addEventListener("submit", async function (ev) {
        ev.preventDefault();
        var offEmail = shadow.getElementById("p48-off-email").value.trim();
        var offMsg = shadow.getElementById("p48-off-msg").value.trim();
        if (!offEmail || !offMsg) return;
        try {
          var ticketRes = await apiFetch("/api/widget/offline-tickets", {
            method: "POST",
            body: JSON.stringify({
              visitorToken: state.visitorToken || undefined,
              visitorName: state.visitorName ? String(state.visitorName).trim() : undefined,
              email: offEmail,
              pageUrl: window.location.href,
              message: offMsg,
              clientMsgId: makeId()
            })
          });
          state.visitorToken = ticketRes.visitorToken;
          state.conversationId = ticketRes.conversation.id;
          state.offlineSubmitted = true;
          saveSession();
          if (ticketRes.message) mergeMessages([ticketRes.message]);
        } catch (err) {
          setStatus(false, err && err.message ? err.message : "Eroare trimitere tichet");
        }
      });
    }

    var faqBtns = messagesEl.querySelectorAll(".p48-faq-btn");
    for (var b = 0; b < faqBtns.length; b++) {
      faqBtns[b].addEventListener("click", function (ev) {
        var idx = Number(ev.currentTarget.getAttribute("data-idx"));
        var item = state.cannedResponses[idx];
        if (!item) return;
        void sendMessage(item.quickPrompt, item.category);
      });
    }
  }

  async function apiFetch(path, options) {
    var sep = path.indexOf("?") >= 0 ? "&" : "?";
    var url = apiOrigin + path + sep + "workspaceKey=" + encodeURIComponent(workspaceKey);
    var headers = Object.assign({ "Content-Type": "application/json", "X-Workspace-Key": workspaceKey }, (options && options.headers) || {});
    if (state.visitorToken) headers["X-Visitor-Token"] = state.visitorToken;
    var res = await fetch(url, Object.assign({}, options, { headers: headers }));
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
    return data;
  }

  async function bootstrap() {
    try {
      var data = await apiFetch("/api/widget/bootstrap", { method: "GET" });
      if (data.workspace && data.workspace.name) titleEl.textContent = data.workspace.name;
      if (Array.isArray(data.cannedResponses)) state.cannedResponses = data.cannedResponses;
      state.isOffline = Boolean(data.isOffline);
      renderMessages();
      setStatus(!state.isOffline, state.isOffline ? "Mod offline (tichet email)" : "Gata de conversație");
    } catch (_) {
      setStatus(false, "Conexiune indisponibilă");
    }
  }

  async function restoreConversation() {
    if (!state.conversationId || !state.visitorToken) return;
    try {
      var data = await apiFetch("/api/widget/conversations/" + encodeURIComponent(state.conversationId) + "/messages", { method: "GET" });
      if (Array.isArray(data.messages)) mergeMessages(data.messages);
      connectWs();
    } catch (_) {
      state.conversationId = "";
      state.lastSeq = 0;
      saveSession();
    }
  }

  function connectWs() {
    if (!state.conversationId || !state.visitorToken) return;
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) return;

    var wsUrl = wsOrigin + "/ws?role=visitor&workspaceKey=" + encodeURIComponent(workspaceKey) +
      "&visitorToken=" + encodeURIComponent(state.visitorToken) +
      "&conversationId=" + encodeURIComponent(state.conversationId);

    try {
      var ws = new WebSocket(wsUrl);
      state.ws = ws;
      ws.onopen = function () {
        state.wsConnected = true;
        state.reconnectAttempts = 0;
        setStatus(true, "Conectat în timp real");
        ws.send(JSON.stringify({ type: "chat:sync", payload: { afterSeq: state.lastSeq } }));
      };
      ws.onmessage = function (ev) {
        var frame;
        try { frame = JSON.parse(ev.data); } catch (_) { return; }
        if (frame.type === "chat:sync" && frame.payload && Array.isArray(frame.payload.messages)) {
          mergeMessages(frame.payload.messages);
        } else if (frame.type === "message:ack" && frame.payload && frame.payload.message) {
          mergeMessages([frame.payload.message]);
        } else if (frame.type === "message:new" && frame.payload && frame.payload.message) {
          var m = frame.payload.message;
          if (m.senderType === "agent") {
            state.queueInfo = null;
          }
          if (!state.open && m.senderType === "agent") {
            state.unreadCount += 1;
            updateBadge();
          }
          mergeMessages([m]);
        }
      };
      ws.onclose = function () {
        state.wsConnected = false;
        state.ws = null;
        setStatus(false, "Reconectare...");
        var delay = Math.min(15000, 1000 * Math.pow(2, state.reconnectAttempts++));
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = setTimeout(connectWs, delay);
      };
    } catch (_) {
      setStatus(false, "Mod REST");
    }
  }

  async function sendMessage(text, category) {
    var body = String(text || "").trim();
    if (!body || state.sending) return;
    var clientMsgId = makeId();
    state.sending = true;
    sendBtn.disabled = true;

    try {
      if (!state.conversationId) {
        var created = await apiFetch("/api/widget/conversations", {
          method: "POST",
          body: JSON.stringify({
            visitorToken: state.visitorToken || undefined,
            visitorName: state.visitorName ? String(state.visitorName).trim() : undefined,
            category: category || undefined,
            pageUrl: window.location.href,
            initialMessage: body,
            clientMsgId: clientMsgId
          })
        });
        state.visitorToken = created.visitorToken;
        state.conversationId = created.conversation.id;
        state.queueInfo = created.routing || null;
        saveSession();
        mergeMessages(created.messages || []);
        connectWs();
        return;
      }

      if (state.ws && state.ws.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({ type: "chat:send", payload: { body: body, clientMsgId: clientMsgId } }));
      } else {
        var sent = await apiFetch("/api/widget/conversations/" + encodeURIComponent(state.conversationId) + "/messages", {
          method: "POST",
          body: JSON.stringify({ visitorToken: state.visitorToken, body: body, clientMsgId: clientMsgId })
        });
        if (sent.message) mergeMessages([sent.message]);
      }
    } finally {
      state.sending = false;
      sendBtn.disabled = false;
    }
  }

  launcher.addEventListener("click", function () {
    state.open = !state.open;
    panel.classList.toggle("open", state.open);
    if (state.open) {
      state.unreadCount = 0;
      updateBadge();
      inputEl.focus();
    }
  });

  closeBtn.addEventListener("click", function () {
    state.open = false;
    panel.classList.remove("open");
  });

  if (histBtn) {
    histBtn.addEventListener("click", async function () {
      state.showHistory = !state.showHistory;
      if (state.showHistory && state.visitorToken) {
        try {
          var data = await apiFetch("/api/widget/history", { method: "GET" });
          state.history = Array.isArray(data.conversations) ? data.conversations : [];
        } catch (_) {
          state.history = [];
        }
      }
      renderMessages();
    });
  }

  composer.addEventListener("submit", function (e) {
    e.preventDefault();
    var val = inputEl.value.trim();
    if (!val) return;
    inputEl.value = "";
    void sendMessage(val);
  });

  loadSession();
  document.body.appendChild(host);
  void bootstrap().then(restoreConversation);
})();
`;
}
