(function () {
  const STATE_KEY = "session_hub_state_v1";
  const SYNC_KEY = "session_hub_sync_v1";
  const THEME_KEY = "session_hub_theme_v1";

  const TYPE_LABELS = {
    def:    { text: "Определение", cls: "badge-def" },
    thm:    { text: "Теорема", cls: "badge-thm" },
    prop:   { text: "Лемма / Предл. / След.", cls: "badge-prop" },
    props:  { text: "Свойства", cls: "badge-props" },
    ticket: { text: "Билет", cls: "badge-ticket" }
  };

  const PROB_META = {
    high:   { label: "🔥 Высокая вер.", cls: "badge-warn" },
    medium: { label: "⚡ Средняя вер.", cls: "badge-props" },
    low:    { label: "🧊 Реже", cls: "badge-page" }
  };

  const LEVEL_META = {
    0: { label: "Не оценено", colorCls: "", badge: "⚪ Не начато" },
    1: { label: "1 — Совсем не знаю", colorCls: "r-red", badge: "🔴 1/5 (Не знаю)" },
    2: { label: "2 — Плаваю / с ошибками", colorCls: "r-red", badge: "🔴 2/5 (Слабо)" },
    3: { label: "3 — Средне / повторить", colorCls: "r-yellow", badge: "🟡 3/5 (Средне)" },
    4: { label: "4 — Хорошо знаю", colorCls: "r-green", badge: "🟢 4/5 (Хорошо)" },
    5: { label: "5 — Идеально!", colorCls: "r-green", badge: "🟢 5/5 (Отлично)" }
  };

  function defaultState() {
    return {
      updatedAt: 0,
      statuses: {},        // key: `${subjectId}:${itemId}` -> 1 | 2 | 3 | 4 | 5
      bookmarks: {},       // key: `${subjectId}:${itemId}` -> true
      reviewedAt: {},      // key: `${subjectId}:${itemId}` -> timestamp ms
      notes: {},           // key: `${subjectId}:${itemId}` -> string
      subjectMeta: {},     // key: subjectId -> { name?, examDate?, note? }
      activity: {},        // key: "YYYY-MM-DD" -> integer actions count
      dailyGoal: 12,
      history: []          // [{ date, subjectId, score, total, pct, label }]
    };
  }

  let state = defaultState();
  let syncCfg = { profile: "" };
  let serverOnline = false;
  let subjectsCatalog = [];
  let loadedSubjects = {};
  let syncTimer = null;

  // UI view state
  let currentView = { page: "home", subjectId: null, tab: "ref" };
  let uiFilters = { search: "", module: "all", type: "all", prob: "all", status: "all", starredOnly: false, collapsed: false, hideProofs: false, hideCode: false };
  let summaryFilters = { search: "", module: "all", hidePoints: false };
  let checkFilters = { search: "", module: "all", ticket: "all", showAllAnswers: false, doneMap: {}, randomItem: null };
  let probFilters = { search: "", hideSolutions: false, hideCode: false };
  let fcState = { deck: [], idx: 0, revealed: false, hintShown: false, module: "all", type: "all", prob: "all", filter: "all", smartOrder: true };
  let quizState = { active: false, finished: false, paused: false, items: [], seconds: 600, timer: null, title: "", preset: "std", hideProofs: false, hideCode: false };
  let editingSubjectId = null;

  // ===== HELPERS =====
  function todayKey(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function daysUntil(dateStr) {
    if (!dateStr) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const [y, m, d] = dateStr.split("-").map(Number);
    if (!y || !m || !d) return null;
    const target = new Date(y, m - 1, d);
    return Math.round((target - today) / (1000 * 60 * 60 * 24));
  }

  function escapeHtml(s) {
    return String(s || "").replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2500);
  }

  function sample(arr, n) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy.slice(0, n);
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  // Migrate legacy string statuses ("hard", "review", "known") -> 1..5 seamlessly
  function normalizeLevel(val) {
    if (val === 1 || val === 2 || val === 3 || val === 4 || val === 5) return val;
    if (val === "1" || val === "2" || val === "3" || val === "4" || val === "5") return Number(val);
    if (val === "hard") return 1;
    if (val === "review") return 3;
    if (val === "known") return 5;
    return 0;
  }

  function sanitizeState(raw) {
    const merged = { ...defaultState(), ...(raw || {}) };
    const cleanStatuses = {};
    for (const [k, v] of Object.entries(merged.statuses || {})) {
      const lvl = normalizeLevel(v);
      if (lvl >= 1 && lvl <= 5) cleanStatuses[k] = lvl;
    }
    merged.statuses = cleanStatuses;
    merged.bookmarks = merged.bookmarks || {};
    merged.reviewedAt = merged.reviewedAt || {};
    merged.notes = merged.notes || {};
    merged.subjectMeta = merged.subjectMeta || {};
    merged.activity = merged.activity || {};
    merged.dailyGoal = Number(merged.dailyGoal) > 0 ? Number(merged.dailyGoal) : 12;
    merged.history = Array.isArray(merged.history) ? merged.history : [];
    return merged;
  }

  // ===== PERSISTENCE & SERVER SYNC =====
  function getProfileKey() {
    return (syncCfg.profile || "").trim() || "default";
  }

  function loadLocal() {
    try {
      const raw = JSON.parse(localStorage.getItem(STATE_KEY) || "null");
      if (raw && typeof raw === "object") state = sanitizeState(raw);
    } catch {}
    try {
      const s = JSON.parse(localStorage.getItem(SYNC_KEY) || "null");
      if (s && typeof s === "object") syncCfg = { profile: s.profile || "" };
    } catch {}
  }

  function saveLocal(triggerSync = true) {
    state.updatedAt = Date.now();
    try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch {}
    if (triggerSync) {
      clearTimeout(syncTimer);
      setSyncIndicator("busy", "Сохранение...");
      syncTimer = setTimeout(() => pushServer(true), 400);
    }
  }

  function logActivity(weight = 1) {
    const k = todayKey(0);
    state.activity[k] = (state.activity[k] || 0) + weight;
  }

  function itemKey(subjectId, itemId) { return `${subjectId}:${itemId}`; }
  function getLevel(subjectId, itemId) { return normalizeLevel(state.statuses[itemKey(subjectId, itemId)]); }

  function setLevel(subjectId, itemId, lvl, toggle = true) {
    const k = itemKey(subjectId, itemId);
    const num = normalizeLevel(lvl);
    if (toggle && state.statuses[k] === num) {
      delete state.statuses[k];
    } else if (num >= 1 && num <= 5) {
      state.statuses[k] = num;
      state.reviewedAt[k] = Date.now();
    }
    logActivity(1);
    saveLocal(true);
  }

  function isStarred(subjectId, itemId) { return !!state.bookmarks[itemKey(subjectId, itemId)]; }
  function toggleStar(subjectId, itemId) {
    const k = itemKey(subjectId, itemId);
    if (state.bookmarks[k]) delete state.bookmarks[k];
    else state.bookmarks[k] = true;
    saveLocal(true);
  }

  function getNote(subjectId, itemId) { return state.notes[itemKey(subjectId, itemId)] || ""; }
  function setNote(subjectId, itemId, text) {
    const k = itemKey(subjectId, itemId);
    if (!text.trim()) delete state.notes[k];
    else state.notes[k] = text;
    saveLocal(true);
  }

  function getSubjectEffective(sub) {
    const ov = state.subjectMeta[sub.id] || {};
    return {
      ...sub,
      name: ov.name || sub.name,
      examDate: ov.examDate !== undefined ? ov.examDate : (sub.examDate || ""),
      note: ov.note !== undefined ? ov.note : (sub.note || "")
    };
  }

  function calcStreak() {
    let streak = 0;
    for (let i = 0; i < 365; i++) {
      const k = todayKey(-i);
      if ((state.activity[k] || 0) > 0) streak++;
      else if (i === 0) continue;
      else break;
    }
    return streak;
  }

  function setSyncIndicator(status, label) {
    const dot = document.getElementById("syncDot");
    const lbl = document.getElementById("syncBtnLabel");
    if (dot) dot.className = "sync-dot" + (status ? " " + status : "");
    if (lbl && label) lbl.textContent = label;
  }

  async function pushServer(silent = false) {
    setSyncIndicator("busy", "Синк...");
    try {
      const res = await fetch("/api/progress", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-Sync-Key": getProfileKey()
        },
        body: JSON.stringify(state)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      serverOnline = true;
      setSyncIndicator("ok", "Синхронизировано");
      updateModalStatusText();
      if (!silent) showToast("☁️ Прогресс сохранён на сервере!");
      return true;
    } catch (e) {
      serverOnline = false;
      setSyncIndicator("", "Локально");
      updateModalStatusText("Сервер синхронизации недоступен (данные сохранены в браузере).");
      if (!silent) showToast("Сохранено локально (сервер недоступен)");
      return false;
    }
  }

  async function pullServer(silent = false, forceAdopt = false) {
    try {
      const res = await fetch("/api/progress", {
        headers: { "X-Sync-Key": getProfileKey() },
        cache: "no-store"
      });
      if (res.status === 404) {
        serverOnline = true;
        if (forceAdopt) {
          state = defaultState();
          localStorage.setItem(STATE_KEY, JSON.stringify(state));
          render();
        } else if ((state.updatedAt || 0) > 0) {
          await pushServer(true);
        }
        setSyncIndicator("ok", "Синхронизировано");
        updateModalStatusText();
        if (!silent) showToast("☁️ Профиль готов, синхронизация активна!");
        return true;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const remote = sanitizeState(await res.json());
      serverOnline = true;
      const remoteTs = remote.updatedAt || 0;
      const localTs = state.updatedAt || 0;

      if (forceAdopt || remoteTs > localTs) {
        state = remote;
        localStorage.setItem(STATE_KEY, JSON.stringify(state));
        if (!isUserTyping()) render();
        if (!silent) showToast("☁️ Прогресс обновлён с сервера!");
      } else if (localTs > remoteTs) {
        await pushServer(true);
      }
      setSyncIndicator("ok", "Синхронизировано");
      updateModalStatusText();
      return true;
    } catch (e) {
      serverOnline = false;
      setSyncIndicator("", "Локально");
      updateModalStatusText("Автосинк работает на сервере (сейчас открыта локальная копия).");
      if (!silent) showToast("Не удалось связаться с сервером синхронизации");
      return false;
    }
  }

  function isUserTyping() {
    const el = document.activeElement;
    return el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
  }

  function updateModalStatusText(errText) {
    const msg = document.getElementById("syncStatusMsg");
    if (!msg) return;
    if (errText) {
      msg.textContent = "ℹ️ " + errText;
      return;
    }
    const prof = getProfileKey() === "default" ? "Основной (по умолчанию)" : getProfileKey();
    msg.textContent = serverOnline
      ? `✅ Автосинхронизация включена • Профиль: ${prof}`
      : `⚪ Локальный режим • Профиль: ${prof}`;
  }

  // ===== DATA LOADING & STATS =====
  async function loadCatalog() {
    const res = await fetch("data/subjects.json");
    if (!res.ok) throw new Error("Не удалось загрузить data/subjects.json");
    subjectsCatalog = await res.json();
    await Promise.all(subjectsCatalog.map(async sub => {
      if (!sub.dataFile) return;
      try {
        const r = await fetch(sub.dataFile);
        if (r.ok) loadedSubjects[sub.id] = await r.json();
      } catch {}
    }));
  }

  function getSubjectStats(subjectId) {
    const data = loadedSubjects[subjectId];
    const items = (data && data.items) || [];
    let green = 0, yellow = 0, red = 0, unseen = 0, sumScore = 0, ratedCount = 0, starred = 0;
    const byLvl = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    items.forEach(it => {
      const lvl = getLevel(subjectId, it.id);
      byLvl[lvl]++;
      if (lvl >= 4) green++;
      else if (lvl === 3) yellow++;
      else if (lvl >= 1) red++;
      else unseen++;
      if (lvl > 0) { sumScore += lvl; ratedCount++; }
      if (isStarred(subjectId, it.id)) starred++;
    });
    const avg = ratedCount ? (sumScore / ratedCount).toFixed(1) : "—";
    return { total: items.length, green, yellow, red, unseen, avg, ratedCount, starred, byLvl };
  }

  function renderProofBlock(item) {
    if (!item.proofHtml) return "";
    const simpleBadge = item.proofSimple
      ? `<span class="proof-simple-badge">Простое доказательство — стоит присмотреться и выучить</span>`
      : "";
    return `
      <details class="proof-details">
        <summary class="proof-summary">
          <span>Доказательство</span>
          ${simpleBadge}
        </summary>
        <div class="proof-body">${item.proofHtml}</div>
      </details>`;
  }

  function renderItemAnswer(item, opts = {}) {
    if (item.answerFormat === "markdown" && item.answerMd) {
      return window.SessionMarkdown.renderMarkdown(item.answerMd, {
        collapsibleProofs: true,
        hideProofs: !!opts.hideProofs,
        hideCode: !!opts.hideCode
      });
    }
    const base = item.answerHtml || "";
    const proof = opts.hideProofs ? "" : renderProofBlock(item);
    return base + proof;
  }

  // ===== URL HASH ROUTING =====
  function syncHash() {
    const target = currentView.page === "subject" && currentView.subjectId
      ? `#${currentView.subjectId}/${currentView.tab}`
      : "#home";
    if (location.hash !== target) {
      history.replaceState(null, "", target);
    }
  }

  function applyHashRoute() {
    const raw = (location.hash || "").replace(/^#/, "");
    if (!raw || raw === "home") {
      currentView = { page: "home", subjectId: null, tab: "ref" };
      document.getElementById("navHomeBtn").style.display = "none";
      document.getElementById("topbarSubtitle").textContent = "Подготовка к сессии • 1 курс ПИ";
      return;
    }
    const [subId, tab] = raw.split("/");
    if (loadedSubjects[subId] && (loadedSubjects[subId].items || []).length > 0) {
      const validTabs = ["ref", "summary", "check", "problems", "cards", "quiz", "stats", "fixes"];
      currentView = { page: "subject", subjectId: subId, tab: validTabs.includes(tab) ? tab : "ref" };
      document.getElementById("navHomeBtn").style.display = "";
      const sub = subjectsCatalog.find(s => s.id === subId);
      if (sub) document.getElementById("topbarSubtitle").textContent = getSubjectEffective(sub).name;
    }
  }

  function goHome() {
    clearInterval(quizState.timer);
    quizState.active = false;
    currentView = { page: "home", subjectId: null, tab: "ref" };
    document.getElementById("navHomeBtn").style.display = "none";
    document.getElementById("topbarSubtitle").textContent = "Подготовка к сессии • 1 курс ПИ";
    syncHash();
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openSubject(subjectId, tab = "ref") {
    const sub = subjectsCatalog.find(s => s.id === subjectId);
    if (!sub || !loadedSubjects[subjectId]) return;
    clearInterval(quizState.timer);
    quizState.active = false;
    currentView = { page: "subject", subjectId, tab };
    uiFilters = { search: "", module: "all", type: "all", prob: "all", status: "all", starredOnly: false, collapsed: false, hideProofs: false, hideCode: false };
    probFilters = { search: "", hideSolutions: false, hideCode: false };
    fcState = { deck: [], idx: 0, revealed: false, hintShown: false, module: "all", type: "all", prob: "all", filter: "all", smartOrder: true };
    document.getElementById("navHomeBtn").style.display = "";
    document.getElementById("topbarSubtitle").textContent = getSubjectEffective(sub).name;
    syncHash();
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function render() {
    const root = document.getElementById("appRoot");
    if (currentView.page === "home") {
      root.innerHTML = buildHomeHtml();
      bindHomeEvents();
    } else {
      root.innerHTML = buildSubjectHtml();
      bindSubjectEvents();
    }
  }

  // ===== HOME / DASHBOARD VIEW =====
  function buildHomeHtml() {
    let totalAll = 0, greenAll = 0, yellowAll = 0, redAll = 0, sumAll = 0, ratedAll = 0, starAll = 0;
    subjectsCatalog.forEach(s => {
      const st = getSubjectStats(s.id);
      totalAll += st.total;
      greenAll += st.green;
      yellowAll += st.yellow;
      redAll += st.red;
      starAll += st.starred;
      const data = loadedSubjects[s.id];
      if (data && data.items) {
        data.items.forEach(it => {
          const l = getLevel(s.id, it.id);
          if (l > 0) { sumAll += l; ratedAll++; }
        });
      }
    });
    const pctAll = totalAll ? Math.round((greenAll / totalAll) * 100) : 0;
    const avgAll = ratedAll ? (sumAll / ratedAll).toFixed(1) : "—";
    const streak = calcStreak();
    const todayActs = state.activity[todayKey(0)] || 0;
    const goal = state.dailyGoal || 12;
    const goalPct = Math.min(100, Math.round((todayActs / goal) * 100));

    const hmCells = [];
    for (let i = 20; i >= 0; i--) {
      const k = todayKey(-i);
      const val = state.activity[k] || 0;
      const lvl = val >= 12 ? "l3" : val >= 5 ? "l2" : val >= 1 ? "l1" : "";
      hmCells.push(`<div class="hm-cell ${lvl} ${i === 0 ? "today" : ""}" title="${k}: ${val} действий"></div>`);
    }

    const cardsHtml = subjectsCatalog.map(rawSub => {
      const sub = getSubjectEffective(rawSub);
      const data = loadedSubjects[sub.id];
      const st = getSubjectStats(sub.id);
      const isReady = data && st.total > 0;
      const pct = st.total ? Math.round((st.green / st.total) * 100) : 0;
      const pGreen = st.total ? (st.green / st.total) * 100 : 0;
      const pYellow = st.total ? (st.yellow / st.total) * 100 : 0;
      const pRed = st.total ? (st.red / st.total) * 100 : 0;

      const dLeft = daysUntil(sub.examDate);
      let paceHtml = "";
      if (isReady) {
        const rem = st.total - st.green;
        if (rem === 0) {
          paceHtml = `🎉 <strong>Все ${st.total} тем на 4–5!</strong> Средний балл: <strong>${st.avg}/5</strong>.`;
        } else if (dLeft !== null && dLeft > 2) {
          const perDay = Math.ceil(rem / (dLeft - 2));
          paceHtml = `⏳ До экзамена <strong>${dLeft} дн.</strong> • До оценки 4–5 осталось ${rem} → <strong>~${perDay} / день</strong>`;
        } else if (dLeft !== null && dLeft >= 0) {
          paceHtml = `🔥 До экзамена <strong>${dLeft} дн.</strong> • Осталось подтянуть ${rem} шт.`;
        } else {
          paceHtml = `📅 Нажми ✏️, чтобы задать дату экзамена и увидеть темп.`;
        }
      } else {
        paceHtml = `📂 Пришли готовые билеты/конспекты — добавим этот предмет за пару минут!`;
      }

      return `
        <article class="subject-card">
          <div class="subject-accent-bar" style="background:${sub.color || '#2563eb'}"></div>
          <div>
            <div class="sub-top">
              <div style="display:flex;gap:12px;align-items:flex-start;">
                <div class="sub-icon" style="background:${sub.colorSoft || 'var(--accent-soft)'};color:${sub.color || 'var(--accent)'};">${sub.icon || "📘"}</div>
                <div>
                  <h3 class="sub-title">${escapeHtml(sub.name)}</h3>
                  <p class="sub-desc">${escapeHtml(sub.note || sub.subtitle || "")}</p>
                </div>
              </div>
              <button class="icon-btn" data-edit-sub="${sub.id}" title="Настроить название и дату экзамена">✏️</button>
            </div>

            ${isReady ? `
              <div style="margin-top:14px;">
                <div class="progress-stacked" title="Зелёный: 4–5 | Жёлтый: 3 | Красный: 1–2">
                  <div class="ps-green" style="width:${pGreen}%"></div>
                  <div class="ps-yellow" style="width:${pYellow}%"></div>
                  <div class="ps-red" style="width:${pRed}%"></div>
                </div>
                <div class="sub-meta-row">
                  <span>🟢 4–5: <strong>${st.green}/${st.total}</strong> (${pct}%)</span>
                  <span>🟡 3: ${st.yellow} &nbsp; 🔴 1–2: ${st.red} &nbsp; Ср: <strong>${st.avg}</strong></span>
                </div>
              </div>
            ` : `
              <div style="margin-top:14px;">
                <span class="badge badge-page">Ожидает билеты</span>
              </div>
            `}
          </div>

          <div>
            <div class="pace-box">${paceHtml}</div>
            <div class="btn-row" style="margin-top:12px;">
              ${isReady ? `
                <button class="btn btn-primary" style="flex:1;" data-open-sub="${sub.id}" data-tab="ref">📚 Учить</button>
                ${(data.summary && data.summary.length) ? `<button class="btn" data-open-sub="${sub.id}" data-tab="summary" title="Краткий план ответа по каждому билету (${data.summary.length})">📋 Саммери</button>` : ""}
                ${(data.questions && data.questions.length) ? `<button class="btn" data-open-sub="${sub.id}" data-tab="check" title="Проверочные вопросы по каждому билету">🎯 Проверка</button>` : ""}
                ${(data.problems && data.problems.length) ? `<button class="btn" data-open-sub="${sub.id}" data-tab="problems" title="Экзаменационные задачи (${data.problems.length})">🧩 Задачи</button>` : ""}
                <button class="btn" data-open-sub="${sub.id}" data-tab="cards" title="Умные карточки">🃏</button>
                <button class="btn" data-open-sub="${sub.id}" data-tab="quiz" title="Пробный билет">⏱️</button>
              ` : `
                <button class="btn" style="flex:1;" data-edit-sub="${sub.id}">⚙️ Задать название и дату</button>
              `}
            </div>
          </div>
        </article>
      `;
    }).join("");

    return `
      <section class="hero-grid">
        <div class="hero-card">
          <h2>🎯 Готовность к сессии (шкала 1–5)</h2>
          <p class="muted-sm">🟢 <strong>4–5</strong> — выучено уверенно • 🟡 <strong>3</strong> — средне • 🔴 <strong>1–2</strong> — нужно подтянуть.</p>
          <div class="progress-stacked" style="height:12px;">
            <div class="ps-green" style="width:${totalAll ? (greenAll/totalAll)*100 : 0}%"></div>
            <div class="ps-yellow" style="width:${totalAll ? (yellowAll/totalAll)*100 : 0}%"></div>
            <div class="ps-red" style="width:${totalAll ? (redAll/totalAll)*100 : 0}%"></div>
          </div>
          <div class="hero-stats">
            <div class="mini-stat"><div class="lbl">На 4–5 (Зелёные)</div><div class="val" style="color:var(--green)">${greenAll}/${totalAll} <span style="font-size:13px;">(${pctAll}%)</span></div></div>
            <div class="mini-stat"><div class="lbl">Средний балл</div><div class="val">${avgAll} <span style="font-size:13px;color:var(--muted);">/ 5</span></div></div>
            <div class="mini-stat"><div class="lbl">Слабые (1–3)</div><div class="val" style="color:var(--amber)">${redAll + yellowAll}</div></div>
            <div class="mini-stat"><div class="lbl">Серия дней</div><div class="val" style="color:var(--accent)">🔥 ${streak}</div></div>
          </div>
          <div class="goal-row">
            <span>🎯 Цель дня: <strong>${todayActs} / ${goal}</strong> оценок</span>
            <div class="goal-track"><div class="goal-fill" style="width:${goalPct}%"></div></div>
            <button class="btn btn-sm" id="changeGoalBtn" title="Изменить дневную цель">⚙️</button>
          </div>
        </div>

        <div class="hero-card" style="display:flex;flex-direction:column;justify-content:space-between;">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <h3 style="margin:0;font-size:16px;">📅 Активность за 3 недели</h3>
              <span class="badge badge-def">⭐ В избранном: ${starAll}</span>
            </div>
            <div class="heatmap-wrap">
              <div class="heatmap-grid">${hmCells.join("")}</div>
              <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--muted);margin-top:6px;">
                <span>21 день назад</span>
                <span>Сегодня</span>
              </div>
            </div>
          </div>
          <div class="btn-row" style="margin-top:14px;">
            <button class="btn btn-amber btn-sm" id="quickDrillWeakBtn">🔥 Подтянуть слабые (1–3)</button>
            <button class="btn btn-sm" id="heroSyncBtn">☁️ Синхронизация</button>
          </div>
        </div>
      </section>

      <div class="section-head">
        <h3>Мои предметы на сессию (${subjectsCatalog.length})</h3>
        <span class="muted-xs" style="margin:0;">Всего загружено вопросов и билетов: <strong>${totalAll}</strong></span>
      </div>
      <section class="subjects-grid">${cardsHtml}</section>
    `;
  }

  function bindHomeEvents() {
    document.querySelectorAll("[data-open-sub]").forEach(btn => {
      btn.addEventListener("click", () => openSubject(btn.dataset.openSub, btn.dataset.tab || "ref"));
    });
    document.querySelectorAll("[data-edit-sub]").forEach(btn => {
      btn.addEventListener("click", () => openSubjectEditModal(btn.dataset.editSub));
    });
    document.getElementById("heroSyncBtn").addEventListener("click", openSyncModal);
    document.getElementById("changeGoalBtn").addEventListener("click", () => {
      const next = prompt("Сколько вопросов/билетов хочешь проходить или повторять в день?", String(state.dailyGoal || 12));
      if (!next) return;
      const n = parseInt(next, 10);
      if (n > 0 && n <= 500) {
        state.dailyGoal = n;
        saveLocal(true);
        render();
      }
    });
    document.getElementById("quickDrillWeakBtn").addEventListener("click", () => {
      // Pick the subject with the most red/yellow/unseen items
      let bestSub = null, bestNeed = 0;
      for (const s of subjectsCatalog) {
        const st = getSubjectStats(s.id);
        const need = st.red * 3 + st.yellow * 2 + (st.total - st.green);
        if (st.total > 0 && st.green < st.total && need > bestNeed) {
          bestNeed = need;
          bestSub = s;
        }
      }
      if (bestSub) {
        openSubject(bestSub.id, "cards");
        fcState.filter = "weak";
        fcState.smartOrder = true;
        fcState.deck = [];
        render();
        showToast(`Умная тренировка: ${getSubjectEffective(bestSub).name}`);
      } else {
        showToast("🎉 По всем предметам уже стоят оценки 4–5!");
      }
    });
  }

  // ===== SUBJECT WORKSPACE VIEW =====
  function buildSubjectHtml() {
    const rawSub = subjectsCatalog.find(s => s.id === currentView.subjectId);
    const sub = getSubjectEffective(rawSub);
    const data = loadedSubjects[sub.id];
    const st = getSubjectStats(sub.id);
    const pct = st.total ? Math.round((st.green / st.total) * 100) : 0;
    const hasFixes = Array.isArray(data.fixes) && data.fixes.length > 0;
    const hasSummary = Array.isArray(data.summary) && data.summary.length > 0;
    const hasCheck = Array.isArray(data.questions) && data.questions.length > 0;
    const hasProblems = Array.isArray(data.problems) && data.problems.length > 0;
    const dLeft = daysUntil(sub.examDate);

    let tabBody = "";
    if (currentView.tab === "ref") tabBody = buildRefTabHtml(sub, data);
    else if (currentView.tab === "summary" && hasSummary) tabBody = buildSummaryTabHtml(sub, data);
    else if (currentView.tab === "check" && hasCheck) tabBody = buildCheckTabHtml(sub, data);
    else if (currentView.tab === "problems" && hasProblems) tabBody = buildProblemsTabHtml(sub, data);
    else if (currentView.tab === "cards") tabBody = buildCardsTabHtml(sub, data);
    else if (currentView.tab === "quiz") tabBody = buildQuizTabHtml(sub, data);
    else if (currentView.tab === "stats") tabBody = buildStatsTabHtml(sub, data);
    else if (currentView.tab === "fixes" && hasFixes) tabBody = buildFixesTabHtml(data);
    else tabBody = buildRefTabHtml(sub, data);

    return `
      <section class="sub-banner">
        <div style="display:flex;gap:14px;align-items:center;">
          <div class="sub-icon" style="background:${sub.colorSoft};color:${sub.color};width:48px;height:48px;font-size:23px;">${sub.icon}</div>
          <div>
            <h2>${escapeHtml(sub.name)}</h2>
            <div class="muted-xs" style="margin:3px 0 0;">
              🟢 4–5: <strong>${st.green}/${st.total}</strong> (${pct}%) • 🟡 3: ${st.yellow} • 🔴 1–2: ${st.red} • Ср. балл: <strong>${st.avg}/5</strong>
              ${dLeft !== null ? ` • ⏳ до экзамена ${dLeft} дн.` : ""}
            </div>
          </div>
        </div>
        <div class="btn-row">
          <button class="btn btn-sm" id="editCurrentSubBtn">✏️ Дата экзамена</button>
        </div>
      </section>

      <nav class="nav-tabs">
        <button class="tab-btn ${currentView.tab==='ref'?'active':''}" data-sub-tab="ref">📚 Справочник (${st.total})</button>
        ${hasSummary ? `<button class="tab-btn ${currentView.tab==='summary'?'active':''}" data-sub-tab="summary">📋 Саммери (${data.summary.length})</button>` : ""}
        ${hasCheck ? `<button class="tab-btn ${currentView.tab==='check'?'active':''}" data-sub-tab="check">🎯 Проверка (${data.questions.reduce((acc, g) => acc + (g.qa ? g.qa.length : 0), 0)})</button>` : ""}
        ${hasProblems ? `<button class="tab-btn ${currentView.tab==='problems'?'active':''}" data-sub-tab="problems">🧩 Задачи (${data.problems.length})</button>` : ""}
        <button class="tab-btn ${currentView.tab==='cards'?'active':''}" data-sub-tab="cards">🃏 Карточки</button>
        <button class="tab-btn ${currentView.tab==='quiz'?'active':''}" data-sub-tab="quiz">⏱️ Симулятор билета</button>
        <button class="tab-btn ${currentView.tab==='stats'?'active':''}" data-sub-tab="stats">📊 Статистика</button>
        ${hasFixes ? `<button class="tab-btn ${currentView.tab==='fixes'?'active':''}" data-sub-tab="fixes">⚠️ Поправки (${data.fixes.length})</button>` : ""}
      </nav>

      <div id="subTabRoot">${tabBody}</div>
    `;
  }

  function renderRatingButtons(subId, itemId) {
    const lvl = getLevel(subId, itemId);
    const starred = isStarred(subId, itemId);
    return `
      <div class="rating-group" onclick="event.stopPropagation()">
        <button type="button" class="star-btn ${starred ? 'starred' : ''}" data-star-id="${itemId}" title="В избранное (повторить перед экзаменом)">${starred ? "★" : "☆"}</button>
        ${[1, 2, 3, 4, 5].map(n => {
          const meta = LEVEL_META[n];
          const activeCls = lvl === n ? `active-${n}` : "";
          return `<button type="button" class="lvl-btn ${meta.colorCls} ${activeCls}" data-rate-id="${itemId}" data-rate-lvl="${n}" title="${meta.label}">${n}</button>`;
        }).join("")}
      </div>
    `;
  }

  // --- TAB: REFERENCE ---
  function matchesStatusFilter(lvl, filter) {
    if (filter === "all") return true;
    if (filter === "unseen") return lvl === 0;
    if (filter === "red") return lvl === 1 || lvl === 2;
    if (filter === "yellow") return lvl === 3;
    if (filter === "green") return lvl === 4 || lvl === 5;
    if (/^[1-5]$/.test(filter)) return lvl === Number(filter);
    return true;
  }

  function getFilteredItems(sub, data) {
    const q = uiFilters.search.trim().toLowerCase();
    return data.items.filter(it => {
      if (uiFilters.module !== "all" && String(it.module) !== uiFilters.module) return false;
      if (uiFilters.type !== "all" && it.type !== uiFilters.type) return false;
      if (uiFilters.prob && uiFilters.prob !== "all" && it.examProb !== uiFilters.prob) return false;
      if (uiFilters.starredOnly && !isStarred(sub.id, it.id)) return false;
      const lvl = getLevel(sub.id, it.id);
      if (!matchesStatusFilter(lvl, uiFilters.status)) return false;
      if (q) {
        const hay = `${it.title} ${it.prompt || ""} ${it.hints || ""} ${it.answerMd || ""} ${it.answerHtml || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function buildRefTabHtml(sub, data) {
    const typesPresent = [...new Set(data.items.map(x => x.type))];
    const hasProofs = data.items.some(x => x.hasProofs || !!x.proofHtml);
    const hasCode = data.items.some(x => x.hasCode);
    const hasProb = data.items.some(x => !!x.examProb);
    const probCounts = hasProb ? {
      high: data.items.filter(x => x.examProb === "high").length,
      medium: data.items.filter(x => x.examProb === "medium").length,
      low: data.items.filter(x => x.examProb === "low").length
    } : null;
    const filtered = getFilteredItems(sub, data);

    const cardsHtml = filtered.length ? filtered.map(it => {
      const lvl = getLevel(sub.id, it.id);
      const tl = TYPE_LABELS[it.type] || { text: it.type, cls: "badge-page" };
      const pm = it.examProb ? PROB_META[it.examProb] : null;
      const modObj = (data.modules || []).find(m => m.id === it.module);
      const userNote = getNote(sub.id, it.id);

      return `
        <article class="card" data-level="${lvl}">
          <div class="card-head" data-toggle-body="${it.id}">
            <div class="card-title-wrap">
              <div class="card-meta">
                <span class="badge ${tl.cls}">${tl.text}</span>
                ${it.badge ? `<span class="badge badge-page">${escapeHtml(it.badge)}</span>` : ""}
                ${modObj ? `<span class="badge badge-page">${escapeHtml(modObj.short || modObj.name)}</span>` : ""}
                ${pm ? `<span class="badge ${pm.cls}" title="${escapeHtml(it.examProbWhy || "")}">${pm.label}</span>` : ""}
                ${it.examNote ? `<span class="badge badge-warn">Важно!</span>` : ""}
              </div>
              <h3 class="card-title">${escapeHtml(it.title)}</h3>
            </div>
            ${renderRatingButtons(sub.id, it.id)}
          </div>
          <div class="card-body ${uiFilters.collapsed ? 'collapsed' : ''}" id="body-${it.id}">
            ${it.examProbWhy ? `<div class="note-box" style="margin-bottom:12px;"><strong>🎯 Вероятность на экзамене:</strong> ${escapeHtml(it.examProbWhy)}</div>` : ""}
            ${renderItemAnswer(it, { hideProofs: uiFilters.hideProofs, hideCode: uiFilters.hideCode })}
            ${it.examNote ? `<div class="note-box">${it.examNote}</div>` : ""}
            ${it.criteria && it.criteria.length ? `
              <div class="criteria-box">
                <div class="criteria-title">Чек-лист самопроверки:</div>
                <ul>${it.criteria.map(c => `<li>${escapeHtml(c)}</li>`).join("")}</ul>
              </div>
            ` : ""}
            <div class="user-note-wrap">
              <input type="text" class="user-note-input" data-note-id="${it.id}" value="${escapeHtml(userNote)}" placeholder="✏️ Твоя личная пометка к этому вопросу (сохраняется автоматически)...">
            </div>
          </div>
        </article>
      `;
    }).join("") : `<div class="card" style="text-align:center;color:var(--muted);">Ничего не найдено по текущим фильтрам.</div>`;

    return `
      <div class="controls">
        <input type="text" class="text-input search-input" id="refSearch" value="${escapeHtml(uiFilters.search)}" placeholder="Поиск по темам, формулам, коду, ключевым словам...">
        <select class="filter-select" id="refModule">
          <option value="all">Все темы</option>
          ${(data.modules || []).map(m => `<option value="${m.id}" ${String(uiFilters.module)===String(m.id)?'selected':''}>${escapeHtml(m.name)}</option>`).join("")}
        </select>
        ${typesPresent.length > 1 ? `
          <select class="filter-select" id="refType">
            <option value="all">Все типы</option>
            ${typesPresent.map(t => `<option value="${t}" ${uiFilters.type===t?'selected':''}>${(TYPE_LABELS[t]||{}).text || t}</option>`).join("")}
          </select>
        ` : ""}
        ${hasProb ? `
          <select class="filter-select" id="refProb">
            <option value="all" ${uiFilters.prob==='all'?'selected':''}>Вероятность: все</option>
            <option value="high" ${uiFilters.prob==='high'?'selected':''}>🔥 Высокая (${probCounts.high})</option>
            <option value="medium" ${uiFilters.prob==='medium'?'selected':''}>⚡ Средняя (${probCounts.medium})</option>
            <option value="low" ${uiFilters.prob==='low'?'selected':''}>🧊 Реже (${probCounts.low})</option>
          </select>
        ` : ""}
        <select class="filter-select" id="refStatus">
          <option value="all" ${uiFilters.status==='all'?'selected':''}>Любая оценка (1–5)</option>
          <option value="unseen" ${uiFilters.status==='unseen'?'selected':''}>⚪ Не начато</option>
          <option value="red" ${uiFilters.status==='red'?'selected':''}>🔴 Красные (1–2)</option>
          <option value="yellow" ${uiFilters.status==='yellow'?'selected':''}>🟡 Жёлтые (3)</option>
          <option value="green" ${uiFilters.status==='green'?'selected':''}>🟢 Зелёные (4–5)</option>
          <option value="1" ${uiFilters.status==='1'?'selected':''}>Оценка 1</option>
          <option value="2" ${uiFilters.status==='2'?'selected':''}>Оценка 2</option>
          <option value="3" ${uiFilters.status==='3'?'selected':''}>Оценка 3</option>
          <option value="4" ${uiFilters.status==='4'?'selected':''}>Оценка 4</option>
          <option value="5" ${uiFilters.status==='5'?'selected':''}>Оценка 5</option>
        </select>
        <label class="toggle-chip">
          <input type="checkbox" id="starredOnlyCb" ${uiFilters.starredOnly?'checked':''}> ⭐ Избранное
        </label>
        ${hasProofs ? `
          <label class="toggle-chip">
            <input type="checkbox" id="hideProofsCb" ${uiFilters.hideProofs?'checked':''}> 👁️ Скрыть док-ва
          </label>
        ` : ""}
        ${hasCode ? `
          <label class="toggle-chip">
            <input type="checkbox" id="hideCodeCb" ${uiFilters.hideCode?'checked':''}> 💻 Скрыть код
          </label>
        ` : ""}
        <button class="btn btn-sm" id="toggleAllBtn">${uiFilters.collapsed ? "Развернуть всё" : "Свернуть всё"}</button>
      </div>
      <div class="item-list">${cardsHtml}</div>
    `;
  }

  // --- TAB: FLASHCARDS (with Smart Spaced Priority!) ---
  function cardPriorityWeight(subId, itemId) {
    // Lower score = shown earlier in smart order: 1 -> 2 -> 0 (unseen) -> 3 -> 4 -> 5
    const lvl = getLevel(subId, itemId);
    const orderMap = { 1: 0, 2: 1, 0: 2, 3: 3, 4: 4, 5: 5 };
    const starBonus = isStarred(subId, itemId) ? -0.4 : 0;
    const revTs = state.reviewedAt[itemKey(subId, itemId)] || 0;
    // Older reviewed items come before recently reviewed items within same level
    return (orderMap[lvl] + starBonus) * 1e13 + revTs;
  }

  function rebuildDeck(sub, data, shuffle = false) {
    let list = data.items.filter(it => {
      if (fcState.module !== "all" && String(it.module) !== fcState.module) return false;
      if (fcState.type !== "all" && it.type !== fcState.type) return false;
      if (fcState.prob && fcState.prob !== "all" && it.examProb !== fcState.prob) return false;
      const lvl = getLevel(sub.id, it.id);
      if (fcState.filter === "weak" && lvl >= 4) return false;
      if (fcState.filter === "red" && lvl !== 1 && lvl !== 2) return false;
      if (fcState.filter === "yellow" && lvl !== 3) return false;
      if (fcState.filter === "starred" && !isStarred(sub.id, it.id)) return false;
      return true;
    });

    if (shuffle) {
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
    } else if (fcState.smartOrder) {
      list.sort((a, b) => cardPriorityWeight(sub.id, a.id) - cardPriorityWeight(sub.id, b.id));
    }

    fcState.deck = list;
    if (fcState.idx >= fcState.deck.length) fcState.idx = 0;
  }

  function buildCardsTabHtml(sub, data) {
    if (!fcState.deck.length) rebuildDeck(sub, data, false);
    const typesPresent = [...new Set(data.items.map(x => x.type))];
    const hasProb = data.items.some(x => !!x.examProb);
    const it = fcState.deck[fcState.idx];

    let stageHtml = "";
    if (!it) {
      stageHtml = `<div style="text-align:center;margin:auto;padding:30px 10px;">
        <h3>🎉 В этой выборке не осталось карточек!</h3>
        <p class="muted-sm">Переключи фильтр на «Все карточки» или выбери другую тему.</p>
      </div>`;
    } else {
      const tl = TYPE_LABELS[it.type] || { text: it.type, cls: "badge-page" };
      const lvl = getLevel(sub.id, it.id);
      const starred = isStarred(sub.id, it.id);
      stageHtml = `
        <div>
          <div class="card-meta" style="justify-content:space-between;">
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <span class="badge ${tl.cls}">${tl.text}</span>
              ${it.badge ? `<span class="badge badge-page">${escapeHtml(it.badge)}</span>` : ""}
              ${it.examProb && PROB_META[it.examProb] ? `<span class="badge ${PROB_META[it.examProb].cls}" title="${escapeHtml(it.examProbWhy || "")}">${PROB_META[it.examProb].label}</span>` : ""}
              <button type="button" class="star-btn ${starred?'starred':''}" id="fcStarBtn" title="В избранное">${starred ? "★" : "☆"}</button>
            </div>
            <span class="muted-xs" style="margin:0;font-weight:700;">${LEVEL_META[lvl].badge}</span>
          </div>
          <div class="fc-prompt">${escapeHtml(it.prompt || it.title)}</div>
          ${it.hints ? `
            <div style="margin-top:8px;">
              <button class="btn btn-sm" id="fcHintBtn">💡 Подсказка (план ответа)</button>
            </div>
            <div class="fc-hints ${fcState.hintShown?'show':''}" id="fcHintBox">
              <strong>Опорный план:</strong> ${escapeHtml(it.hints)}
            </div>
          ` : ""}
          <div class="fc-answer ${fcState.revealed?'show':''}">
            ${renderItemAnswer(it, { hideProofs: false, hideCode: false })}
            ${it.examNote ? `<div class="note-box">${it.examNote}</div>` : ""}
            ${it.criteria && it.criteria.length ? `
              <div class="criteria-box">
                <div class="criteria-title">Проверь себя:</div>
                <ul>${it.criteria.map(c => `<li>${escapeHtml(c)}</li>`).join("")}</ul>
              </div>
            ` : ""}
          </div>
        </div>
        <div class="fc-actions">
          <div class="btn-row">
            <button class="btn btn-sm" id="fcPrevBtn">← Назад</button>
            <button class="btn btn-sm" id="fcNextBtn">Вперёд →</button>
          </div>
          ${!fcState.revealed ? `
            <button class="btn btn-primary" id="fcRevealBtn">Показать ответ <span class="kbd">Space</span></button>
          ` : `
            <div class="fc-rate-row">
              <button class="lvl-btn fc-rate-btn r-red" data-fc-rate="1" title="Совсем не знаю">1 • Не знаю</button>
              <button class="lvl-btn fc-rate-btn r-red" data-fc-rate="2" title="Плаваю / с ошибками">2 • Слабо</button>
              <button class="lvl-btn fc-rate-btn r-yellow" data-fc-rate="3" title="Средне / повторить">3 • Средне</button>
              <button class="lvl-btn fc-rate-btn r-green" data-fc-rate="4" title="Хорошо знаю">4 • Хорошо</button>
              <button class="lvl-btn fc-rate-btn r-green" data-fc-rate="5" title="Идеально!">5 • Отлично</button>
            </div>
          `}
        </div>
      `;
    }

    return `
      <div class="fc-wrap">
        <div class="controls" style="justify-content:space-between;">
          <div class="btn-row">
            <select class="filter-select" id="fcModule">
              <option value="all">Все темы</option>
              ${(data.modules || []).map(m => `<option value="${m.id}" ${String(fcState.module)===String(m.id)?'selected':''}>${escapeHtml(m.name)}</option>`).join("")}
            </select>
            ${typesPresent.length > 1 ? `
              <select class="filter-select" id="fcType">
                <option value="all">Все типы</option>
                ${typesPresent.map(t => `<option value="${t}" ${fcState.type===t?'selected':''}>${(TYPE_LABELS[t]||{}).text || t}</option>`).join("")}
              </select>
            ` : ""}
            ${hasProb ? `
              <select class="filter-select" id="fcProb">
                <option value="all" ${fcState.prob==='all'?'selected':''}>Вероятность: все</option>
                <option value="high" ${fcState.prob==='high'?'selected':''}>🔥 Высокая</option>
                <option value="medium" ${fcState.prob==='medium'?'selected':''}>⚡ Средняя</option>
                <option value="low" ${fcState.prob==='low'?'selected':''}>🧊 Реже</option>
              </select>
            ` : ""}
            <select class="filter-select" id="fcFilter">
              <option value="all" ${fcState.filter==='all'?'selected':''}>Все карточки</option>
              <option value="weak" ${fcState.filter==='weak'?'selected':''}>Невыученные (&lt; 4)</option>
              <option value="red" ${fcState.filter==='red'?'selected':''}>🔴 Только красные (1–2)</option>
              <option value="yellow" ${fcState.filter==='yellow'?'selected':''}>🟡 Только жёлтые (3)</option>
              <option value="starred" ${fcState.filter==='starred'?'selected':''}>⭐ Избранное</option>
            </select>
            <label class="toggle-chip" title="Ставит вперёд оценки 1–2, новые и давно не повторённые">
              <input type="checkbox" id="fcSmartCb" ${fcState.smartOrder?'checked':''}> 🧠 Умный порядок
            </label>
          </div>
          <div class="btn-row">
            <span class="muted-xs" style="margin:0;font-weight:700;">${fcState.deck.length ? `${fcState.idx + 1} / ${fcState.deck.length}` : "0 / 0"}</span>
            <button class="btn btn-sm" id="fcShuffleBtn">🔀 Перемешать</button>
          </div>
        </div>
        <div class="fc-stage">${stageHtml}</div>
      </div>
    `;
  }

  // --- TAB: QUIZ SIMULATOR ---
  function getPresetsForSubject(data) {
    if (data.mode === "tickets") {
      const list = [
        { id: "t1", label: "Экзаменационный билет (1 билет) — 20 мин", minutes: 20 },
        { id: "t2", label: "Двойной билет (2 билета) — 30 мин", minutes: 30 },
        { id: "t3", label: "Полный билет (3 вопроса, док-ва свёрнуты) — 25 мин", minutes: 25 },
        { id: "weak", label: "Слабые билеты (оценка < 4, 2 шт.) — 25 мин", minutes: 25 }
      ];
      if ((data.items || []).some(x => x.examProb === "high")) {
        list.unshift({ id: "hot3", label: "🔥 Реальный билет: 3 вопроса высокой вероятности — 30 мин", minutes: 30 });
      }
      return list;
    }
    return [
      { id: "std", label: "Опрос (2 определения + 2 теоремы/св-ва) — 10 мин", minutes: 10 },
      { id: "ext", label: "Расширенный (3 определения + 3 теоремы) — 15 мин", minutes: 15 },
      { id: "defs", label: "Только определения (4 шт.) — 8 мин", minutes: 8 },
      { id: "thms", label: "Только теоремы и утверждения (4 шт.) — 10 мин", minutes: 10 },
      { id: "weak", label: "Из слабых мест (оценка < 4, до 4 вопр.) — 10 мин", minutes: 10 }
    ];
  }

  function buildQuizTabHtml(sub, data) {
    const presets = getPresetsForSubject(data);
    if (!quizState.active) {
      return `
        <div class="quiz-setup">
          <h3 style="margin-top:0;">⏱️ Симулятор экзамена / письменного опроса</h3>
          <p class="muted-sm">
            Тяни случайный билет, запускай таймер и пиши ответ на бумаге или в черновике.
            В конце отметь выполненные пункты — сайт сам выставит оценку 1–5 по каждому вопросу!
          </p>
          <div class="field-group" style="max-width:480px;">
            <label for="quizPreset">Формат билета</label>
            <select class="filter-select" id="quizPreset" style="width:100%;">
              ${presets.map(p => `<option value="${p.id}">${escapeHtml(p.label)}</option>`).join("")}
            </select>
          </div>
          <div style="font-size:12.5px;font-weight:700;color:var(--muted);margin-top:12px;">Темы, включённые в билет:</div>
          <div class="module-checks">
            ${(data.modules || []).map(m => `
              <label class="mod-check-lbl">
                <input type="checkbox" class="qmod-cb" value="${m.id}" checked>
                <span>${escapeHtml(m.name)}</span>
              </label>
            `).join("")}
          </div>
          <button class="btn btn-primary" id="startQuizBtn" style="padding:11px 22px;font-size:15px;">🚀 Тянуть билет и запустить таймер</button>
        </div>
      `;
    }

    const tCls = quizState.seconds <= 60 ? "danger" : quizState.seconds <= 180 ? "warn" : "";
    return `
      <div class="quiz-header-bar">
        <div>
          <div class="muted-xs" style="margin:0;text-transform:uppercase;font-weight:700;">Пробная сдача</div>
          <div style="font-weight:800;font-size:15px;">${escapeHtml(quizState.title)}</div>
        </div>
        <div class="btn-row">
          <div class="timer-display ${tCls}" id="quizTimer">${formatTime(quizState.seconds)}</div>
          ${!quizState.finished ? `<button class="btn btn-sm" id="quizPauseBtn">${quizState.paused ? "▶ Продолжить" : "⏸ Пауза"}</button>` : ""}
        </div>
        <div class="btn-row">
          ${!quizState.finished ? `<button class="btn btn-primary" id="finishQuizBtn">✅ Завершить и проверить</button>` : ""}
          <button class="btn" id="cancelQuizBtn">Выйти</button>
        </div>
      </div>
      <div id="quizScoreArea"></div>
      <div id="quizQuestionsArea">
        ${quizState.items.map((it, idx) => {
          const tl = TYPE_LABELS[it.type] || { text: it.type, cls: "badge-page" };
          return `
            <div class="quiz-q">
              <div class="card-meta">
                <span class="badge ${tl.cls}">Вопрос ${idx + 1} • ${tl.text}</span>
                ${it.badge ? `<span class="badge badge-page">${escapeHtml(it.badge)}</span>` : ""}
              </div>
              <h3 style="margin:6px 0;">${escapeHtml(it.prompt || it.title)}</h3>
              ${!quizState.finished ? `
                <textarea class="quiz-textarea" id="qta-${idx}" placeholder="Пиши ответ/код здесь или на листке бумаги от руки...">${escapeHtml(it._draft || "")}</textarea>
              ` : `
                ${it._draft ? `<div style="margin:8px 0;padding:10px 12px;border-radius:9px;background:var(--surface-2);font-size:13.5px;"><strong>Твой черновик:</strong><br>${escapeHtml(it._draft).replace(/\n/g,"<br>")}</div>` : ""}
                <div style="margin-top:12px;padding-top:12px;border-top:2px dashed var(--border);">
                  <div style="font-size:12px;font-weight:800;color:var(--green);text-transform:uppercase;margin-bottom:6px;">Эталонный ответ:</div>
                  ${renderItemAnswer(it, { hideProofs: quizState.hideProofs, hideCode: quizState.hideCode })}
                  ${it.examNote ? `<div class="note-box">${it.examNote}</div>` : ""}
                  <div style="margin-top:12px;">
                    <div class="criteria-title">Отметь выполненные критерии:</div>
                    ${(it.criteria || ["Полностью воспроизвёл формулировки, доказательства и код"]).map((c, ci) => `
                      <label class="rubric-check">
                        <input type="checkbox" class="rubric-cb" data-q="${idx}" data-c="${ci}">
                        <span>${escapeHtml(c)}</span>
                      </label>
                    `).join("")}
                  </div>
                </div>
              `}
            </div>
          `;
        }).join("")}
      </div>
    `;
  }

  // --- TAB: STATS ---
  function buildStatsTabHtml(sub, data) {
    const st = getSubjectStats(sub.id);
    const modRows = (data.modules || []).map(m => {
      const mItems = data.items.filter(x => x.module === m.id);
      const tot = mItems.length;
      const gr = mItems.filter(x => getLevel(sub.id, x.id) >= 4).length;
      const yl = mItems.filter(x => getLevel(sub.id, x.id) === 3).length;
      const rd = mItems.filter(x => { const l = getLevel(sub.id, x.id); return l === 1 || l === 2; }).length;
      const pct = tot ? Math.round((gr / tot) * 100) : 0;
      return `
        <div class="mod-bar-row">
          <div class="mod-bar-head">
            <span>${escapeHtml(m.name)}</span>
            <span>🟢 ${gr}/${tot} (${pct}%)</span>
          </div>
          <div class="progress-stacked">
            <div class="ps-green" style="width:${tot ? (gr/tot)*100 : 0}%"></div>
            <div class="ps-yellow" style="width:${tot ? (yl/tot)*100 : 0}%"></div>
            <div class="ps-red" style="width:${tot ? (rd/tot)*100 : 0}%"></div>
          </div>
        </div>
      `;
    }).join("");

    const distHtml = `
      <div style="display:grid;grid-template-columns:repeat(6,1fr);gap:6px;margin-top:14px;text-align:center;font-size:12px;">
        <div class="mini-stat" style="padding:7px;"><div class="lbl">⚪ Нет</div><div style="font-weight:800;font-size:16px;">${st.byLvl[0]}</div></div>
        <div class="mini-stat" style="padding:7px;"><div class="lbl" style="color:var(--red)">🔴 1</div><div style="font-weight:800;font-size:16px;">${st.byLvl[1]}</div></div>
        <div class="mini-stat" style="padding:7px;"><div class="lbl" style="color:var(--red)">🔴 2</div><div style="font-weight:800;font-size:16px;">${st.byLvl[2]}</div></div>
        <div class="mini-stat" style="padding:7px;"><div class="lbl" style="color:var(--amber)">🟡 3</div><div style="font-weight:800;font-size:16px;">${st.byLvl[3]}</div></div>
        <div class="mini-stat" style="padding:7px;"><div class="lbl" style="color:var(--green)">🟢 4</div><div style="font-weight:800;font-size:16px;">${st.byLvl[4]}</div></div>
        <div class="mini-stat" style="padding:7px;"><div class="lbl" style="color:var(--green)">🟢 5</div><div style="font-weight:800;font-size:16px;">${st.byLvl[5]}</div></div>
      </div>
    `;

    const subHist = (state.history || []).filter(h => h.subjectId === sub.id).slice(0, 12);
    const histHtml = subHist.length ? subHist.map(h => `
      <div class="history-row">
        <div>
          <strong>${escapeHtml(h.label)}</strong>
          <div class="muted-xs" style="margin:0;">${escapeHtml(h.date)}</div>
        </div>
        <span class="badge ${h.pct >= 80 ? 'badge-def' : h.pct >= 50 ? 'badge-props' : 'badge-warn'}">${h.score} / 10 (${h.pct}%)</span>
      </div>
    `).join("") : `<p class="muted-sm">Пока нет завершённых пробных билетов. Проверь себя во вкладке «Симулятор билета»!</p>`;

    const weakItems = data.items
      .map(it => ({ it, lvl: getLevel(sub.id, it.id) }))
      .filter(x => x.lvl >= 1 && x.lvl <= 3)
      .sort((a, b) => a.lvl - b.lvl);

    return `
      <div class="stats-grid-2">
        <div class="hero-card">
          <h3 style="margin-top:0;">📈 Прогресс по темам и распределение 1–5</h3>
          ${distHtml}
          <div style="margin-top:16px;">${modRows}</div>
        </div>
        <div class="hero-card">
          <h3 style="margin-top:0;">🏆 История пробных билетов</h3>
          ${histHtml}
        </div>
      </div>
      <div class="hero-card" style="margin-top:16px;">
        <h3 style="margin-top:0;">🎯 Слабые и средние темы (оценки 1–3: ${weakItems.length})</h3>
        ${weakItems.length ? weakItems.map(({ it, lvl }) => `
          <div class="history-row">
            <span>${lvl <= 2 ? `🔴 [${lvl}/5]` : `🟡 [3/5]`} ${escapeHtml(it.title)}</span>
            <button class="btn btn-sm" data-jump-item="${escapeHtml(it.title.slice(0, 28))}">Открыть</button>
          </div>
        `).join("") : `<p class="muted-sm">Нет вопросов с оценками 1–3.</p>`}
      </div>
    `;
  }

  // --- TAB: SUMMARY (TALKING POINTS) ---
  function buildSummaryTabHtml(sub, data) {
    const q = summaryFilters.search.trim().toLowerCase();
    const list = (data.summary || []).filter(s => {
      if (summaryFilters.module !== "all" && String(s.module) !== String(summaryFilters.module)) return false;
      if (!q) return true;
      return `${s.title} ${s.bodyMd || ""}`.toLowerCase().includes(q);
    });

    const cardsHtml = list.length ? list.map(s => {
      const lvl = getLevel(sub.id, s.id);
      const modObj = (data.modules || []).find(m => m.id === s.module);
      const pointsHtml = renderMdInlineOrBlock(s.bodyMd);
      return `
        <article class="card summary-card" data-level="${lvl}">
          <div class="card-head" data-toggle-body="sum-${s.id}">
            <div class="card-title-wrap">
              <div class="card-meta">
                <span class="badge badge-ticket">${escapeHtml(s.badge)}</span>
                ${modObj ? `<span class="badge badge-page">${escapeHtml(modObj.short || modObj.name)}</span>` : ""}
              </div>
              <h3 class="card-title">${escapeHtml(s.title)}</h3>
            </div>
            <div class="summary-head-actions" onclick="event.stopPropagation()">
              ${(data.questions && data.questions.length) ? `<button type="button" class="btn btn-sm btn-ghost btn-jump-ticket" data-jump-check="${s.id}" title="Проверить себя вопросами по этому билету">🎯 Вопросы</button>` : ""}
              <button type="button" class="btn btn-sm btn-ghost btn-jump-ticket" data-jump-ticket="${s.id}" title="Открыть подробный разбор билета со схемами и кодом">📖 Полный билет</button>
              ${renderRatingButtons(sub.id, s.id)}
            </div>
          </div>
          <div class="card-body summary-card-body" id="body-sum-${s.id}">
            ${summaryFilters.hidePoints ? `
              <details class="proof-spoiler">
                <summary>📋 Показать план ответа <span class="spoiler-sub">(сначала проговори пункты по памяти!)</span></summary>
                <div class="proof-inner">${pointsHtml}</div>
              </details>
            ` : pointsHtml}
          </div>
        </article>
      `;
    }).join("") : `<div class="card" style="text-align:center;color:var(--muted);">По запросу ничего не найдено.</div>`;

    return `
      <div class="summary-banner">
        <h3 style="margin:0 0 4px;">📋 Саммери — о чём обязательно рассказать по каждому билету</h3>
        <p class="muted-sm" style="margin:0;">Только главные опорные пункты без лишней воды. Включи <strong>«Скрыть пункты»</strong>, чтобы проверять себя по памяти: видишь название билета → проговариваешь план → сверяешься.</p>
      </div>
      <div class="controls">
        <input type="text" class="text-input search-input" id="summarySearch" value="${escapeHtml(summaryFilters.search)}" placeholder="Быстрый поиск билета (например: дерево отрезков, АВЛ, куча)...">
        <select class="filter-select" id="summaryModule">
          <option value="all">Все темы</option>
          ${(data.modules || []).map(m => `<option value="${m.id}" ${String(summaryFilters.module)===String(m.id)?'selected':''}>${escapeHtml(m.name)}</option>`).join("")}
        </select>
        <label class="toggle-chip">
          <input type="checkbox" id="hideSummaryPointsCb" ${summaryFilters.hidePoints ? "checked" : ""}> 🙈 Скрыть пункты (самопроверка)
        </label>
      </div>
      <div class="item-list summary-list">${cardsHtml}</div>
    `;
  }

  // --- TAB: CHECK / SELF-TEST Q&A ---
  function renderInlineMd(md) {
    return renderMdInlineOrBlock(md).replace(/^<div class="md-content"><p>|<\/p><\/div>$/g, "");
  }

  function pickRandomCheckQuestion(data) {
    const pool = [];
    (data.questions || []).forEach(g => {
      if (checkFilters.module !== "all" && String(g.module) !== String(checkFilters.module)) return;
      if (checkFilters.ticket !== "all" && g.id !== checkFilters.ticket) return;
      (g.qa || []).forEach((item, idx) => {
        pool.push({ ticketId: g.id, badge: g.badge, title: g.title, idx, q: item.q, a: item.a });
      });
    });
    if (!pool.length) return null;
    if (pool.length === 1) return pool[0];
    const prev = checkFilters.randomItem;
    let picked = pool[Math.floor(Math.random() * pool.length)];
    for (let tries = 0; tries < 6 && prev && picked.ticketId === prev.ticketId && picked.idx === prev.idx; tries++) {
      picked = pool[Math.floor(Math.random() * pool.length)];
    }
    return picked;
  }

  function buildCheckTabHtml(sub, data) {
    const groups = data.questions || [];
    const q = checkFilters.search.trim().toLowerCase();
    const filtered = groups.filter(g => {
      if (checkFilters.module !== "all" && String(g.module) !== String(checkFilters.module)) return false;
      if (checkFilters.ticket !== "all" && g.id !== checkFilters.ticket) return false;
      if (!q) return true;
      const hay = `${g.title} ${(g.qa || []).map(x => x.q + " " + x.a).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });

    const totalAllQ = groups.reduce((acc, g) => acc + (g.qa || []).length, 0);
    const doneAllQ = groups.reduce((acc, g) => acc + (g.qa || []).filter((_, i) => checkFilters.doneMap[`${g.id}:${i}`]).length, 0);

    const rnd = checkFilters.randomItem;
    const rndHtml = rnd ? `
      <div class="check-random-box">
        <div class="check-random-head">
          <div>
            <span class="badge badge-warn">🎲 Случайный доп. вопрос</span>
            <span class="badge badge-ticket">${escapeHtml(rnd.badge)}</span>
            <span class="muted-xs">${escapeHtml(rnd.title.replace(/^Билет\s+\d+\.\s*/, ""))}</span>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-sm btn-primary" id="nextRandomQBtn">🎲 Ещё вопрос</button>
            <button type="button" class="btn btn-sm btn-ghost" id="closeRandomQBtn">✕</button>
          </div>
        </div>
        <div class="check-random-q">${renderInlineMd(rnd.q)}</div>
        <details class="qa-spoiler">
          <summary>💡 Показать ответ</summary>
          <div class="qa-answer">${renderInlineMd(rnd.a)}</div>
        </details>
      </div>
    ` : "";

    const cardsHtml = filtered.length ? filtered.map(g => {
      const lvl = getLevel(sub.id, g.id);
      const modObj = (data.modules || []).find(m => m.id === g.module);
      const qaList = g.qa || [];
      const doneCnt = qaList.filter((_, i) => checkFilters.doneMap[`${g.id}:${i}`]).length;
      const allDone = qaList.length > 0 && doneCnt === qaList.length;

      const itemsHtml = qaList.map((item, idx) => {
        const key = `${g.id}:${idx}`;
        const isDone = !!checkFilters.doneMap[key];
        return `
          <div class="qa-item ${isDone ? "qa-done" : ""}">
            <div class="qa-top">
              <div class="qa-q">
                <span class="qa-num">${idx + 1}.</span>
                <span>${renderInlineMd(item.q)}</span>
              </div>
              <button type="button" class="qa-done-btn ${isDone ? "active" : ""}" data-qa-done="${key}" title="Отметить, что уверенно ответил">
                ${isDone ? "✓ Знаю" : "○ Ответил"}
              </button>
            </div>
            ${checkFilters.showAllAnswers ? `
              <div class="qa-answer qa-answer-open"><strong>Ответ:</strong> ${renderInlineMd(item.a)}</div>
            ` : `
              <details class="qa-spoiler">
                <summary>💡 Показать ответ</summary>
                <div class="qa-answer">${renderInlineMd(item.a)}</div>
              </details>
            `}
          </div>
        `;
      }).join("");

      return `
        <article class="card check-card" data-level="${lvl}">
          <div class="card-head" data-toggle-body="chk-${g.id}">
            <div class="card-title-wrap">
              <div class="card-meta">
                <span class="badge badge-ticket">${escapeHtml(g.badge)}</span>
                ${modObj ? `<span class="badge badge-page">${escapeHtml(modObj.short || modObj.name)}</span>` : ""}
                <span class="badge ${allDone ? "badge-ok" : "badge-page"}">✓ ${doneCnt}/${qaList.length}</span>
              </div>
              <h3 class="card-title">${escapeHtml(g.title)}</h3>
            </div>
            <div class="summary-head-actions" onclick="event.stopPropagation()">
              <button type="button" class="btn btn-sm btn-ghost btn-jump-ticket" data-jump-ticket="${g.id}" title="Открыть полный билет">📖 Билет</button>
              ${renderRatingButtons(sub.id, g.id)}
            </div>
          </div>
          <div class="card-body check-card-body" id="body-chk-${g.id}">
            ${itemsHtml}
          </div>
        </article>
      `;
    }).join("") : `<div class="card" style="text-align:center;color:var(--muted);">Вопросов по такому фильтру нет.</div>`;

    return `
      <div class="summary-banner check-banner">
        <div class="check-banner-row">
          <div>
            <h3 style="margin:0 0 4px;">🎯 Проверка готовности к устному экзамену (${doneAllQ}/${totalAllQ} отмечено)</h3>
            <p class="muted-sm" style="margin:0;">Типичные доп. вопросы преподавателя на понимание и ловушки по каждому билету. Отвечай вслух, затем раскрывай ответ!</p>
          </div>
          <button type="button" class="btn btn-primary" id="startRandomQBtn">🎲 Случайный вопрос</button>
        </div>
      </div>
      ${rndHtml}
      <div class="controls">
        <input type="text" class="text-input search-input" id="checkSearch" value="${escapeHtml(checkFilters.search)}" placeholder="Поиск по вопросам и ответам...">
        <select class="filter-select" id="checkModule">
          <option value="all">Все темы</option>
          ${(data.modules || []).map(m => `<option value="${m.id}" ${String(checkFilters.module)===String(m.id)?'selected':''}>${escapeHtml(m.name)}</option>`).join("")}
        </select>
        <select class="filter-select" id="checkTicket">
          <option value="all">Все билеты</option>
          ${groups.map(g => `<option value="${g.id}" ${checkFilters.ticket===g.id?'selected':''}>${escapeHtml(g.title)}</option>`).join("")}
        </select>
        <label class="toggle-chip">
          <input type="checkbox" id="checkShowAllCb" ${checkFilters.showAllAnswers ? "checked" : ""}> 👁 Показать все ответы
        </label>
      </div>
      <div class="item-list">${cardsHtml}</div>
    `;
  }

  // --- TAB: PROBLEMS ---
  function renderMdInlineOrBlock(md, opts = {}) {
    if (!md) return "";
    if (window.SessionMarkdown && typeof window.SessionMarkdown.renderMarkdown === "function") {
      return window.SessionMarkdown.renderMarkdown(md, opts);
    }
    return `<p>${escapeHtml(md)}</p>`;
  }

  function buildProblemsTabHtml(sub, data) {
    const q = probFilters.search.trim().toLowerCase();
    const list = (data.problems || []).filter(p => {
      if (!q) return true;
      const hay = `${p.title} ${p.topic || ""} ${p.statementMd || ""} ${p.solutionMd || ""} ${p.timeMd || ""} ${p.spaceMd || ""}`.toLowerCase();
      return hay.includes(q);
    });

    const cardsHtml = list.length ? list.map(p => {
      const lvl = getLevel(sub.id, p.id);
      const userNote = getNote(sub.id, p.id);
      const timeHtml = p.timeMd ? renderMdInlineOrBlock(p.timeMd).replace(/^<div class="md-content"><p>|<\/p><\/div>$/g, "") : "";
      const spaceHtml = p.spaceMd ? renderMdInlineOrBlock(p.spaceMd).replace(/^<div class="md-content"><p>|<\/p><\/div>$/g, "") : "";
      const solHtml = renderMdInlineOrBlock(p.solutionMd, { hideProofs: false, hideCode: probFilters.hideCode });

      const complexityBar = (timeHtml || spaceHtml) ? `
        <div class="prob-complexity-bar">
          ${timeHtml ? `<span class="complexity-pill">⏱ <strong>Время:</strong> ${timeHtml}</span>` : ""}
          ${spaceHtml ? `<span class="complexity-pill">💾 <strong>Память:</strong> ${spaceHtml}</span>` : ""}
        </div>
      ` : "";

      return `
        <article class="card" data-level="${lvl}">
          <div class="card-head" data-toggle-body="${p.id}">
            <div class="card-title-wrap">
              <div class="card-meta">
                <span class="badge badge-thm">${escapeHtml(p.badge || "Задача")}</span>
                ${!probFilters.hideSolutions && p.topic ? `<span class="badge badge-page">${escapeHtml(p.topic)}</span>` : ""}
              </div>
              <h3 class="card-title">${escapeHtml(p.title)}</h3>
            </div>
            ${renderRatingButtons(sub.id, p.id)}
          </div>
          <div class="card-body" id="body-${p.id}">
            <div class="problem-statement-box">
              <div class="problem-statement-label">📌 Условие задачи</div>
              ${renderMdInlineOrBlock(p.statementMd)}
            </div>
            ${probFilters.hideSolutions ? `
              <details class="proof-spoiler" style="margin-top:12px;">
                <summary>💡 Показать идею, сложность и решение <span class="spoiler-sub">(сначала попробуй придумать сам!)</span></summary>
                <div class="proof-inner">
                  ${p.topic ? `<div style="margin-bottom:8px;"><span class="badge badge-page">Тема: ${escapeHtml(p.topic)}</span></div>` : ""}
                  ${complexityBar}
                  ${solHtml}
                </div>
              </details>
            ` : `
              ${complexityBar}
              ${solHtml}
            `}
            <div class="user-note-wrap">
              <input type="text" class="user-note-input" data-note-id="${p.id}" value="${escapeHtml(userNote)}" placeholder="✏️ Твоя личная заметка к задаче (сохраняется автоматически)...">
            </div>
          </div>
        </article>
      `;
    }).join("") : `<div class="card" style="text-align:center;color:var(--muted);">По запросу ничего не найдено.</div>`;

    return `
      <div style="margin-bottom:12px;">
        <h3 style="margin:0 0 4px;">🧩 Реальные задачи к экзамену (${(data.problems || []).length})</h3>
        <p class="muted-sm" style="margin:0;">На экзамене дают <strong>1 вопрос теории + 1 задачу</strong>. Включи «Скрыть решения», чтобы потренироваться решать на листке без подсказок.</p>
      </div>
      <div class="controls">
        <input type="text" class="text-input search-input" id="probSearch" value="${escapeHtml(probFilters.search)}" placeholder="Поиск по условию, идее, теме, сложности...">
        <label class="toggle-chip">
          <input type="checkbox" id="hideSolutionsCb" ${probFilters.hideSolutions ? "checked" : ""}> 🙈 Скрыть решения (тренировка)
        </label>
        <label class="toggle-chip">
          <input type="checkbox" id="hideProbCodeCb" ${probFilters.hideCode ? "checked" : ""}> 💻 Скрыть только код
        </label>
      </div>
      <div class="item-list">${cardsHtml}</div>
    `;
  }

  // --- TAB: FIXES ---
  function buildFixesTabHtml(data) {
    return `
      <div style="margin-bottom:14px;">
        <h3 style="margin:0 0 6px;">⚠️ Поправки к конспекту (${data.fixes.length})</h3>
        <p class="muted-sm">Мелкие описки из рукописи, за которые преподаватели обычно снимают баллы на письменном опросе.</p>
      </div>
      <div class="diff-grid">
        ${data.fixes.map((f, i) => `
          <div class="diff-card">
            <div class="card-meta">
              <span class="badge badge-warn">Поправка #${i + 1}</span>
              <span class="badge badge-page">${escapeHtml(f.page)}</span>
              <strong style="font-size:15px;">${escapeHtml(f.topic)}</strong>
            </div>
            <div class="diff-cols">
              <div class="diff-bad">
                <div style="font-size:11.5px;font-weight:700;text-transform:uppercase;color:var(--red);margin-bottom:4px;">✕ Как в тетради</div>
                ${f.bad}
              </div>
              <div class="diff-good">
                <div style="font-size:11.5px;font-weight:700;text-transform:uppercase;color:var(--green);margin-bottom:4px;">✓ Как правильно писать</div>
                ${f.good}
              </div>
            </div>
          </div>
        `).join("")}
      </div>
    `;
  }

  // ===== SUBJECT EVENTS =====
  function bindSubjectEvents() {
    const rawSub = subjectsCatalog.find(s => s.id === currentView.subjectId);
    const sub = getSubjectEffective(rawSub);
    const data = loadedSubjects[sub.id];

    document.getElementById("editCurrentSubBtn").addEventListener("click", () => openSubjectEditModal(sub.id));

    document.querySelectorAll("[data-sub-tab]").forEach(btn => {
      btn.addEventListener("click", () => {
        if (currentView.tab === "quiz" && quizState.active && !quizState.finished) {
          if (!confirm("Выйти из текущего пробного билета?")) return;
          clearInterval(quizState.timer);
          quizState.active = false;
        }
        currentView.tab = btn.dataset.subTab;
        if (currentView.tab === "cards") rebuildDeck(sub, data, false);
        syncHash();
        render();
      });
    });

    if (currentView.tab === "ref") {
      const sInp = document.getElementById("refSearch");
      sInp.addEventListener("input", e => {
        const pos = e.target.selectionStart;
        uiFilters.search = e.target.value;
        render();
        const el = document.getElementById("refSearch");
        if (el) { el.focus(); el.setSelectionRange(pos, pos); }
      });
      document.getElementById("refModule").addEventListener("change", e => { uiFilters.module = e.target.value; render(); });
      const rt = document.getElementById("refType");
      if (rt) rt.addEventListener("change", e => { uiFilters.type = e.target.value; render(); });
      const rp = document.getElementById("refProb");
      if (rp) rp.addEventListener("change", e => { uiFilters.prob = e.target.value; render(); });
      document.getElementById("refStatus").addEventListener("change", e => { uiFilters.status = e.target.value; render(); });
      document.getElementById("starredOnlyCb").addEventListener("change", e => { uiFilters.starredOnly = e.target.checked; render(); });
      const hp = document.getElementById("hideProofsCb");
      if (hp) hp.addEventListener("change", e => { uiFilters.hideProofs = e.target.checked; render(); });
      const hc = document.getElementById("hideCodeCb");
      if (hc) hc.addEventListener("change", e => { uiFilters.hideCode = e.target.checked; render(); });
      document.getElementById("toggleAllBtn").addEventListener("click", () => { uiFilters.collapsed = !uiFilters.collapsed; render(); });

      document.querySelectorAll("[data-toggle-body]").forEach(el => {
        el.addEventListener("click", () => {
          const body = document.getElementById("body-" + el.dataset.toggleBody);
          if (body) body.classList.toggle("collapsed");
        });
      });
      document.querySelectorAll("[data-rate-id]").forEach(btn => {
        btn.addEventListener("click", () => {
          setLevel(sub.id, btn.dataset.rateId, Number(btn.dataset.rateLvl), true);
          render();
        });
      });
      document.querySelectorAll("[data-star-id]").forEach(btn => {
        btn.addEventListener("click", () => {
          toggleStar(sub.id, btn.dataset.starId);
          render();
        });
      });
      document.querySelectorAll("[data-note-id]").forEach(inp => {
        inp.addEventListener("change", () => {
          setNote(sub.id, inp.dataset.noteId, inp.value);
          showToast("📝 Пометка сохранена");
        });
      });
    } else if (currentView.tab === "summary") {
      const sInp = document.getElementById("summarySearch");
      if (sInp) {
        sInp.addEventListener("input", e => {
          const pos = e.target.selectionStart;
          summaryFilters.search = e.target.value;
          render();
          const el = document.getElementById("summarySearch");
          if (el) { el.focus(); el.setSelectionRange(pos, pos); }
        });
      }
      const sMod = document.getElementById("summaryModule");
      if (sMod) sMod.addEventListener("change", e => { summaryFilters.module = e.target.value; render(); });
      const hsp = document.getElementById("hideSummaryPointsCb");
      if (hsp) hsp.addEventListener("change", e => { summaryFilters.hidePoints = e.target.checked; render(); });

      document.querySelectorAll("[data-toggle-body]").forEach(el => {
        el.addEventListener("click", () => {
          const body = document.getElementById("body-" + el.dataset.toggleBody);
          if (body) body.classList.toggle("collapsed");
        });
      });
      document.querySelectorAll("[data-jump-check]").forEach(btn => {
        btn.addEventListener("click", () => {
          const tid = btn.dataset.jumpCheck;
          checkFilters.search = "";
          checkFilters.module = "all";
          checkFilters.ticket = tid;
          checkFilters.randomItem = null;
          currentView.tab = "check";
          syncHash();
          render();
          window.scrollTo({ top: 0, behavior: "smooth" });
        });
      });
      document.querySelectorAll("[data-jump-ticket]").forEach(btn => {
        btn.addEventListener("click", () => {
          const tid = btn.dataset.jumpTicket;
          uiFilters.search = "";
          uiFilters.module = "all";
          uiFilters.type = "all";
          uiFilters.prob = "all";
          uiFilters.status = "all";
          uiFilters.starredOnly = false;
          uiFilters.collapsed = false;
          currentView.tab = "ref";
          syncHash();
          render();
          requestAnimationFrame(() => {
            const bodyEl = document.getElementById("body-" + tid);
            const cardEl = bodyEl ? bodyEl.closest(".card") : null;
            if (cardEl) cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
          });
        });
      });
      document.querySelectorAll("[data-rate-id]").forEach(btn => {
        btn.addEventListener("click", () => {
          setLevel(sub.id, btn.dataset.rateId, Number(btn.dataset.rateLvl), true);
          render();
        });
      });
      document.querySelectorAll("[data-star-id]").forEach(btn => {
        btn.addEventListener("click", () => {
          toggleStar(sub.id, btn.dataset.starId);
          render();
        });
      });
    } else if (currentView.tab === "check") {
      const cInp = document.getElementById("checkSearch");
      if (cInp) {
        cInp.addEventListener("input", e => {
          const pos = e.target.selectionStart;
          checkFilters.search = e.target.value;
          render();
          const el = document.getElementById("checkSearch");
          if (el) { el.focus(); el.setSelectionRange(pos, pos); }
        });
      }
      const cMod = document.getElementById("checkModule");
      if (cMod) cMod.addEventListener("change", e => { checkFilters.module = e.target.value; checkFilters.ticket = "all"; render(); });
      const cTic = document.getElementById("checkTicket");
      if (cTic) cTic.addEventListener("change", e => { checkFilters.ticket = e.target.value; render(); });
      const cAll = document.getElementById("checkShowAllCb");
      if (cAll) cAll.addEventListener("change", e => { checkFilters.showAllAnswers = e.target.checked; render(); });

      const rndBtn = document.getElementById("startRandomQBtn");
      if (rndBtn) rndBtn.addEventListener("click", () => { checkFilters.randomItem = pickRandomCheckQuestion(data); render(); });
      const nextRnd = document.getElementById("nextRandomQBtn");
      if (nextRnd) nextRnd.addEventListener("click", () => { checkFilters.randomItem = pickRandomCheckQuestion(data); render(); });
      const closeRnd = document.getElementById("closeRandomQBtn");
      if (closeRnd) closeRnd.addEventListener("click", () => { checkFilters.randomItem = null; render(); });

      document.querySelectorAll("[data-qa-done]").forEach(btn => {
        btn.addEventListener("click", () => {
          const k = btn.dataset.qaDone;
          checkFilters.doneMap[k] = !checkFilters.doneMap[k];
          render();
        });
      });
      document.querySelectorAll("[data-toggle-body]").forEach(el => {
        el.addEventListener("click", () => {
          const body = document.getElementById("body-" + el.dataset.toggleBody);
          if (body) body.classList.toggle("collapsed");
        });
      });
      document.querySelectorAll("[data-jump-ticket]").forEach(btn => {
        btn.addEventListener("click", () => {
          const tid = btn.dataset.jumpTicket;
          uiFilters.search = "";
          uiFilters.module = "all";
          uiFilters.type = "all";
          uiFilters.prob = "all";
          uiFilters.status = "all";
          uiFilters.starredOnly = false;
          uiFilters.collapsed = false;
          currentView.tab = "ref";
          syncHash();
          render();
          requestAnimationFrame(() => {
            const bodyEl = document.getElementById("body-" + tid);
            const cardEl = bodyEl ? bodyEl.closest(".card") : null;
            if (cardEl) cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
          });
        });
      });
      document.querySelectorAll("[data-rate-id]").forEach(btn => {
        btn.addEventListener("click", () => {
          setLevel(sub.id, btn.dataset.rateId, Number(btn.dataset.rateLvl), true);
          render();
        });
      });
      document.querySelectorAll("[data-star-id]").forEach(btn => {
        btn.addEventListener("click", () => {
          toggleStar(sub.id, btn.dataset.starId);
          render();
        });
      });
    } else if (currentView.tab === "problems") {
      const pInp = document.getElementById("probSearch");
      if (pInp) {
        pInp.addEventListener("input", e => {
          const pos = e.target.selectionStart;
          probFilters.search = e.target.value;
          render();
          const el = document.getElementById("probSearch");
          if (el) { el.focus(); el.setSelectionRange(pos, pos); }
        });
      }
      const hs = document.getElementById("hideSolutionsCb");
      if (hs) hs.addEventListener("change", e => { probFilters.hideSolutions = e.target.checked; render(); });
      const hpc = document.getElementById("hideProbCodeCb");
      if (hpc) hpc.addEventListener("change", e => { probFilters.hideCode = e.target.checked; render(); });

      document.querySelectorAll("[data-toggle-body]").forEach(el => {
        el.addEventListener("click", () => {
          const body = document.getElementById("body-" + el.dataset.toggleBody);
          if (body) body.classList.toggle("collapsed");
        });
      });
      document.querySelectorAll("[data-rate-id]").forEach(btn => {
        btn.addEventListener("click", () => {
          setLevel(sub.id, btn.dataset.rateId, Number(btn.dataset.rateLvl), true);
          render();
        });
      });
      document.querySelectorAll("[data-star-id]").forEach(btn => {
        btn.addEventListener("click", () => {
          toggleStar(sub.id, btn.dataset.starId);
          render();
        });
      });
      document.querySelectorAll("[data-note-id]").forEach(inp => {
        inp.addEventListener("change", () => {
          setNote(sub.id, inp.dataset.noteId, inp.value);
          showToast("📝 Пометка сохранена");
        });
      });
    } else if (currentView.tab === "cards") {
      document.getElementById("fcModule").addEventListener("change", e => { fcState.module = e.target.value; fcState.idx = 0; fcState.revealed = false; fcState.hintShown = false; rebuildDeck(sub, data, false); render(); });
      const ft = document.getElementById("fcType");
      if (ft) ft.addEventListener("change", e => { fcState.type = e.target.value; fcState.idx = 0; fcState.revealed = false; fcState.hintShown = false; rebuildDeck(sub, data, false); render(); });
      const fp = document.getElementById("fcProb");
      if (fp) fp.addEventListener("change", e => { fcState.prob = e.target.value; fcState.idx = 0; fcState.revealed = false; fcState.hintShown = false; rebuildDeck(sub, data, false); render(); });
      document.getElementById("fcFilter").addEventListener("change", e => { fcState.filter = e.target.value; fcState.idx = 0; fcState.revealed = false; fcState.hintShown = false; rebuildDeck(sub, data, false); render(); });
      document.getElementById("fcSmartCb").addEventListener("change", e => { fcState.smartOrder = e.target.checked; fcState.idx = 0; fcState.revealed = false; fcState.hintShown = false; rebuildDeck(sub, data, false); render(); });
      document.getElementById("fcShuffleBtn").addEventListener("click", () => { fcState.idx = 0; fcState.revealed = false; fcState.hintShown = false; rebuildDeck(sub, data, true); render(); });

      const sb = document.getElementById("fcStarBtn");
      if (sb && fcState.deck[fcState.idx]) {
        sb.addEventListener("click", () => { toggleStar(sub.id, fcState.deck[fcState.idx].id); render(); });
      }
      const hb = document.getElementById("fcHintBtn");
      if (hb) hb.addEventListener("click", () => { fcState.hintShown = !fcState.hintShown; render(); });
      const rb = document.getElementById("fcRevealBtn");
      if (rb) rb.addEventListener("click", () => { fcState.revealed = true; render(); });
      const pb = document.getElementById("fcPrevBtn");
      if (pb) pb.addEventListener("click", () => moveCard(-1));
      const nb = document.getElementById("fcNextBtn");
      if (nb) nb.addEventListener("click", () => moveCard(1));
      document.querySelectorAll("[data-fc-rate]").forEach(b => {
        b.addEventListener("click", () => rateCard(sub, data, Number(b.dataset.fcRate)));
      });
    } else if (currentView.tab === "quiz") {
      if (!quizState.active) {
        document.getElementById("startQuizBtn").addEventListener("click", () => startQuiz(sub, data));
      } else {
        const pauseBtn = document.getElementById("quizPauseBtn");
        if (pauseBtn) pauseBtn.addEventListener("click", () => { quizState.paused = !quizState.paused; render(); });
        const finBtn = document.getElementById("finishQuizBtn");
        if (finBtn) finBtn.addEventListener("click", () => finishQuiz(sub, false));
        document.getElementById("cancelQuizBtn").addEventListener("click", () => {
          clearInterval(quizState.timer);
          quizState.active = false;
          render();
        });
        document.querySelectorAll(".quiz-textarea").forEach((ta, i) => {
          ta.addEventListener("input", () => { quizState.items[i]._draft = ta.value; });
        });
        if (quizState.finished) {
          document.querySelectorAll(".rubric-cb").forEach(cb => cb.addEventListener("change", () => recalcQuizScore(sub, false)));
          recalcQuizScore(sub, false);
        }
      }
    } else if (currentView.tab === "stats") {
      document.querySelectorAll("[data-jump-item]").forEach(btn => {
        btn.addEventListener("click", () => {
          uiFilters.search = btn.dataset.jumpItem;
          currentView.tab = "ref";
          syncHash();
          render();
        });
      });
    }
  }

  function moveCard(delta) {
    if (!fcState.deck.length) return;
    fcState.idx = (fcState.idx + delta + fcState.deck.length) % fcState.deck.length;
    fcState.revealed = false;
    fcState.hintShown = false;
    render();
  }

  function rateCard(sub, data, lvl) {
    if (!fcState.deck.length) return;
    const it = fcState.deck[fcState.idx];
    setLevel(sub.id, it.id, lvl, false);

    const shouldRemove =
      (fcState.filter === "weak" && lvl >= 4) ||
      (fcState.filter === "red" && lvl > 2) ||
      (fcState.filter === "yellow" && lvl !== 3);

    if (shouldRemove) {
      fcState.deck.splice(fcState.idx, 1);
      if (fcState.idx >= fcState.deck.length) fcState.idx = 0;
    } else {
      fcState.idx = (fcState.idx + 1) % fcState.deck.length;
    }
    fcState.revealed = false;
    fcState.hintShown = false;
    render();
  }

  function startQuiz(sub, data) {
    const checkedMods = Array.from(document.querySelectorAll(".qmod-cb:checked")).map(cb => Number(cb.value));
    if (!checkedMods.length) { showToast("Выбери хотя бы одну тему!"); return; }
    const pool = data.items.filter(it => checkedMods.includes(it.module));
    const presetId = document.getElementById("quizPreset").value;
    const presetObj = getPresetsForSubject(data).find(p => p.id === presetId) || { minutes: 10, label: "Билет" };

    let picked = [];
    let hideProofs = false, hideCode = false;
    if (data.mode === "tickets") {
      if (presetId === "hot3") {
        const hot = pool.filter(it => it.examProb === "high");
        picked = sample(hot.length ? hot : pool, Math.min(3, (hot.length || pool.length)));
        hideProofs = true;
      } else if (presetId === "t1") picked = sample(pool, 1);
      else if (presetId === "t2") picked = sample(pool, 2);
      else if (presetId === "t3") { picked = sample(pool, 3); hideProofs = true; hideCode = true; }
      else if (presetId === "weak") {
        const weak = pool.filter(it => getLevel(sub.id, it.id) < 4);
        picked = sample(weak.length ? weak : pool, Math.min(2, weak.length || pool.length));
      }
    } else {
      const defs = pool.filter(it => it.type === "def");
      const nonDefs = pool.filter(it => it.type !== "def");
      if (presetId === "std") picked = [...sample(defs, 2), ...sample(nonDefs, 2)];
      else if (presetId === "ext") picked = [...sample(defs, 3), ...sample(nonDefs, 3)];
      else if (presetId === "defs") picked = sample(defs, 4);
      else if (presetId === "thms") picked = sample(nonDefs, 4);
      else if (presetId === "weak") {
        const weak = pool.filter(it => getLevel(sub.id, it.id) < 4);
        picked = sample(weak.length ? weak : pool, Math.min(4, weak.length || pool.length));
      }
    }

    if (!picked.length) { showToast("Нет подходящих вопросов для этого режима."); return; }

    quizState = {
      active: true,
      finished: false,
      paused: false,
      items: picked.map(x => ({ ...x, _draft: "" })),
      seconds: presetObj.minutes * 60,
      timer: null,
      title: `Билет №${Math.floor(Math.random() * 90) + 10} (${picked.length} вопр.)`,
      preset: presetObj.label,
      hideProofs,
      hideCode,
      savedHistory: false
    };

    render();
    quizState.timer = setInterval(() => {
      if (!quizState.active || quizState.paused || quizState.finished) return;
      if (quizState.seconds > 0) {
        quizState.seconds--;
        const el = document.getElementById("quizTimer");
        if (el) {
          el.textContent = formatTime(quizState.seconds);
          el.classList.toggle("warn", quizState.seconds <= 180 && quizState.seconds > 60);
          el.classList.toggle("danger", quizState.seconds <= 60);
        }
      } else {
        finishQuiz(sub, true);
      }
    }, 1000);
  }

  function finishQuiz(sub, timeUp) {
    clearInterval(quizState.timer);
    quizState.finished = true;
    render();
    recalcQuizScore(sub, timeUp);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function ratioToLevel(ratio) {
    if (ratio >= 0.99) return 5;
    if (ratio >= 0.70) return 4;
    if (ratio >= 0.40) return 3;
    if (ratio > 0) return 2;
    return 1;
  }

  function recalcQuizScore(sub, timeUp) {
    const cbs = Array.from(document.querySelectorAll(".rubric-cb"));
    const total = cbs.length;
    const checked = cbs.filter(c => c.checked).length;
    const score10 = total ? ((checked / total) * 10).toFixed(1) : "0.0";
    const pct = total ? Math.round((checked / total) * 100) : 0;

    let verdict = "Отмечай галочками критерии ниже, чтобы оценить свой ответ.";
    if (checked > 0) {
      if (pct >= 90) verdict = "🔥 Отличный уровень — уверенная оценка 5!";
      else if (pct >= 70) verdict = "👍 Хорошо (уровень 4)! Докрути мелкие детали.";
      else if (pct >= 40) verdict = "🟡 Средне (уровень 3) — стоит ещё раз повторить.";
      else verdict = "🔴 Слабо (уровень 1–2) — обязательно разбери эти темы в карточках.";
    }

    const box = document.getElementById("quizScoreArea");
    if (!box) return;
    box.innerHTML = `
      <div class="score-banner">
        <div>
          <div class="muted-xs" style="margin:0;text-transform:uppercase;font-weight:700;">
            ${timeUp ? "⏰ Время вышло! Самопроверка" : "Самопроверка по критериям"}
          </div>
          <div class="score-big">${score10} / 10 <span style="font-size:15px;font-weight:600;color:var(--muted);">(${checked}/${total} критериев, ${pct}%)</span></div>
          <div style="font-size:13.5px;margin-top:4px;">${verdict}</div>
        </div>
        <div class="btn-row">
          <button class="btn btn-amber" id="saveQuizOutcomeBtn">💾 Сохранить и выставить оценки 1–5</button>
          <button class="btn btn-primary" id="newQuizBtn">🔄 Новый билет</button>
        </div>
      </div>
    `;

    document.getElementById("saveQuizOutcomeBtn").addEventListener("click", () => {
      quizState.items.forEach((it, idx) => {
        const qCbs = Array.from(document.querySelectorAll(`.rubric-cb[data-q="${idx}"]`));
        const okCount = qCbs.filter(c => c.checked).length;
        const ratio = qCbs.length ? okCount / qCbs.length : 0;
        setLevel(sub.id, it.id, ratioToLevel(ratio), false);
      });
      if (!quizState.savedHistory) {
        state.history.unshift({
          date: new Date().toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }),
          subjectId: sub.id,
          score: score10,
          total,
          pct,
          label: quizState.title
        });
        if (state.history.length > 50) state.history.length = 50;
        quizState.savedHistory = true;
        logActivity(3);
        saveLocal(true);
      }
      showToast("✅ Результат сохранён, оценки 1–5 обновлены!");
    });

    document.getElementById("newQuizBtn").addEventListener("click", () => {
      quizState.active = false;
      render();
    });
  }

  // ===== MODALS & LIGHTBOX =====
  function openSyncModal() {
    document.getElementById("syncKey").value = syncCfg.profile || "";
    updateModalStatusText();
    document.getElementById("syncModal").classList.add("open");
  }
  function closeSyncModal() { document.getElementById("syncModal").classList.remove("open"); }

  function openSubjectEditModal(subjectId) {
    editingSubjectId = subjectId;
    const raw = subjectsCatalog.find(s => s.id === subjectId);
    if (!raw) return;
    const eff = getSubjectEffective(raw);
    document.getElementById("subEditTitle").textContent = "Настройка: " + eff.name;
    document.getElementById("subEditName").value = eff.name;
    document.getElementById("subEditDate").value = eff.examDate || "";
    document.getElementById("subEditNote").value = eff.note || "";
    document.getElementById("subjectEditModal").classList.add("open");
  }
  function closeSubjectEditModal() { document.getElementById("subjectEditModal").classList.remove("open"); }

  function openLightbox(src, caption) {
    const lb = document.getElementById("imgLightbox");
    document.getElementById("lightboxImg").src = src;
    document.getElementById("lightboxCaption").textContent = caption || "";
    lb.classList.add("open");
  }
  function closeLightbox() {
    const lb = document.getElementById("imgLightbox");
    lb.classList.remove("open");
    document.getElementById("lightboxImg").src = "";
  }

  // ===== GLOBAL EVENTS & INIT =====
  function initTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark") document.documentElement.setAttribute("data-theme", "dark");
    updateThemeIcon();
  }
  function updateThemeIcon() {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    document.getElementById("themeToggle").textContent = isDark ? "☀️" : "🌙";
  }

  function bindGlobalEvents() {
    document.getElementById("goHomeBtn").addEventListener("click", goHome);
    document.getElementById("navHomeBtn").addEventListener("click", goHome);
    document.getElementById("syncBtn").addEventListener("click", openSyncModal);
    document.getElementById("closeSyncModal").addEventListener("click", closeSyncModal);
    document.getElementById("syncModal").addEventListener("click", e => { if (e.target.id === "syncModal") closeSyncModal(); });

    document.getElementById("closeSubEditModal").addEventListener("click", closeSubjectEditModal);
    document.getElementById("cancelSubEditBtn").addEventListener("click", closeSubjectEditModal);
    document.getElementById("subjectEditModal").addEventListener("click", e => { if (e.target.id === "subjectEditModal") closeSubjectEditModal(); });
    document.getElementById("saveSubEditBtn").addEventListener("click", () => {
      if (!editingSubjectId) return;
      state.subjectMeta[editingSubjectId] = {
        name: document.getElementById("subEditName").value.trim(),
        examDate: document.getElementById("subEditDate").value,
        note: document.getElementById("subEditNote").value.trim()
      };
      saveLocal(true);
      closeSubjectEditModal();
      render();
      showToast("✅ Настройки предмета сохранены");
    });

    document.getElementById("themeToggle").addEventListener("click", () => {
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      const next = isDark ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem(THEME_KEY, next);
      updateThemeIcon();
    });

    // Delegated click for Code Copy & Diagram Zoom Lightbox
    document.addEventListener("click", async e => {
      const copyBtn = e.target.closest("[data-copy-code]");
      if (copyBtn) {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(decodeURIComponent(copyBtn.dataset.copyCode));
          const old = copyBtn.textContent;
          copyBtn.textContent = "✓ Скопировано";
          setTimeout(() => { copyBtn.textContent = old; }, 1400);
        } catch {
          showToast("Не удалось скопировать код");
        }
        return;
      }
      const zoomImg = e.target.closest("[data-zoom-src]");
      if (zoomImg) {
        e.stopPropagation();
        openLightbox(zoomImg.dataset.zoomSrc, zoomImg.dataset.zoomAlt);
      }
    });

    document.getElementById("imgLightbox").addEventListener("click", closeLightbox);
    document.getElementById("closeLightboxBtn").addEventListener("click", closeLightbox);

    // Scroll-to-top button
    const topBtn = document.getElementById("scrollTopBtn");
    window.addEventListener("scroll", () => {
      topBtn.classList.toggle("show", window.scrollY > 420);
    }, { passive: true });
    topBtn.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));

    // Sync modal actions
    document.getElementById("syncNowBtn").addEventListener("click", () => pullServer(false, false));
    document.getElementById("syncSaveProfileBtn").addEventListener("click", async () => {
      const nextProf = document.getElementById("syncKey").value.trim();
      syncCfg.profile = nextProf;
      localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));
      await pullServer(false, true);
      updateModalStatusText();
    });

    document.getElementById("downloadJsonBtn").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `session-hub-backup-${todayKey(0)}.json`;
      a.click();
    });

    document.getElementById("uploadJsonInput").addEventListener("change", e => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          state = sanitizeState(JSON.parse(String(reader.result || "{}")));
          saveLocal(true);
          render();
          closeSyncModal();
          showToast("📥 Бэкап загружен и синхронизирован!");
        } catch {
          showToast("❌ Ошибка чтения JSON-файла");
        }
        e.target.value = "";
      };
      reader.readAsText(file);
    });

    document.getElementById("resetProgressBtn").addEventListener("click", () => {
      if (!confirm("Точно сбросить весь прогресс и историю на всех устройствах?")) return;
      state = defaultState();
      saveLocal(true);
      render();
      closeSyncModal();
      showToast("Прогресс сброшен");
    });

    // Hash back/forward navigation
    window.addEventListener("hashchange", () => {
      applyHashRoute();
      render();
    });

    // Auto-pull when user switches back to tab / unlocks phone
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") pullServer(true, false);
    });
    window.addEventListener("focus", () => pullServer(true, false));
    setInterval(() => {
      if (document.visibilityState === "visible" && !quizState.active && !isUserTyping()) {
        pullServer(true, false);
      }
    }, 20000);

    // Keyboard shortcuts (Esc for lightbox/modals, Space & 1..5 for flashcards)
    document.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        closeLightbox();
        closeSyncModal();
        closeSubjectEditModal();
        return;
      }
      if (currentView.page !== "subject" || currentView.tab !== "cards") return;
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      const rawSub = subjectsCatalog.find(s => s.id === currentView.subjectId);
      const data = loadedSubjects[currentView.subjectId];
      if (!rawSub || !data) return;

      if (e.code === "Space") {
        e.preventDefault();
        if (!fcState.revealed) { fcState.revealed = true; render(); }
      } else if (e.key === "ArrowRight") {
        moveCard(1);
      } else if (e.key === "ArrowLeft") {
        moveCard(-1);
      } else if (fcState.revealed && /^[1-5]$/.test(e.key)) {
        rateCard(rawSub, data, Number(e.key));
      }
    });
  }

  async function boot() {
    initTheme();
    loadLocal();
    bindGlobalEvents();
    try {
      await loadCatalog();
      applyHashRoute();
      render();
      window.addEventListener("load", () => {
        if (window.katex) render();
      });
      await pullServer(true, false);
    } catch (e) {
      document.getElementById("appRoot").innerHTML = `
        <div class="hero-card" style="text-align:center;">
          <h3>Не удалось загрузить данные</h3>
          <p class="muted-sm">${escapeHtml(e.message)}</p>
        </div>
      `;
    }
  }

  boot();
})();
