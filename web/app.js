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
  let expandedId = "";
  let lastFp = "";
  let lastPayload = null;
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
      throw new Error(friendlyError(data.error || data.stderr || res.statusText));
    }
    return data;
  }

  function friendlyError(msg) {
    const text = String(msg || "").replace(/^Error:\s*/i, "");
    const low = text.toLowerCase();
    if (low.indexOf("terminal_task") >= 0) {
      return "This job already ended. Send a new command (it needs a new id).";
    }
    if (low.indexOf("runner_active") >= 0) {
      return "That job is already running.";
    }
    if (low.indexOf("stale_revision") >= 0) {
      return "The job changed. Expand it again and pick once.";
    }
    return text;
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

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function actionBtn(label, cls, fn) {
    const btn = el("button", cls || "ghost", label);
    btn.type = "button";
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      fn();
    });
    return btn;
  }

  function optionsFor(req) {
    if (req.options && req.options.length) return req.options;
    if (req.approvals && req.approvals.length) {
      return [
        { label: "Approve", decision: "approve" },
        { label: "Deny", decision: "deny" },
      ];
    }
    const id = String(req.id || "");
    const title = String(req.title || req.question || "").toLowerCase();
    if (id.indexOf("recovery-") === 0 || title.indexOf("recovery") >= 0) {
      return [
        {
          label: "Nothing happened — continue",
          message:
            "The last action did not take effect. Continue the plan. Observe the current page first and do not repeat that action.",
        },
        {
          label: "Unsure — inspect then continue",
          message:
            "Unknown whether the last action took effect. Inspect the current page, then continue. Do not repeat the last action.",
        },
      ];
    }
    return [];
  }

  function fingerprint(open, finished) {
    return JSON.stringify({
      open: (open || []).map((t) => [
        t.task_id,
        t.phase,
        t.used_requests,
        (t.pending || []).map((p) => [p.id, p.title, (p.options || []).map((o) => o.label)]),
      ]),
      fin: (finished || []).map((t) => [t.task_id, t.phase]),
      expandedId,
    });
  }

  function typingInBoard() {
    const active = document.activeElement;
    if (!active) return false;
    return openList.contains(active) || recentList.contains(active);
  }

  function renderTask(task, opts) {
    const open = Boolean(opts && opts.open);
    const expanded = expandedId === task.task_id;
    const card = el("article", "task phase-" + (task.phase || "unknown") + (expanded ? " expanded" : ""));
    const head = el("button", "task-toggle");
    head.type = "button";
    const badge = el("span", "badge", task.label || task.phase || "unknown");
    const id = el("strong", "task-id", task.task_id || "");
    head.appendChild(badge);
    head.appendChild(id);
    if (task.used_requests != null) {
      head.appendChild(el("span", "hint", task.used_requests + " model calls"));
    }
    const pending = task.pending || [];
    if (open && pending.length && !expanded) {
      head.appendChild(el("span", "hint", pending[0].title || "Needs a choice"));
    }
    head.appendChild(el("span", "chevron", expanded ? "Hide" : "Expand"));
    head.addEventListener("click", () => {
      expandedId = expanded ? "" : task.task_id;
      currentId = task.task_id;
      lastFp = "";
      if (lastPayload) renderBoard(lastPayload);
      else refreshBoard();
    });
    card.appendChild(head);

    if (!expanded) return card;

    if (task.query) card.appendChild(el("p", "task-query", task.query));
    if (task.error) card.appendChild(el("p", "error", String(task.error)));

    pending.forEach((req) => {
      if (!req || !req.id) return;
      const box = el("div", "pending");
      if (req.title) box.appendChild(el("p", "pending-title", req.title));
      const row = el("div", "options");
      const options = optionsFor(req);
      if (!options.length) {
        box.appendChild(el("p", "hint", "No choices on this request. Cancel the task or wait."));
      }
      options.forEach((opt) => {
        if (!opt || !opt.label) return;
        const decision = opt.decision || "";
        const cls = decision === "deny" ? "ghost danger" : decision === "approve" ? "" : "ghost";
        row.appendChild(
          actionBtn(opt.label, cls, () =>
            respond(task.task_id, req.id, decision, opt.message || "")
          )
        );
      });
      box.appendChild(row);
      card.appendChild(box);
    });

    const row = el("div", "row");
    const actions = task.actions || [];
    if (actions.includes("pause")) {
      row.appendChild(actionBtn("Pause", "ghost", () => control(task.task_id, "pause")));
    }
    if (actions.includes("resume")) {
      row.appendChild(actionBtn("Resume", "", () => control(task.task_id, "resume")));
    }
    if (actions.includes("stop") || open) {
      row.appendChild(actionBtn("Cancel task", "ghost danger", () => control(task.task_id, "stop")));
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
    const fp = fingerprint(open, finished);
    if (fp === lastFp) return;
    if (typingInBoard()) return;
    lastFp = fp;
    boardMeta.textContent = open.length
      ? open.length + " open — expand one to choose"
      : "Idle";
    openList.innerHTML = "";
    if (!open.length) {
      openEmpty.hidden = false;
    } else {
      openEmpty.hidden = true;
      open.forEach((task) => openList.appendChild(renderTask(task, { open: true })));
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
      lastPayload = data;
      renderBoard(data);
    } catch (err) {
      boardMeta.textContent = friendlyError(err.message);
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
      boardMeta.textContent = friendlyError(err.message);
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
      boardMeta.textContent = friendlyError(err.message);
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
