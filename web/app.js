(function () {
  const cfg = window.NOCA_CONSOLE || {};
  const apiBase = String(cfg.apiBase || "").replace(/\/$/, "");
  const token = cfg.token || "";

  const $ = (id) => document.getElementById(id);
  const taskIdEl = $("task-id");
  const queryEl = $("query");
  const approveEl = $("approve-tools");
  const healthEl = $("health");
  const statusLine = $("status-line");
  const statusJson = $("status-json");
  const resultEl = $("result");
  const resultEmpty = $("result-empty");
  const approvals = $("approvals");
  const approvalList = $("approval-list");
  const shotImg = $("shot-img");
  const shotError = $("shot-error");

  function newId() {
    const t = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return (
      "job-" +
      t.getFullYear() +
      pad(t.getMonth() + 1) +
      pad(t.getDate()) +
      "-" +
      pad(t.getHours()) +
      pad(t.getMinutes()) +
      pad(t.getSeconds())
    );
  }

  taskIdEl.value = newId();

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

  function showStatus(compact) {
    if (!compact) {
      statusLine.textContent = "No task yet.";
      statusLine.className = "status empty";
      statusJson.hidden = true;
      approvals.hidden = true;
      return;
    }
    const bits = [
      compact.status || compact.state,
      compact.used_requests != null ? compact.used_requests + " model calls" : null,
      compact.conclusion,
    ].filter(Boolean);
    statusLine.textContent = bits.join(" · ");
    statusLine.className = "status";
    statusJson.hidden = false;
    statusJson.textContent = JSON.stringify(compact, null, 2);
    const pending = compact.pending || [];
    if (!pending.length) {
      approvals.hidden = true;
      approvalList.innerHTML = "";
      return;
    }
    approvals.hidden = false;
    approvalList.innerHTML = "";
    pending.forEach((req) => {
      const wrap = document.createElement("div");
      wrap.className = "row";
      const p = document.createElement("p");
      p.textContent =
        (req.id || "") +
        " — " +
        (req.question || "Approve tool calls") +
        (req.approvals && req.approvals[0]
          ? " (" +
            JSON.stringify(req.approvals[0].args || req.approvals[0]).slice(0, 160) +
            ")"
          : "");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Approve";
      btn.addEventListener("click", () => respond(req.id, "approve"));
      wrap.appendChild(p);
      wrap.appendChild(btn);
      approvalList.appendChild(wrap);
    });
  }

  async function refresh() {
    const id = taskIdEl.value.trim();
    if (!id) return;
    try {
      const data = await api("/api/tasks/" + encodeURIComponent(id) + "/status");
      showStatus(data.compact || data.task);
      if (data.compact && (data.compact.status === "completed" || data.compact.state === "succeeded")) {
        await loadResult(id);
      }
    } catch (err) {
      statusLine.textContent = err.message;
      statusLine.className = "status";
    }
  }

  async function loadResult(id) {
    try {
      const data = await api("/api/tasks/" + encodeURIComponent(id) + "/result");
      resultEmpty.hidden = true;
      resultEl.hidden = false;
      resultEl.textContent = JSON.stringify(data.data || data, null, 2);
    } catch (err) {
      resultEmpty.hidden = false;
      resultEl.hidden = true;
      resultEmpty.textContent = err.message;
    }
  }

  async function start() {
    const task_id = taskIdEl.value.trim();
    const query = queryEl.value.trim();
    $("start").disabled = true;
    try {
      const data = await api("/api/tasks", {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({
          task_id,
          query,
          approve_tools: approveEl.checked,
        }),
      });
      statusLine.textContent = data.ok ? "Started " + task_id : data.stderr || "Start failed";
      statusLine.className = "status";
      await refresh();
    } catch (err) {
      statusLine.textContent = err.message;
      statusLine.className = "status";
    } finally {
      $("start").disabled = false;
    }
  }

  async function stop() {
    const id = taskIdEl.value.trim();
    try {
      await api("/api/tasks/" + encodeURIComponent(id) + "/stop", {
        method: "POST",
        headers: headers(true),
        body: "{}",
      });
      await refresh();
    } catch (err) {
      statusLine.textContent = err.message;
    }
  }

  async function respond(requestId, decision) {
    const id = taskIdEl.value.trim();
    try {
      await api("/api/tasks/" + encodeURIComponent(id) + "/respond", {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({ request_id: requestId, decision }),
      });
      await refresh();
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

  $("start").addEventListener("click", start);
  $("stop").addEventListener("click", stop);
  $("refresh").addEventListener("click", refresh);
  $("shot").addEventListener("click", screenshot);

  ping();
})();
