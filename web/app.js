(function () {
  const cfg = window.NOCA_CONSOLE || {};
  const apiBase = String(cfg.apiBase || "").replace(/\/$/, "");
  const token = cfg.token || "";
  const POLL_MS = 3000;
  const SHOT_MS = 6000;
  const OPEN = new Set(["starting", "running", "needs_you", "paused", "interrupted"]);

  const $ = (id) => document.getElementById(id);
  const queryEl = $("query");
  const healthEl = $("health");
  const resultEl = $("result");
  const resultEmpty = $("result-empty");
  const shotImg = $("shot-img");
  const shotError = $("shot-error");
  const watchEl = $("watch");
  const askFirstEl = $("ask-first");
  const openList = $("open-list");
  const openEmpty = $("open-empty");
  const recentList = $("recent-list");
  const recentEmpty = $("recent-empty");
  const boardMeta = $("board-meta");

  let currentId = "";
  let boardTimer = null;
  let shotTimer = null;
  let sending = false;

  function headers(json) {
    const h = {};
    if (json) h["Content-Type"] = "application/json";
    if (token) {
      h.Authorization = "Bearer " + token;
      h["X-Noca-Token"] = token;
    }
    return h;
  }

  async function api(path, opts) {
    const res = await fetch(apiBase + path, opts);
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text || res.statusText };
    }
    if (!res.ok) {
      throw new Error(data.error || data.stderr || res.statusText);
    }
    return data;
  }

  function post(path, body) {
    return api(path, {
      method: "POST",
      headers: headers(true),
      body: JSON.stringify(body || {}),
    });
  }

  function showAnswer(text) {
    const trimmed = (text || "").trim();
    if (!trimmed) {
      resultEmpty.hidden = false;
      resultEl.hidden = true;
      resultEl.textContent = "";
      return;
    }
    resultEmpty.hidden = true;
    resultEl.hidden = false;
    resultEl.textContent = trimmed;
  }

  function approvalSummary(req) {
    if (!req) return "Needs a decision";
    const bits = [];
    if (req.question) bits.push(req.question);
    const first = Array.isArray(req.approvals) ? req.approvals[0] : null;
    if (first && typeof first === "object") {
      const name = first.name || first.tool || first.function || first.kind;
      const args = first.args || first.arguments || first;
      bits.push((name ? name + " " : "") + JSON.stringify(args).slice(0, 180));
    } else if (typeof first === "string") {
      bits.push(first);
    }
    return bits.join(" — ") || "Approve tool calls";
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function actionBtn(label, cls, fn) {
    const btn = el("button", cls || "ghost", label);
    btn.type = "button";
    btn.addEventListener("click", fn);
    return btn;
  }

  function renderTask(task, opts) {
    const card = el("article", "task phase-" + (task.phase || "unknown"));
    const head = el("div", "task-head");
    const badge = el("span", "badge", task.label || task.phase || "unknown");
    const id = el("strong", "task-id", task.task_id || "");
    head.appendChild(badge);
    head.appendChild(id);
    if (task.used_requests != null) {
      head.appendChild(el("span", "hint", task.used_requests + " model calls"));
    }
    card.appendChild(head);
    if (task.query) card.appendChild(el("p", "task-query", task.query));
    if (task.error) card.appendChild(el("p", "error", String(task.error)));

    const pending = task.pending || [];
    pending.forEach((req) => {
      if (!req || !req.id) return;
      const box = el("div", "pending");
      box.appendChild(el("p", "", approvalSummary(req)));
      const row = el("div", "row");
      const hasTools = Array.isArray(req.approvals) && req.approvals.length;
      if (hasTools || !req.question) {
        row.appendChild(actionBtn("Approve", "", () => respond(task.task_id, req.id, "approve")));
        row.appendChild(actionBtn("Deny", "ghost", () => respond(task.task_id, req.id, "deny")));
      }
      if (req.question && !hasTools) {
        const input = document.createElement("input");
        input.type = "text";
        input.placeholder = "Reply to the agent";
        input.setAttribute("aria-label", "Reply");
        row.appendChild(input);
        row.appendChild(
          actionBtn("Reply", "", () => respond(task.task_id, req.id, "", input.value.trim()))
        );
      }
      box.appendChild(row);
      card.appendChild(box);
    });

    const actions = task.actions || [];
    const row = el("div", "row");
    if (actions.includes("pause")) {
      row.appendChild(actionBtn("Pause", "ghost", () => control(task.task_id, "pause")));
    }
    if (actions.includes("resume")) {
      row.appendChild(actionBtn("Resume", "", () => control(task.task_id, "resume")));
    }
    if (actions.includes("stop")) {
      row.appendChild(actionBtn("Cancel", "ghost danger", () => control(task.task_id, "stop")));
    }
    if (opts && opts.finished) {
      row.appendChild(
        actionBtn("Show answer", "ghost", async () => {
          currentId = task.task_id;
          await loadAnswer(task.task_id, task.answer);
        })
      );
    }
    if (row.childNodes.length) card.appendChild(row);
    return card;
  }

  function renderBoard(payload) {
    const open = payload.open || (payload.tasks || []).filter((t) => OPEN.has(t.phase));
    const finished = (payload.tasks || []).filter((t) => !OPEN.has(t.phase)).slice(0, 10);
    boardMeta.textContent = open.length
      ? open.length + " open on the sandbox"
      : "Idle";
    openList.innerHTML = "";
    if (!open.length) {
      openEmpty.hidden = false;
    } else {
      openEmpty.hidden = true;
      open.forEach((task) => openList.appendChild(renderTask(task, {})));
    }
    recentList.innerHTML = "";
    if (!finished.length) {
      recentEmpty.hidden = false;
    } else {
      recentEmpty.hidden = true;
      finished.forEach((task) => recentList.appendChild(renderTask(task, { finished: true })));
    }
    const selected = open.find((t) => t.task_id === currentId) || open[0];
    if (selected && selected.answer) showAnswer(selected.answer);
    if (selected) currentId = selected.task_id;
    $("start").disabled = sending || open.length > 0;
  }

  async function refreshBoard() {
    try {
      const data = await api("/api/tasks");
      renderBoard(data);
    } catch (err) {
      boardMeta.textContent = err.message;
    }
  }

  function loopBoard() {
    if (boardTimer) clearTimeout(boardTimer);
    boardTimer = setTimeout(async () => {
      await refreshBoard();
      loopBoard();
    }, POLL_MS);
  }

  async function ping() {
    try {
      const data = await api("/api/health");
      healthEl.textContent = data.noca
        ? "bdastrup-mini.lan · " + (data.target || "vm")
        : "API up, noca CLI missing";
      healthEl.className = "health " + (data.ok && data.noca ? "ok" : "bad");
    } catch (err) {
      healthEl.textContent = "Cannot reach bdastrup-mini.lan (" + err.message + ")";
      healthEl.className = "health bad";
    }
  }

  async function loadAnswer(id, known) {
    if (known) {
      showAnswer(known);
      return;
    }
    try {
      const snap = await api("/api/tasks/" + encodeURIComponent(id));
      showAnswer(snap.answer || (snap.compact && snap.compact.answer) || "");
    } catch (err) {
      showAnswer(err.message);
    }
  }

  async function start() {
    if ($("start").disabled) return;
    const query = queryEl.value.trim();
    if (!query) {
      boardMeta.textContent = "Type a command first.";
      queryEl.focus();
      return;
    }
    sending = true;
    $("start").disabled = true;
    showAnswer("");
    resultEmpty.hidden = false;
    resultEmpty.textContent = "Working on the VM desktop…";
    try {
      const data = await post("/api/tasks", {
        query,
        approve_tools: !askFirstEl.checked,
      });
      currentId = data.task_id;
      if (!data.ok) {
        resultEmpty.textContent = data.stderr || "Start failed";
      }
      if (watchEl.checked) screenshotLoop();
      await refreshBoard();
    } catch (err) {
      resultEmpty.textContent = err.message;
    } finally {
      sending = false;
      $("start").disabled = false;
    }
  }

  async function control(taskId, action) {
    try {
      await post("/api/tasks/" + encodeURIComponent(taskId) + "/" + action, {});
      if (action === "stop") currentId = taskId;
      await refreshBoard();
    } catch (err) {
      boardMeta.textContent = err.message;
    }
  }

  async function respond(taskId, requestId, decision, message) {
    try {
      const body = { request_id: requestId };
      if (message) body.message = message;
      else body.decision = decision;
      await post("/api/tasks/" + encodeURIComponent(taskId) + "/respond", body);
      await refreshBoard();
    } catch (err) {
      boardMeta.textContent = err.message;
    }
  }

  async function screenshot() {
    shotError.hidden = true;
    try {
      const res = await fetch(apiBase + "/api/screenshot", { headers: headers(false) });
      if (!res.ok) {
        const t = await res.text();
        throw new Error(t.slice(0, 200) || res.statusText);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      if (shotImg.dataset.url) URL.revokeObjectURL(shotImg.dataset.url);
      shotImg.dataset.url = url;
      shotImg.src = url;
      shotImg.hidden = false;
    } catch (err) {
      shotError.hidden = false;
      shotError.textContent = err.message;
    }
  }

  function stopShotLoop() {
    if (shotTimer) {
      clearInterval(shotTimer);
      shotTimer = null;
    }
  }

  function screenshotLoop() {
    stopShotLoop();
    screenshot();
    shotTimer = setInterval(() => {
      if (!watchEl.checked) {
        stopShotLoop();
        return;
      }
      screenshot();
    }, SHOT_MS);
  }

  function showVnc(data) {
    const wrap = $("vnc-wrap");
    const code = $("vnc-password");
    const hint = $("vnc-hint");
    const linkWrap = $("live-link-wrap");
    const link = $("live-link");
    const status = $("live-status");
    if (data.vnc_password) {
      wrap.hidden = false;
      code.textContent = data.vnc_password;
      hint.textContent = data.hint || "VNC password, not the Linux login.";
    } else {
      wrap.hidden = false;
      code.textContent = "(unavailable)";
      hint.textContent = "Could not read VNC_PASSWORD from the mini PC.";
    }
    if (data.url) {
      linkWrap.hidden = false;
      link.href = data.url;
      link.textContent = data.url;
    }
    status.hidden = false;
    status.textContent = data.listening
      ? "Tunnel is up on bdastrup-mini.lan:" + (data.port || "33609")
      : data.error || "Tunnel did not start.";
  }

  async function liveView() {
    const preview = window.open("about:blank", "noca-vnc");
    $("shot-error").hidden = true;
    try {
      const data = await post("/api/desktop/live", {});
      showVnc(data);
      if (data.url && preview && !preview.closed) {
        preview.location.replace(data.url);
      } else if (data.url) {
        window.open(data.url, "noca-vnc", "noopener");
      }
    } catch (err) {
      if (preview && !preview.closed) preview.close();
      $("shot-error").hidden = false;
      $("shot-error").textContent = err.message;
    }
  }

  $("start").addEventListener("click", start);
  $("live").addEventListener("click", liveView);
  $("shot").addEventListener("click", screenshot);
  watchEl.addEventListener("change", () => {
    if (watchEl.checked) screenshotLoop();
    else stopShotLoop();
  });
  queryEl.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
      ev.preventDefault();
      start();
    }
  });

  ping();
  refreshBoard().then(loopBoard);
  setInterval(ping, 20000);
})();
