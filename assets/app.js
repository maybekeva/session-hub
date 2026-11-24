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

  // Persistent user state (synced to Gist / Exportable)
  function defaultState() {
    return {
      updatedAt: 0,
      statuses: {},        // key: `${subjectId}:${itemId}` -> "known" | "review" | "hard"
      notes: {},           // key: `${subjectId}:${itemId}` -> string
      subjectMeta: {},     // key: subjectId -> { name?, examDate?, note? }
      activity: {},        // key: "YYYY-MM-DD" -> integer actions count
      history: []          // [{ date, subjectId, score, total, pct, label }]
    };
  }

  let state = defaultState();
  let syncCfg = { token: "", gistId: "" };
  let subjectsCatalog = [];
  let loadedSubjects = {}; // subjectId -> full subject JSON
  let syncTimer = null;

  // UI view state
  let currentView = { page: "home", subjectId: null, tab: "ref" };
  let uiFilters = { search: "", module: "all", type: "all", status: "all", collapsed: false, hideProofs: false };
  let fcState = { deck: [], idx: 0, revealed: false, hintShown: false, module: "all", type: "all", onlyWeak: false };
  let quizState = { active: false, finished: false, paused: false, items: [], seconds: 600, timer: null, title: "", preset: "std", hideProofs: false };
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
    el._t = setTimeout(() => el.classList.remove("show"), 2600);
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

  // ===== PERSISTENCE & CLOUD SYNC =====
  function loadLocal() {
    try {
      const raw = JSON.parse(localStorage.getItem(STATE_KEY) || "null");
      if (raw && typeof raw === "object") state = { ...defaultState(), ...raw };
    } catch {}
    try {
      const s = JSON.parse(localStorage.getItem(SYNC_KEY) || "null");
      if (s && typeof s === "object") syncCfg = { token: s.token || "", gistId: s.gistId || "" };
    } catch {}
  }

  function saveLocal(triggerSync = true) {
    state.updatedAt = Date.now();
    try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch {}
    if (triggerSync && syncCfg.token && syncCfg.gistId) {
      clearTimeout(syncTimer);
      setSyncIndicator("busy", "Сохранение...");
      syncTimer = setTimeout(() => pushGist(true), 1200);
    }
  }

  function logActivity(weight = 1) {
    const k = todayKey(0);
    state.activity[k] = (state.activity[k] || 0) + weight;
  }

  function itemKey(subjectId, itemId) { return `${subjectId}:${itemId}`; }
  function getStatus(subjectId, itemId) { return state.statuses[itemKey(subjectId, itemId)] || "unseen"; }
  function setStatus(subjectId, itemId, st, toggle = true) {
    const k = itemKey(subjectId, itemId);
    if (toggle && state.statuses[k] === st) delete state.statuses[k];
    else state.statuses[k] = st;
    logActivity(1);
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
      else if (i === 0) continue; // Allow streak to stay alive if haven't studied yet today
      else break;
    }
    return streak;
  }

  function setSyncIndicator(status, label) {
    const dot = document.getElementById("syncDot");
    const lbl = document.getElementById("syncBtnLabel");
    dot.className = "sync-dot" + (status ? " " + status : "");
    if (label) lbl.textContent = label;
  }

  async function pushGist(silent = false) {
    if (!syncCfg.token) return false;
    setSyncIndicator("busy", "Синк...");
    try {
      const payload = {
        description: "Session Hub — прогресс подготовки к сессии",
        public: false,
        files: { "session-hub-progress.json": { content: JSON.stringify(state, null, 2) } }
      };
      const url = syncCfg.gistId
        ? `https://api.github.com/gists/${encodeURIComponent(syncCfg.gistId)}`
        : "https://api.github.com/gists";
      const method = syncCfg.gistId ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: {
          "Authorization": `token ${syncCfg.token}`,
          "Accept": "application/vnd.github+json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!syncCfg.gistId && data.id) {
        syncCfg.gistId = data.id;
        localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));
        const gi = document.getElementById("gistId");
        if (gi) gi.value = data.id;
      }
      setSyncIndicator("ok", "В облаке ✓");
      if (!silent) showToast("☁️ Прогресс сохранён в приватный Gist!");
      return true;
    } catch (e) {
      setSyncIndicator("err", "Ошибка синка");
      if (!silent) showToast("Ошибка синхронизации: " + e.message);
      return false;
    }
  }

  async function pullGist(silent = false) {
    if (!syncCfg.token || !syncCfg.gistId) return false;
    setSyncIndicator("busy", "Загрузка...");
    try {
      const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(syncCfg.gistId)}`, {
        headers: {
          "Authorization": `token ${syncCfg.token}`,
          "Accept": "application/vnd.github+json"
        }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const file = data.files && data.files["session-hub-progress.json"];
      if (file && file.content) {
        const remote = JSON.parse(file.content);
        if ((remote.updatedAt || 0) >= (state.updatedAt || 0)) {
          state = { ...defaultState(), ...remote };
          localStorage.setItem(STATE_KEY, JSON.stringify(state));
          if (!silent) showToast("☁️ Прогресс обновлён из облака!");
          render();
        } else {
          // Local is newer -> push up
          await pushGist(true);
        }
      }
      setSyncIndicator("ok", "В облаке ✓");
      return true;
    } catch (e) {
      setSyncIndicator("err", "Ошибка синка");
      if (!silent) showToast("Не удалось загрузить из Gist: " + e.message);
      return false;
    }
  }

  // ===== DATA LOADING =====
  async function loadCatalog() {
    const res = await fetch("data/subjects.json");
    if (!res.ok) throw new Error("Не удалось загрузить data/subjects.json");
    subjectsCatalog = await res.json();
    // Preload all ready subjects in parallel so dashboard stats are accurate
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
    let known = 0, review = 0, hard = 0, unseen = 0;
    items.forEach(it => {
      const s = getStatus(subjectId, it.id);
      if (s === "known") known++;
      else if (s === "review") review++;
      else if (s === "hard") hard++;
      else unseen++;
    });
    return { total: items.length, known, review, hard, unseen };
  }

  function renderItemAnswer(item, hideProofs = false) {
    if (item.answerFormat === "markdown" && item.answerMd) {
      return window.SessionMarkdown.renderMarkdown(item.answerMd, {
        collapsibleProofs: true,
        hideProofs
      });
    }
    return item.answerHtml || "";
  }

  // ===== ROUTING & MAIN RENDER =====
  function goHome() {
    clearInterval(quizState.timer);
    quizState.active = false;
    currentView = { page: "home", subjectId: null, tab: "ref" };
    document.getElementById("navHomeBtn").style.display = "none";
    document.getElementById("topbarSubtitle").textContent = "Подготовка к сессии • 1 курс ПИ";
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openSubject(subjectId, tab = "ref") {
    const sub = subjectsCatalog.find(s => s.id === subjectId);
    if (!sub || !loadedSubjects[subjectId]) return;
    clearInterval(quizState.timer);
    quizState.active = false;
    currentView = { page: "subject", subjectId, tab };
    uiFilters = { search: "", module: "all", type: "all", status: "all", collapsed: false, hideProofs: false };
    fcState = { deck: [], idx: 0, revealed: false, hintShown: false, module: "all", type: "all", onlyWeak: false };
    document.getElementById("navHomeBtn").style.display = "";
    const eff = getSubjectEffective(sub);
    document.getElementById("topbarSubtitle").textContent = eff.name;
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
    let totalAll = 0, knownAll = 0, reviewAll = 0, hardAll = 0;
    subjectsCatalog.forEach(s => {
      const st = getSubjectStats(s.id);
      totalAll += st.total;
      knownAll += st.known;
      reviewAll += st.review;
      hardAll += st.hard;
    });
    const pctAll = totalAll ? Math.round((knownAll / totalAll) * 100) : 0;
    const streak = calcStreak();
    const todayActs = state.activity[todayKey(0)] || 0;

    // 21-day heatmap
    const hmCells = [];
    for (let i = 20; i >= 0; i--) {
      const k = todayKey(-i);
      const val = state.activity[k] || 0;
      const lvl = val >= 10 ? "l3" : val >= 4 ? "l2" : val >= 1 ? "l1" : "";
      hmCells.push(`<div class="hm-cell ${lvl} ${i === 0 ? "today" : ""}" title="${k}: ${val} действий"></div>`);
    }

    const cardsHtml = subjectsCatalog.map(rawSub => {
      const sub = getSubjectEffective(rawSub);
      const data = loadedSubjects[sub.id];
      const st = getSubjectStats(sub.id);
      const isReady = data && st.total > 0;
      const pct = st.total ? Math.round((st.known / st.total) * 100) : 0;
      const pKnown = st.total ? (st.known / st.total) * 100 : 0;
      const pRev = st.total ? (st.review / st.total) * 100 : 0;
      const pHard = st.total ? (st.hard / st.total) * 100 : 0;

      const dLeft = daysUntil(sub.examDate);
      let paceHtml = "";
      if (isReady) {
        const rem = st.total - st.known;
        if (rem === 0) {
          paceHtml = `🎉 <strong>Все ${st.total} вопросов выучены!</strong> Поддерживай форму в симуляторе.`;
        } else if (dLeft !== null && dLeft > 2) {
          const perDay = Math.ceil(rem / (dLeft - 2));
          paceHtml = `⏳ До экзамена <strong>${dLeft} дн.</strong> • Осталось ${rem} → темп: <strong>~${perDay} / день</strong>`;
        } else if (dLeft !== null && dLeft >= 0) {
          paceHtml = `🔥 До экзамена <strong>${dLeft} дн.</strong> • Осталось добить ${rem} шт.`;
        } else {
          paceHtml = `📅 Укажи дату экзамена (✏️), чтобы рассчитать темп подготовки.`;
        }
      } else {
        paceHtml = `📂 Пришли готовые билеты/конспекты — и предмет появится здесь за 2 минуты!`;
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
                <div class="progress-stacked">
                  <div class="ps-known" style="width:${pKnown}%"></div>
                  <div class="ps-review" style="width:${pRev}%"></div>
                  <div class="ps-hard" style="width:${pHard}%"></div>
                </div>
                <div class="sub-meta-row">
                  <span><strong>${pct}%</strong> готово (${st.known} из ${st.total})</span>
                  <span>🟡 ${st.review} &nbsp; 🔴 ${st.hard}</span>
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
                <button class="btn" data-open-sub="${sub.id}" data-tab="cards" title="Карточки">🃏</button>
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
          <h2>🎯 Общий прогресс к сессии</h2>
          <p class="muted-sm">Единый тренажёр по всем предметам: билеты, определения, доказательства под спойлером и симулятор экзамена.</p>
          <div class="progress-stacked" style="height:12px;">
            <div class="ps-known" style="width:${totalAll ? (knownAll/totalAll)*100 : 0}%"></div>
            <div class="ps-review" style="width:${totalAll ? (reviewAll/totalAll)*100 : 0}%"></div>
            <div class="ps-hard" style="width:${totalAll ? (hardAll/totalAll)*100 : 0}%"></div>
          </div>
          <div class="hero-stats">
            <div class="mini-stat"><div class="lbl">Готовность</div><div class="val" style="color:var(--green)">${pctAll}%</div></div>
            <div class="mini-stat"><div class="lbl">Выучено</div><div class="val">${knownAll}/${totalAll}</div></div>
            <div class="mini-stat"><div class="lbl">На повторе</div><div class="val" style="color:var(--amber)">${reviewAll + hardAll}</div></div>
            <div class="mini-stat"><div class="lbl">Серия дней</div><div class="val" style="color:var(--accent)">🔥 ${streak}</div></div>
          </div>
        </div>

        <div class="hero-card" style="display:flex;flex-direction:column;justify-content:space-between;">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <h3 style="margin:0;font-size:16px;">📅 Активность за 3 недели</h3>
              <span class="badge badge-def">Сегодня: ${todayActs}</span>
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
            <button class="btn btn-amber btn-sm" id="quickDrillWeakBtn">🔥 Повторить слабые места</button>
            <button class="btn btn-sm" id="heroSyncBtn">☁️ Облако / Бэкап</button>
          </div>
        </div>
      </section>

      <div class="section-head">
        <h3>Мои предметы на сессию (${subjectsCatalog.length})</h3>
        <span class="muted-xs" style="margin:0;">Нажми ✏️ на карточке, чтобы указать дату экзамена</span>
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
    document.getElementById("quickDrillWeakBtn").addEventListener("click", () => {
      // Find first ready subject with unlearned items
      for (const s of subjectsCatalog) {
        const st = getSubjectStats(s.id);
        if (st.total > 0 && st.known < st.total) {
          openSubject(s.id, "cards");
          fcState.onlyWeak = true;
          render();
          showToast(`Запущены невыученные вопросы: ${getSubjectEffective(s).name}`);
          return;
        }
      }
      showToast("🎉 Все доступные вопросы уже выучены!");
    });
  }

  // ===== SUBJECT WORKSPACE VIEW =====
  function buildSubjectHtml() {
    const rawSub = subjectsCatalog.find(s => s.id === currentView.subjectId);
    const sub = getSubjectEffective(rawSub);
    const data = loadedSubjects[sub.id];
    const st = getSubjectStats(sub.id);
    const pct = st.total ? Math.round((st.known / st.total) * 100) : 0;
    const hasFixes = Array.isArray(data.fixes) && data.fixes.length > 0;
    const dLeft = daysUntil(sub.examDate);

    let tabBody = "";
    if (currentView.tab === "ref") tabBody = buildRefTabHtml(sub, data);
    else if (currentView.tab === "cards") tabBody = buildCardsTabHtml(sub, data);
    else if (currentView.tab === "quiz") tabBody = buildQuizTabHtml(sub, data);
    else if (currentView.tab === "stats") tabBody = buildStatsTabHtml(sub, data);
    else if (currentView.tab === "fixes" && hasFixes) tabBody = buildFixesTabHtml(data);

    return `
      <section class="sub-banner">
        <div style="display:flex;gap:14px;align-items:center;">
          <div class="sub-icon" style="background:${sub.colorSoft};color:${sub.color};width:48px;height:48px;font-size:23px;">${sub.icon}</div>
          <div>
            <h2>${escapeHtml(sub.name)}</h2>
            <div class="muted-xs" style="margin:2px 0 0;">
              ${st.known} из ${st.total} выучено (${pct}%) • 🟡 ${st.review} повторить • 🔴 ${st.hard} сложно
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
        <button class="tab-btn ${currentView.tab==='cards'?'active':''}" data-sub-tab="cards">🃏 Карточки</button>
        <button class="tab-btn ${currentView.tab==='quiz'?'active':''}" data-sub-tab="quiz">⏱️ Симулятор билета</button>
        <button class="tab-btn ${currentView.tab==='stats'?'active':''}" data-sub-tab="stats">📊 Статистика</button>
        ${hasFixes ? `<button class="tab-btn ${currentView.tab==='fixes'?'active':''}" data-sub-tab="fixes">⚠️ Поправки (${data.fixes.length})</button>` : ""}
      </nav>

      <div id="subTabRoot">${tabBody}</div>
    `;
  }

  // --- TAB: REFERENCE ---
  function getFilteredItems(sub, data) {
    const q = uiFilters.search.trim().toLowerCase();
    return data.items.filter(it => {
      if (uiFilters.module !== "all" && String(it.module) !== uiFilters.module) return false;
      if (uiFilters.type !== "all" && it.type !== uiFilters.type) return false;
      const s = getStatus(sub.id, it.id);
      if (uiFilters.status !== "all" && s !== uiFilters.status) return false;
      if (q) {
        const hay = `${it.title} ${it.prompt || ""} ${it.hints || ""} ${it.answerMd || ""} ${it.answerHtml || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function buildRefTabHtml(sub, data) {
    const typesPresent = [...new Set(data.items.map(x => x.type))];
    const hasProofs = data.items.some(x => x.hasProofs);
    const filtered = getFilteredItems(sub, data);

    const cardsHtml = filtered.length ? filtered.map(it => {
      const s = getStatus(sub.id, it.id);
      const tl = TYPE_LABELS[it.type] || { text: it.type, cls: "badge-page" };
      const modObj = (data.modules || []).find(m => m.id === it.module);
      const userNote = getNote(sub.id, it.id);

      return `
        <article class="card" data-status="${s}">
          <div class="card-head" data-toggle-body="${it.id}">
            <div class="card-title-wrap">
              <div class="card-meta">
                <span class="badge ${tl.cls}">${tl.text}</span>
                ${it.badge ? `<span class="badge badge-page">${escapeHtml(it.badge)}</span>` : ""}
                ${modObj ? `<span class="badge badge-page">${escapeHtml(modObj.short || modObj.name)}</span>` : ""}
                ${it.examNote ? `<span class="badge badge-warn">Важно!</span>` : ""}
              </div>
              <h3 class="card-title">${escapeHtml(it.title)}</h3>
            </div>
            <div class="status-pills" onclick="event.stopPropagation()">
              <button class="pill ${s==='hard'?'active-hard':''}" data-mark-id="${it.id}" data-mark-st="hard">Не знаю</button>
              <button class="pill ${s==='review'?'active-review':''}" data-mark-id="${it.id}" data-mark-st="review">Повторить</button>
              <button class="pill ${s==='known'?'active-known':''}" data-mark-id="${it.id}" data-mark-st="known">Выучено ✓</button>
            </div>
          </div>
          <div class="card-body ${uiFilters.collapsed ? 'collapsed' : ''}" id="body-${it.id}">
            ${renderItemAnswer(it, uiFilters.hideProofs)}
            ${it.examNote ? `<div class="note-box">${it.examNote}</div>` : ""}
            ${it.criteria && it.criteria.length ? `
              <div class="criteria-box">
                <div class="criteria-title">Чек-лист самопроверки (что важно не забыть):</div>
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
        <input type="text" class="text-input search-input" id="refSearch" value="${escapeHtml(uiFilters.search)}" placeholder="Поиск по формулировкам, теоремам, словам...">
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
        <select class="filter-select" id="refStatus">
          <option value="all" ${uiFilters.status==='all'?'selected':''}>Любой статус</option>
          <option value="unseen" ${uiFilters.status==='unseen'?'selected':''}>Не начато</option>
          <option value="hard" ${uiFilters.status==='hard'?'selected':''}>Не знаю</option>
          <option value="review" ${uiFilters.status==='review'?'selected':''}>Повторить</option>
          <option value="known" ${uiFilters.status==='known'?'selected':''}>Выучено</option>
        </select>
        ${hasProofs ? `
          <label style="font-size:13px;display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:600;">
            <input type="checkbox" id="hideProofsCb" ${uiFilters.hideProofs?'checked':''}> Скрыть доказательства
          </label>
        ` : ""}
        <button class="btn btn-sm" id="toggleAllBtn">${uiFilters.collapsed ? "Развернуть всё" : "Свернуть всё"}</button>
      </div>
      <div class="item-list">${cardsHtml}</div>
    `;
  }

  // --- TAB: FLASHCARDS ---
  function rebuildDeck(sub, data, shuffle = false) {
    fcState.deck = data.items.filter(it => {
      if (fcState.module !== "all" && String(it.module) !== fcState.module) return false;
      if (fcState.type !== "all" && it.type !== fcState.type) return false;
      if (fcState.onlyWeak && getStatus(sub.id, it.id) === "known") return false;
      return true;
    });
    if (shuffle) {
      for (let i = fcState.deck.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [fcState.deck[i], fcState.deck[j]] = [fcState.deck[j], fcState.deck[i]];
      }
    }
    if (fcState.idx >= fcState.deck.length) fcState.idx = 0;
  }

  function buildCardsTabHtml(sub, data) {
    if (!fcState.deck.length) rebuildDeck(sub, data, false);
    const typesPresent = [...new Set(data.items.map(x => x.type))];
    const it = fcState.deck[fcState.idx];

    let stageHtml = "";
    if (!it) {
      stageHtml = `<div style="text-align:center;margin:auto;padding:30px 10px;">
        <h3>🎉 Все карточки по этим фильтрам выучены!</h3>
        <p class="muted-sm">Сними галочку «Только невыученные» или выбери другую тему.</p>
      </div>`;
    } else {
      const tl = TYPE_LABELS[it.type] || { text: it.type, cls: "badge-page" };
      const st = getStatus(sub.id, it.id);
      stageHtml = `
        <div>
          <div class="card-meta" style="justify-content:space-between;">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <span class="badge ${tl.cls}">${tl.text}</span>
              ${it.badge ? `<span class="badge badge-page">${escapeHtml(it.badge)}</span>` : ""}
            </div>
            <span class="muted-xs" style="margin:0;font-weight:700;">
              ${st==='known'?'✅ Выучено':st==='review'?'🟡 Повторить':st==='hard'?'🔴 Не знаю':'⚪ Не начато'}
            </span>
          </div>
          <div class="fc-prompt">${escapeHtml(it.prompt || it.title)}</div>
          ${it.hints ? `
            <div style="margin-top:8px;">
              <button class="btn btn-sm" id="fcHintBtn">💡 Подсказка (план / ключевые слова)</button>
            </div>
            <div class="fc-hints ${fcState.hintShown?'show':''}" id="fcHintBox">
              <strong>Опорный план:</strong> ${escapeHtml(it.hints)}
            </div>
          ` : ""}
          <div class="fc-answer ${fcState.revealed?'show':''}">
            ${renderItemAnswer(it, false)}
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
            <div class="btn-row">
              <button class="btn btn-red" data-fc-rate="hard">Не помню <span class="kbd">1</span></button>
              <button class="btn btn-amber" data-fc-rate="review">Повторить <span class="kbd">2</span></button>
              <button class="btn btn-green" data-fc-rate="known">Знаю идеально <span class="kbd">3</span></button>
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
            <label style="font-size:13px;display:flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="checkbox" id="fcOnlyWeak" ${fcState.onlyWeak?'checked':''}> Только невыученные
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
      return [
        { id: "t1", label: "Экзаменационный билет (1 билет) — 20 мин", minutes: 20 },
        { id: "t2", label: "Двойной прогон (2 билета) — 30 мин", minutes: 30 },
        { id: "t3", label: "Блиц-обзор (3 билета, доказательства свёрнуты) — 15 мин", minutes: 15 },
        { id: "weak", label: "Слабые / невыученные билеты (2 шт.) — 25 мин", minutes: 25 }
      ];
    }
    return [
      { id: "std", label: "Опрос (2 определения + 2 теоремы/св-ва) — 10 мин", minutes: 10 },
      { id: "ext", label: "Расширенный (3 определения + 3 теоремы) — 15 мин", minutes: 15 },
      { id: "defs", label: "Только определения (4 шт.) — 8 мин", minutes: 8 },
      { id: "thms", label: "Только теоремы и утверждения (4 шт.) — 10 мин", minutes: 10 },
      { id: "weak", label: "Из моих слабых мест (до 4 вопросов) — 10 мин", minutes: 10 }
    ];
  }

  function buildQuizTabHtml(sub, data) {
    const presets = getPresetsForSubject(data);
    if (!quizState.active) {
      return `
        <div class="quiz-setup">
          <h3 style="margin-top:0;">⏱️ Симулятор экзамена / письменного опроса</h3>
          <p class="muted-sm">
            Тяни случайный билет, запускай таймер и пиши ответ на бумаге или в черновике ниже.
            В конце проверяй себя по критериям — результат автоматически сохранится в статистику!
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
                <textarea class="quiz-textarea" id="qta-${idx}" placeholder="Пиши ответ здесь или на листке бумаги от руки...">${escapeHtml(it._draft || "")}</textarea>
              ` : `
                ${it._draft ? `<div style="margin:8px 0;padding:10px 12px;border-radius:9px;background:var(--surface-2);font-size:13.5px;"><strong>Твой черновик:</strong><br>${escapeHtml(it._draft).replace(/\n/g,"<br>")}</div>` : ""}
                <div style="margin-top:12px;padding-top:12px;border-top:2px dashed var(--border);">
                  <div style="font-size:12px;font-weight:800;color:var(--green);text-transform:uppercase;margin-bottom:6px;">Эталонный ответ:</div>
                  ${renderItemAnswer(it, quizState.hideProofs)}
                  ${it.examNote ? `<div class="note-box">${it.examNote}</div>` : ""}
                  <div style="margin-top:12px;">
                    <div class="criteria-title">Отметь выполненные критерии:</div>
                    ${(it.criteria || ["Полностью воспроизвёл формулировки и доказательства"]).map((c, ci) => `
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
    const modRows = (data.modules || []).map(m => {
      const mItems = data.items.filter(x => x.module === m.id);
      const tot = mItems.length;
      const kn = mItems.filter(x => getStatus(sub.id, x.id) === "known").length;
      const rev = mItems.filter(x => getStatus(sub.id, x.id) === "review").length;
      const hrd = mItems.filter(x => getStatus(sub.id, x.id) === "hard").length;
      const pct = tot ? Math.round((kn / tot) * 100) : 0;
      return `
        <div class="mod-bar-row">
          <div class="mod-bar-head">
            <span>${escapeHtml(m.name)}</span>
            <span>${kn}/${tot} (${pct}%)</span>
          </div>
          <div class="progress-stacked">
            <div class="ps-known" style="width:${tot ? (kn/tot)*100 : 0}%"></div>
            <div class="ps-review" style="width:${tot ? (rev/tot)*100 : 0}%"></div>
            <div class="ps-hard" style="width:${tot ? (hrd/tot)*100 : 0}%"></div>
          </div>
        </div>
      `;
    }).join("");

    const subHist = (state.history || []).filter(h => h.subjectId === sub.id).slice(0, 12);
    const histHtml = subHist.length ? subHist.map(h => `
      <div class="history-row">
        <div>
          <strong>${escapeHtml(h.label)}</strong>
          <div class="muted-xs" style="margin:0;">${escapeHtml(h.date)}</div>
        </div>
        <span class="badge ${h.pct >= 80 ? 'badge-def' : h.pct >= 50 ? 'badge-props' : 'badge-warn'}">${h.score} / 10 (${h.pct}%)</span>
      </div>
    `).join("") : `<p class="muted-sm">Пока нет завершённых пробных билетов. Пройди первый во вкладке «Симулятор билета»!</p>`;

    const weakItems = data.items.filter(it => {
      const s = getStatus(sub.id, it.id);
      return s === "hard" || s === "review";
    });

    return `
      <div class="stats-grid-2">
        <div class="hero-card">
          <h3 style="margin-top:0;">📈 Прогресс по темам</h3>
          ${modRows}
        </div>
        <div class="hero-card">
          <h3 style="margin-top:0;">🏆 История пробных билетов</h3>
          ${histHtml}
        </div>
      </div>
      <div class="hero-card" style="margin-top:16px;">
        <h3 style="margin-top:0;">🎯 На повторении и сложные (${weakItems.length})</h3>
        ${weakItems.length ? weakItems.map(it => {
          const s = getStatus(sub.id, it.id);
          return `<div class="history-row">
            <span>${s === "hard" ? "🔴" : "🟡"} ${escapeHtml(it.title)}</span>
            <button class="btn btn-sm" data-jump-item="${it.title.slice(0, 28)}">Открыть</button>
          </div>`;
        }).join("") : `<p class="muted-sm">Нет вопросов со статусом «Не знаю» или «Повторить».</p>`}
      </div>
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
      document.getElementById("refStatus").addEventListener("change", e => { uiFilters.status = e.target.value; render(); });
      const hp = document.getElementById("hideProofsCb");
      if (hp) hp.addEventListener("change", e => { uiFilters.hideProofs = e.target.checked; render(); });
      document.getElementById("toggleAllBtn").addEventListener("click", () => { uiFilters.collapsed = !uiFilters.collapsed; render(); });

      document.querySelectorAll("[data-toggle-body]").forEach(el => {
        el.addEventListener("click", () => {
          const body = document.getElementById("body-" + el.dataset.toggleBody);
          if (body) body.classList.toggle("collapsed");
        });
      });
      document.querySelectorAll("[data-mark-id]").forEach(btn => {
        btn.addEventListener("click", () => {
          setStatus(sub.id, btn.dataset.markId, btn.dataset.markSt, true);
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
      document.getElementById("fcOnlyWeak").addEventListener("change", e => { fcState.onlyWeak = e.target.checked; fcState.idx = 0; fcState.revealed = false; fcState.hintShown = false; rebuildDeck(sub, data, false); render(); });
      document.getElementById("fcShuffleBtn").addEventListener("click", () => { fcState.idx = 0; fcState.revealed = false; fcState.hintShown = false; rebuildDeck(sub, data, true); render(); });

      const hb = document.getElementById("fcHintBtn");
      if (hb) hb.addEventListener("click", () => { fcState.hintShown = !fcState.hintShown; render(); });
      const rb = document.getElementById("fcRevealBtn");
      if (rb) rb.addEventListener("click", () => { fcState.revealed = true; render(); });
      const pb = document.getElementById("fcPrevBtn");
      if (pb) pb.addEventListener("click", () => moveCard(-1));
      const nb = document.getElementById("fcNextBtn");
      if (nb) nb.addEventListener("click", () => moveCard(1));
      document.querySelectorAll("[data-fc-rate]").forEach(b => {
        b.addEventListener("click", () => rateCard(sub, data, b.dataset.fcRate));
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

  function rateCard(sub, data, st) {
    if (!fcState.deck.length) return;
    const it = fcState.deck[fcState.idx];
    setStatus(sub.id, it.id, st, false);
    if (fcState.onlyWeak && st === "known") {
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
    let hideProofs = false;
    if (data.mode === "tickets") {
      if (presetId === "t1") picked = sample(pool, 1);
      else if (presetId === "t2") picked = sample(pool, 2);
      else if (presetId === "t3") { picked = sample(pool, 3); hideProofs = true; }
      else if (presetId === "weak") {
        const weak = pool.filter(it => getStatus(sub.id, it.id) !== "known");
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
        const weak = pool.filter(it => getStatus(sub.id, it.id) !== "known");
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

  function recalcQuizScore(sub, timeUp) {
    const cbs = Array.from(document.querySelectorAll(".rubric-cb"));
    const total = cbs.length;
    const checked = cbs.filter(c => c.checked).length;
    const score10 = total ? ((checked / total) * 10).toFixed(1) : "0.0";
    const pct = total ? Math.round((checked / total) * 100) : 0;

    let verdict = "Отмечай галочками критерии ниже, чтобы оценить свой ответ.";
    if (checked > 0) {
      if (pct >= 90) verdict = "🔥 Отличный уровень — уверенная «десятка»!";
      else if (pct >= 75) verdict = "👍 Хорошо! Докрути пару пропущенных деталей.";
      else if (pct >= 50) verdict = "🟡 Неплохо, но на экзамене за пропуски снизят балл.";
      else verdict = "📌 Стоит ещё раз разобрать эти вопросы в карточках.";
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
          <button class="btn btn-amber" id="saveQuizOutcomeBtn">💾 Сохранить результат и обновить статусы</button>
          <button class="btn btn-primary" id="newQuizBtn">🔄 Новый билет</button>
        </div>
      </div>
    `;

    document.getElementById("saveQuizOutcomeBtn").addEventListener("click", () => {
      quizState.items.forEach((it, idx) => {
        const qCbs = Array.from(document.querySelectorAll(`.rubric-cb[data-q="${idx}"]`));
        const allOk = qCbs.length > 0 && qCbs.every(c => c.checked);
        const someOk = qCbs.some(c => c.checked);
        setStatus(sub.id, it.id, allOk ? "known" : someOk ? "review" : "hard", false);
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
      showToast("✅ Результат сохранён в историю, статусы обновлены!");
    });

    document.getElementById("newQuizBtn").addEventListener("click", () => {
      quizState.active = false;
      render();
    });
  }

  // ===== MODALS =====
  function openSyncModal() {
    document.getElementById("gistToken").value = syncCfg.token || "";
    document.getElementById("gistId").value = syncCfg.gistId || "";
    document.getElementById("gistStatusMsg").textContent = syncCfg.token && syncCfg.gistId
      ? `✅ Подключён Gist: ${syncCfg.gistId}`
      : "Облачная синхронизация пока не подключена.";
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

    // Sync modal actions
    document.getElementById("saveGistBtn").addEventListener("click", async () => {
      const token = document.getElementById("gistToken").value.trim();
      const gistId = document.getElementById("gistId").value.trim();
      if (!token) { showToast("Введи GitHub Token!"); return; }
      syncCfg = { token, gistId };
      localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));
      const ok = gistId ? await pullGist(false) : await pushGist(false);
      document.getElementById("gistStatusMsg").textContent = ok
        ? `✅ Синхронизировано! Gist ID: ${syncCfg.gistId}`
        : "❌ Ошибка: проверь токен (нужна галочка gist) и Gist ID.";
    });

    document.getElementById("pullGistBtn").addEventListener("click", () => pullGist(false));

    document.getElementById("copySyncConfigBtn").addEventListener("click", async () => {
      if (!syncCfg.token || !syncCfg.gistId) { showToast("Сначала подключи Gist!"); return; }
      const code = "SYNC:" + btoa(unescape(encodeURIComponent(JSON.stringify(syncCfg))));
      await navigator.clipboard.writeText(code);
      showToast("📋 Связка скопирована! Вставь её в поле «Применить код» на телефоне.");
    });

    document.getElementById("disconnectGistBtn").addEventListener("click", () => {
      syncCfg = { token: "", gistId: "" };
      localStorage.removeItem(SYNC_KEY);
      document.getElementById("gistToken").value = "";
      document.getElementById("gistId").value = "";
      document.getElementById("gistStatusMsg").textContent = "Облачная синхронизация отключена.";
      setSyncIndicator("", "Синхронизация");
    });

    document.getElementById("exportCodeBtn").addEventListener("click", async () => {
      const code = "DATA:" + btoa(unescape(encodeURIComponent(JSON.stringify(state))));
      await navigator.clipboard.writeText(code);
      showToast("📤 Код прогресса скопирован в буфер!");
    });

    document.getElementById("downloadJsonBtn").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `session-hub-backup-${todayKey(0)}.json`;
      a.click();
    });

    document.getElementById("importCodeBtn").addEventListener("click", async () => {
      const raw = document.getElementById("importCodeInput").value.trim();
      if (!raw) return;
      try {
        if (raw.startsWith("SYNC:")) {
          const parsed = JSON.parse(decodeURIComponent(escape(atob(raw.slice(5)))));
          syncCfg = { token: parsed.token || "", gistId: parsed.gistId || "" };
          localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));
          document.getElementById("gistToken").value = syncCfg.token;
          document.getElementById("gistId").value = syncCfg.gistId;
          await pullGist(false);
          closeSyncModal();
        } else {
          const jsonStr = raw.startsWith("DATA:") ? decodeURIComponent(escape(atob(raw.slice(5)))) : raw;
          const parsed = JSON.parse(jsonStr);
          state = { ...defaultState(), ...parsed };
          saveLocal(true);
          render();
          closeSyncModal();
          showToast("📥 Прогресс успешно восстановлен!");
        }
      } catch (e) {
        showToast("❌ Некорректный код бэкапа");
      }
    });

    document.getElementById("resetProgressBtn").addEventListener("click", () => {
      if (!confirm("Точно сбросить весь локальный прогресс и историю?")) return;
      state = defaultState();
      saveLocal(true);
      render();
      closeSyncModal();
      showToast("Прогресс сброшен");
    });

    // Keyboard shortcuts for flashcards
    document.addEventListener("keydown", e => {
      if (currentView.page !== "subject" || currentView.tab !== "cards") return;
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      const rawSub = subjectsCatalog.find(s => s.id === currentView.subjectId);
      const data = loadedSubjects[currentView.subjectId];
      if (!rawSub || !data) return;
      if (e.code === "Space") { e.preventDefault(); if (!fcState.revealed) { fcState.revealed = true; render(); } }
      else if (e.key === "ArrowRight") moveCard(1);
      else if (e.key === "ArrowLeft") moveCard(-1);
      else if (fcState.revealed && e.key === "1") rateCard(rawSub, data, "hard");
      else if (fcState.revealed && e.key === "2") rateCard(rawSub, data, "review");
      else if (fcState.revealed && e.key === "3") rateCard(rawSub, data, "known");
    });
  }

  async function boot() {
    initTheme();
    loadLocal();
    bindGlobalEvents();
    try {
      await loadCatalog();
      render();
      // Re-render once KaTeX script finishes loading (defer)
      window.addEventListener("load", () => {
        if (window.katex) render();
      });
      if (syncCfg.token && syncCfg.gistId) {
        setSyncIndicator("ok", "В облаке ✓");
        pullGist(true);
      }
    } catch (e) {
      document.getElementById("appRoot").innerHTML = `
        <div class="hero-card" style="text-align:center;">
          <h3>Не удалось загрузить данные</h3>
          <p class="muted-sm">${escapeHtml(e.message)}</p>
          <p class="muted-xs">Если открываешь сайт локально через <code>file://</code>, браузер блокирует <code>fetch()</code> — запускай через GitHub Pages или локальный сервер (<code>npx serve</code> / <code>python -m http.server</code>).</p>
        </div>
      `;
    }
  }

  boot();
})();
