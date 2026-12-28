(function () {
  const cfg = window.NOCA_CONSOLE || {};
  const apiBase = String(cfg.apiBase || "").replace(/\/$/, "");
  const token = cfg.token || "";
  const POLL_MS = 3000;
  const SHOT_MS = 6000;

  const $ = (id) => document.getElementById(id);
  const queryEl = $("query");
  const healthEl = $("health");
  const statusLine = $("status-line");
  const jobIdEl = $("job-id");
  const resultEl = $("result");
  const resultEmpty = $("result-empty");
  const approvals = $("approvals");
  const approvalList = $("approval-list");
  const shotImg = $("shot-img");
  const shotError = $("shot-error");
  const watchEl = $("watch");
  const recentEl = $("recent");
  const recentEmpty = $("recent-empty");

  let currentId = "";
  let pollTimer = null;
  let shotTimer = null;
  const recent = loadRecent();

  function loadRecent() {
    try {
      const raw = localStorage.getItem("noca-recent");
      const parsed = JSON.parse(raw || "[]");
      return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
    } catch {
      return [];
    }
  }

  function saveRecent() {
    localStorage.setItem("noca-recent", JSON.stringify(recent.slice(0, 12)));
  }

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

  function setBusy(busy) {
    $("start").disabled = busy;
    $("stop").disabled = !currentId;
    queryEl.readOnly = busy;
  }

  function stopPoll() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function stopShotLoop() {
    if (shotTimer) {
      clearTimeout(shotTimer);
      shotTimer = null;
    }
  }

  async function ping() {
    try {
      const data = await api("/api/health");
      healthEl.textContent = data.noca
        ? "Operator reachable · " + (data.target || "vm")
        : "API up, noca CLI missing";
      healthEl.className = "health " + (data.ok && data.noca ? "ok" : "bad");
    } catch (err) {
      healthEl.textContent = "Cannot reach mini PC API (" + err.message + ")";
      healthEl.className = "health bad";
    }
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

  function showApprovals(pending) {
    if (!pending || !pending.length) {
      approvals.hidden = true;
      approvalList.innerHTML = "";
      return;
    }
    approvals.hidden = false;
    approvalList.innerHTML = "";
    pending.forEach((req) => {
      if (!req || !req.id) return;
      const wrap = document.createElement("div");
      wrap.className = "row";
      const p = document.createElement("p");
      p.textContent = req.question || "Approve tool calls";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Approve";
      btn.addEventListener("click", () => respond(req.id, "approve"));
      wrap.appendChild(p);
      wrap.appendChild(btn);
      approvalList.appendChild(wrap);
    });
  }

  function remember(id, query, status, answer) {
    const row = {
      id,
      query: (query || "").slice(0, 160),
      status: status || "",
      answer: (answer || "").slice(0, 240),
      at: Date.now(),
    };
    const idx = recent.findIndex((item) => item.id === id);
    if (idx >= 0) recent.splice(idx, 1);
    recent.unshift(row);
    saveRecent();
    renderRecent();
  }

  function renderRecent() {
    recentEl.innerHTML = "";
    if (!recent.length) {
      recentEmpty.hidden = false;
      return;
    }
    recentEmpty.hidden = true;
    recent.forEach((item) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ghost recent-item";
      const title = document.createElement("strong");
      title.textContent = item.id;
      const q = document.createElement("span");
      q.textContent = item.query || item.status || "";
      btn.appendChild(title);
      btn.appendChild(q);
      btn.addEventListener("click", () => {
        currentId = item.id;
        jobIdEl.hidden = false;
        jobIdEl.textContent = "Job " + item.id;
        if (item.query) queryEl.value = item.query;
        showAnswer(item.answer || "");
        statusLine.textContent = item.status || "Loading…";
        statusLine.className = "status";
        setBusy(false);
        pollOnce();
      });
      li.appendChild(btn);
      recentEl.appendChild(li);
    });
  }

  function applySnapshot(snap) {
    const compact = snap.compact || {};
    const status = compact.status || compact.state || (snap.done ? "done" : "running");
    const calls = compact.used_requests != null ? compact.used_requests + " model calls" : null;
    statusLine.textContent = [status, calls].filter(Boolean).join(" · ");
    statusLine.className = "status";
    jobIdEl.hidden = false;
    jobIdEl.textContent = "Job " + (snap.task_id || currentId);
    showApprovals(compact.pending);
    if (snap.answer) showAnswer(snap.answer);
    remember(snap.task_id || currentId, compact.query || queryEl.value, status, snap.answer || "");
    return Boolean(snap.done);
  }

  async function pollOnce() {
    if (!currentId) return;
    try {
      const snap = await api("/api/tasks/" + encodeURIComponent(currentId));
      const done = applySnapshot(snap);
      if (done) {
        stopPoll();
        setBusy(false);
        if (watchEl.checked) screenshot();
        return;
      }
      pollTimer = setTimeout(pollOnce, POLL_MS);
    } catch (err) {
      statusLine.textContent = err.message;
      statusLine.className = "status";
      pollTimer = setTimeout(pollOnce, POLL_MS * 2);
    }
  }

  async function start() {
    if ($("start").disabled) return;
    const query = queryEl.value.trim();
    if (!query) {
      statusLine.textContent = "Type a command first.";
      statusLine.className = "status";
      queryEl.focus();
      return;
    }
    stopPoll();
    showAnswer("");
    resultEmpty.hidden = false;
    resultEmpty.textContent = "Working on the VM desktop…";
    setBusy(true);
    try {
      const data = await api("/api/tasks", {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({ query, approve_tools: true }),
      });
      currentId = data.task_id;
      statusLine.textContent = data.ok ? "Sent. Waiting for the agent…" : data.stderr || "Start failed";
      statusLine.className = "status";
      jobIdEl.hidden = false;
      jobIdEl.textContent = "Job " + currentId;
      remember(currentId, query, data.ok ? "running" : "failed", "");
      if (!data.ok) {
        setBusy(false);
        return;
      }
      $("stop").disabled = false;
      if (watchEl.checked) screenshotLoop();
      pollOnce();
    } catch (err) {
      statusLine.textContent = err.message;
      statusLine.className = "status";
      setBusy(false);
    }
  }

  async function stop() {
    if (!currentId) return;
    try {
      await api("/api/tasks/" + encodeURIComponent(currentId) + "/stop", {
        method: "POST",
        headers: headers(true),
        body: "{}",
      });
      await pollOnce();
      stopPoll();
      setBusy(false);
    } catch (err) {
      statusLine.textContent = err.message;
    }
  }

  async function respond(requestId, decision) {
    if (!currentId) return;
    try {
      await api("/api/tasks/" + encodeURIComponent(currentId) + "/respond", {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({ request_id: requestId, decision }),
      });
      pollOnce();
    } catch (err) {
      statusLine.textContent = err.message;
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

  $("start").addEventListener("click", start);
  $("stop").addEventListener("click", stop);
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

  renderRecent();
  ping();
  setInterval(ping, 20000);
})();
