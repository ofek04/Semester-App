"use strict";

const STORAGE_CFG = "semester_control_cfg_v1";
const STORAGE_CACHE = "semester_control_cache_v1";
const APPS_SCRIPT_URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const AUTO_REFRESH_COOLDOWN_MS = 45000;

const HEB_DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const HEB_DAYS_SHORT = ["א'", "ב'", "ג'", "ד'", "ה'", "ו'", "ש'"];
const HEB_MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

let state = {
  tab: "dashboard",
  sessionEpoch: 0,
  mutationEpoch: 0,
  fetchSeq: 0,
  activeFetchSeq: 0,
  confirmedData: null,
  data: null,
  pendingQueue: [],
  queueRunning: false,
  disconnectPending: false,
  queueIdleResolvers: [],
  needsResync: false,
  loading: false,
  lastFetchTs: 0,
  taskFilterCourse: "all",
  taskFilterStatus: "open", // open | done | ignored | all
  taskView: "list", // list | calendar
  calMonth: new Date().getMonth(),
  calYear: new Date().getFullYear(),
  scheduleWeekOffset: 0,
};

// ==========================
// Security & Validation
// ==========================
function isValidServerUrl(url) {
  return typeof url === "string" && APPS_SCRIPT_URL_RE.test(url.trim());
}

function sanitizeColor(color) {
  const c = typeof color === "string" ? color.trim() : "";
  return HEX_COLOR_RE.test(c) ? c : "#6366f1";
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

// ==========================
// Init & Event Delegation
// ==========================
function init() {
  if (window.location.hash && window.location.hash.startsWith("#connect=")) {
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }

  bindEvents();

  const cached = loadCache();
  if (cached && cached.ok) {
    state.confirmedData = cached;
    rebuildViewData();
    render();
  }

  const cfg = loadConfig();
  if (cfg && isValidServerUrl(cfg.url) && cfg.secret) {
    fetchData(false);
  } else {
    renderSetupScreen();
  }
}

function bindEvents() {
  document.querySelectorAll("[data-tab]").forEach(btn => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.getElementById("refreshBtn").addEventListener("click", () => fetchData(true));
  document.getElementById("settingsBtn").addEventListener("click", openSettings);
  document.getElementById("settingsForm").addEventListener("submit", handleSettingsSubmit);
  document.getElementById("addTaskForm").addEventListener("submit", handleManualTaskSubmit);

  document.querySelectorAll(".modal-backdrop").forEach(bd => {
    bd.addEventListener("click", e => {
      if (e.target === bd) bd.classList.remove("open");
    });
  });

  const triggerAutoRefresh = () => {
    if (document.visibilityState !== "visible") return;
    const cfg = loadConfig();
    if (!cfg || !isValidServerUrl(cfg.url) || !cfg.secret) return;
    if (state.loading || state.disconnectPending || state.queueRunning || state.pendingQueue.length > 0) return;
    if (Date.now() - state.lastFetchTs >= AUTO_REFRESH_COOLDOWN_MS) {
      fetchData(false);
    }
  };
  document.addEventListener("visibilitychange", triggerAutoRefresh);
  window.addEventListener("focus", triggerAutoRefresh);

  document.addEventListener("click", e => {
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const action = el.dataset.action;

    switch (action) {
      case "close-modal":
        closeModal(el.dataset.modal);
        break;
      case "clear-local":
        clearLocalData();
        break;
      case "sync-gtasks":
        closeModal("settingsModal");
        fetchData(true, "syncGoogleTasks");
        break;
      case "toggle-myday":
        toggleMyDay(el.dataset.source, el.dataset.id);
        break;
      case "switch-tab":
        switchTab(el.dataset.target);
        break;
      case "open-add-task":
        openAddTaskModal();
        break;
      case "set-task-course":
        state.taskFilterCourse = el.dataset.course || "all";
        render();
        break;
      case "set-task-status":
        state.taskFilterStatus = el.dataset.status || "open";
        render();
        break;
      case "set-task-view":
        state.taskView = el.dataset.view || "list";
        render();
        break;
      case "shift-cal":
        shiftCalMonth(Number(el.dataset.delta) || 0);
        break;
      case "set-schedule-week":
        state.scheduleWeekOffset = Number(el.dataset.offset) || 0;
        render();
        break;
      case "toggle-task":
        toggleTask(el.dataset.source, el.dataset.id);
        break;
      case "ignore-moodle":
        setMoodleTaskStatus(el.dataset.id, "ignored");
        break;
      case "restore-moodle":
        setMoodleTaskStatus(el.dataset.id, "open");
        break;
      case "archive-manual":
        setManualTaskStatus(el.dataset.id, "archived");
        break;
      case "restore-manual":
        setManualTaskStatus(el.dataset.id, "open");
        break;
      case "delete-manual-permanent":
        deleteManualPermanent(el.dataset.id);
        break;
      case "cycle-lesson":
        cycleLesson(el.dataset.course, el.dataset.type, Number(el.dataset.num));
        break;
      case "set-exam-moed":
        setExamMoed(el.dataset.course, el.dataset.moed);
        break;
    }
  });

  document.addEventListener("submit", e => {
    if (e.target && e.target.id === "setupForm") {
      handleSetupSubmit(e);
    }
  });
}

function loadConfig() {
  try { return JSON.parse(localStorage.getItem(STORAGE_CFG) || "null"); } catch { return null; }
}
function loadCache() {
  try { return JSON.parse(localStorage.getItem(STORAGE_CACHE) || "null"); } catch { return null; }
}
function saveCache(data) {
  try { localStorage.setItem(STORAGE_CACHE, JSON.stringify(data)); } catch {}
}

// ==========================
// API (POST בלבד + תור סדרתי + הגנת גרסאות מול רענון ישן והחלפת חיבור)
// ==========================
function resetSessionState() {
  state.sessionEpoch += 1;
  state.mutationEpoch += 1;
  state.fetchSeq += 1;
  state.activeFetchSeq = 0;
  state.confirmedData = null;
  state.data = null;
  state.pendingQueue = [];
  state.queueRunning = false;
  state.disconnectPending = false;
  flushQueueIdleWaiters(false);
  state.needsResync = false;
  state.loading = false;
  state.lastFetchTs = 0;
  const btn = document.getElementById("refreshBtn");
  if (btn) btn.classList.remove("spinning");
}

function hasPendingSaves() {
  return Boolean(state.queueRunning || state.pendingQueue.length > 0);
}

function flushQueueIdleWaiters(completedCleanly) {
  const waiters = state.queueIdleResolvers.splice(0);
  waiters.forEach(fn => {
    try { fn(completedCleanly); } catch {}
  });
}

function waitForQueueIdle(timeoutMs = 15000) {
  if (!hasPendingSaves()) return Promise.resolve(true);
  return new Promise(resolve => {
    let settled = false;
    const done = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      const idx = state.queueIdleResolvers.indexOf(done);
      if (idx !== -1) state.queueIdleResolvers.splice(idx, 1);
      done(false);
    }, timeoutMs);
    state.queueIdleResolvers.push(done);
  });
}

function rebuildViewData() {
  if (!state.confirmedData) {
    state.data = null;
    return;
  }
  const view = deepClone(state.confirmedData);
  for (const job of state.pendingQueue) {
    job.applyTo(view);
  }
  state.data = view;
}

async function callApi(payload) {
  const cfg = loadConfig();
  if (!cfg || !isValidServerUrl(cfg.url) || !cfg.secret) {
    const err = new Error("כתובת השרת או המפתח אינם תקינים");
    err.isServerRejection = true;
    throw err;
  }

  let res;
  try {
    res = await fetch(cfg.url.trim(), {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ ...payload, secret: cfg.secret }),
    });
  } catch (_) {
    const err = new Error("שגיאת רשת — לא התקבל אישור מהשרת");
    err.isNetworkAmbiguous = true;
    throw err;
  }

  if (!res.ok) {
    const err = new Error("שגיאת תקשורת מול השרת");
    err.isNetworkAmbiguous = true;
    throw err;
  }

  let json;
  try {
    json = await res.json();
  } catch (_) {
    const err = new Error("תשובה לא צפויה מהשרת");
    err.isNetworkAmbiguous = true;
    throw err;
  }

  if (!json || !json.ok) {
    const err = new Error(json && json.error === "Unauthorized" ? "מפתח סודי שגוי" : "הפעולה נדחתה בשרת");
    err.isServerRejection = true;
    throw err;
  }
  return json;
}

async function fetchData(manual = false, apiAction = "getData") {
  if (state.disconnectPending || state.queueRunning || state.pendingQueue.length > 0) {
    if (manual) {
      showToast(
        state.disconnectPending ? "ממתין לסיום השמירה לפני ניתוק או החלפת חיבור..." : "ממתין לסיום שמירת השינויים...",
        "info"
      );
    }
    return;
  }
  const cfg = loadConfig();
  if (!cfg || !isValidServerUrl(cfg.url) || !cfg.secret) {
    renderSetupScreen("נא להזין כתובת Apps Script תקינה (https://script.google.com/macros/s/.../exec) ומפתח סודי.");
    return;
  }

  const reqSession = state.sessionEpoch;
  const reqMutation = state.mutationEpoch;
  const reqId = ++state.fetchSeq;
  state.activeFetchSeq = reqId;
  state.loading = true;
  document.getElementById("refreshBtn").classList.add("spinning");

  let shouldResyncAfter = false;

  try {
    const json = await callApi({ action: apiAction });

    if (reqSession !== state.sessionEpoch || reqId !== state.activeFetchSeq || state.disconnectPending) {
      return;
    }

    if (reqMutation !== state.mutationEpoch || state.pendingQueue.length > 0 || state.queueRunning) {
      state.needsResync = true;
      if (!state.queueRunning && state.pendingQueue.length === 0) {
        shouldResyncAfter = true;
      }
      return;
    }

    state.confirmedData = json;
    rebuildViewData();
    state.lastFetchTs = Date.now();
    saveCache(json);
    render();
    if ((json.tasksSync && json.tasksSync.ok === false) || (json.myDaySync && json.myDaySync.ok === false)) {
      showToast("הנתונים נטענו, אך סנכרון Google Tasks או היום שלי נכשל חלקית — נסו שוב בעוד רגע", "warning", 4500);
    } else if (manual) {
      showToast(apiAction === "syncGoogleTasks" ? "סונכרן בהצלחה מול Google Tasks" : "הנתונים עודכנו בהצלחה");
    }
  } catch (err) {
    if (reqSession !== state.sessionEpoch || reqId !== state.activeFetchSeq) {
      return;
    }
    console.error(err);
    showToast("שגיאה בטעינה: " + (err.message || "בדקו חיבור"), "error");
    if (!state.data) renderSetupScreen(err.message);
  } finally {
    if (reqSession === state.sessionEpoch && reqId === state.activeFetchSeq) {
      state.loading = false;
      document.getElementById("refreshBtn").classList.remove("spinning");
      if (shouldResyncAfter && state.needsResync && !state.disconnectPending && !state.queueRunning && state.pendingQueue.length === 0) {
        state.needsResync = false;
        fetchData(false);
      }
    }
  }
}

function enqueueMutation(applyToFn, payload, successToast) {
  if (!state.confirmedData || state.disconnectPending) return;
  state.mutationEpoch += 1;
  state.pendingQueue.push({
    applyTo: applyToFn,
    payload,
    successToast,
    sessionEpoch: state.sessionEpoch,
  });
  rebuildViewData();
  render();
  processMutationQueue();
}

async function processMutationQueue() {
  if (state.queueRunning) return;
  const runSession = state.sessionEpoch;
  state.queueRunning = true;

  try {
    while (state.pendingQueue.length > 0) {
      if (runSession !== state.sessionEpoch) return;
      const job = state.pendingQueue[0];
      if (job.sessionEpoch !== state.sessionEpoch) {
        state.pendingQueue.shift();
        continue;
      }

      try {
        const res = await callApi(job.payload);
        if (runSession !== state.sessionEpoch) return;

        job.applyTo(state.confirmedData);
        state.pendingQueue.shift();
        rebuildViewData();
        saveCache(state.confirmedData);
        render();

        if (res && ((res.tasksSync && res.tasksSync.ok === false) || (res.myDaySync && res.myDaySync.ok === false))) {
          showToast("נשמר ב-Sheets, אך סנכרון Google Tasks או היום שלי נכשל זמנית — נסו לסנכרן שוב", "warning", 4500);
        } else if (job.successToast) {
          showToast(job.successToast);
        }
      } catch (err) {
        if (runSession !== state.sessionEpoch) return;

        console.error(err);
        state.pendingQueue.shift();
        rebuildViewData();
        render();

        if (err && err.isNetworkAmbiguous) {
          state.needsResync = true;
          showToast("לא התקבל אישור מהשרת (שגיאת רשת) — מסנכרן מחדש לאימות המצב העדכני", "warning", 4500);
        } else {
          showToast("השמירה נדחתה בשרת — השינוי בוטל", "error", 4000);
        }
      }
    }
  } finally {
    if (runSession === state.sessionEpoch) {
      state.queueRunning = false;
      const drainingForDisconnect = state.disconnectPending;
      flushQueueIdleWaiters(true);
      if (!drainingForDisconnect && state.needsResync) {
        state.needsResync = false;
        fetchData(false);
      }
    }
  }
}

// ==========================
// Helpers
// ==========================
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function parseISO(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
}

function diffDays(isoA, isoB) {
  const a = parseISO(isoA);
  const b = parseISO(isoB);
  if (!a || !b) return 0;
  return Math.round((b - a) / 86400000);
}

function formatHebDate(iso) {
  const d = parseISO(iso);
  if (!d) return "";
  return `${d.getDate()}.${d.getMonth() + 1}`;
}

function getCurrentSemesterWeek() {
  const s = state.data?.settings;
  if (!s || !s.semesterStart) return 1;
  const days = diffDays(s.semesterStart, todayISO());
  if (days < 0) return 1;
  return Math.min(Math.max(Math.floor(days / 7) + 1, 1), Number(s.totalWeeks) || 13);
}

function getCourse(courseId) {
  const list = state.data?.courses || [];
  const found = list.find(c => c.id === courseId);
  if (found) return { ...found, color: sanitizeColor(found.color) };
  return { id: "general", name: "כללי", shortName: "כללי", color: "#64748b" };
}

function getAllTasks() {
  if (!state.data) return [];
  const moodle = (state.data.moodleAssignments || []).map(t => {
    const ignored = Boolean(t.ignored || t.status === "ignored");
    return {
      ...t,
      source: "moodle",
      ignored: ignored,
      archived: false,
      hidden: ignored,
      done: Boolean(t.done || t.status === "done"),
    };
  });
  const manual = (state.data.manualTasks || []).map(t => {
    const archived = Boolean(t.archived || t.status === "archived");
    return {
      ...t,
      source: "manual",
      ignored: false,
      archived: archived,
      hidden: archived,
      done: Boolean(t.done || t.status === "done"),
    };
  });
  return [...moodle, ...manual].sort((a, b) => {
    const cmp = (a.dueDate || "9999").localeCompare(b.dueDate || "9999");
    return cmp !== 0 ? cmp : (a.dueTime || "23:59").localeCompare(b.dueTime || "23:59");
  });
}

function getDueBadge(dueDate, done, hidden, source) {
  if (hidden) return { text: source === "manual" ? "הוסרה (ארכיון)" : "לא רלוונטית", cls: "badge-muted" };
  if (done) return { text: "הושלם", cls: "badge-success" };
  if (!dueDate) return { text: "ללא תאריך יעד", cls: "badge-muted" };
  const diff = diffDays(todayISO(), dueDate);
  if (diff < 0) return { text: `באיחור (${Math.abs(diff)} ימים)`, cls: "badge-danger" };
  if (diff === 0) return { text: "היום", cls: "badge-danger" };
  if (diff === 1) return { text: "מחר", cls: "badge-warning" };
  if (diff <= 4) return { text: `בעוד ${diff} ימים`, cls: "badge-warning" };
  return { text: `בעוד ${diff} ימים`, cls: "badge-primary" };
}

function getLessonStats() {
  const courses = (state.data?.courses || []).filter(c => (c.lecturesCount + c.tutorialsCount + c.workshopsCount) > 0);
  const lessons = state.data?.lessons || {};
  const curWeek = getCurrentSemesterWeek();
  let totalDone = 0, totalActive = 0;
  const gaps = [];

  courses.forEach(c => {
    let missingLec = 0, missingTut = 0, missingWork = 0;
    const groups = [
      { type: "lecture", count: c.lecturesCount },
      { type: "tutorial", count: c.tutorialsCount },
      { type: "workshop", count: c.workshopsCount },
    ];
    groups.forEach(g => {
      for (let i = 1; i <= g.count; i++) {
        const st = lessons[`${c.id}_${g.type}_${i}`] || "todo";
        if (st !== "skipped") totalActive++;
        if (st === "done") totalDone++;
        if (i <= curWeek && st === "todo") {
          if (g.type === "lecture") missingLec++;
          else if (g.type === "tutorial") missingTut++;
          else missingWork++;
        }
      }
    });
    const totalMissing = missingLec + missingTut + missingWork;
    if (totalMissing > 0) {
      const parts = [];
      if (missingLec) parts.push(missingLec === 1 ? "הרצאה" : `${missingLec} הרצאות`);
      if (missingTut) parts.push(missingTut === 1 ? "תרגול" : `${missingTut} תרגולים`);
      if (missingWork) parts.push(missingWork === 1 ? "סדנה" : `${missingWork} סדנאות`);
      gaps.push({ course: { ...c, color: sanitizeColor(c.color) }, summary: parts.join(" • ") });
    }
  });

  return { totalDone, totalActive, gaps };
}

function getNextClass() {
  const schedule = state.data?.schedule || [];
  if (!schedule.length) return null;
  const now = new Date();
  for (const ev of schedule) {
    const [y, m, d] = ev.date.split("-").map(Number);
    const [eh, em] = ev.endTime.split(":").map(Number);
    const [sh, sm] = ev.startTime.split(":").map(Number);
    const startDt = new Date(y, m - 1, d, sh, sm);
    const endDt = new Date(y, m - 1, d, eh, em);
    if (endDt > now) {
      const minsUntil = Math.round((startDt - now) / 60000);
      let label = "";
      if (minsUntil <= 0) label = "מתקיים עכשיו";
      else if (minsUntil < 60) label = `בעוד ${minsUntil} דק'`;
      else if (ev.date === todayISO()) label = `היום ב-${ev.startTime}`;
      else if (diffDays(todayISO(), ev.date) === 1) label = `מחר ב-${ev.startTime}`;
      else label = `יום ${HEB_DAYS[ev.dayOfWeek]} ב-${ev.startTime}`;
      return { ...ev, label };
    }
  }
  return null;
}

function getWeekRangeISO(offsetWeeks = 0) {
  const now = new Date();
  const sunday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() + offsetWeeks * 7);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + i);
    days.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
  }
  return days;
}

// ==========================
// Rendering
// ==========================
function render() {
  if (!state.data) {
    renderSetupScreen();
    return;
  }

  const s = state.data.settings || {};
  const curWeek = getCurrentSemesterWeek();
  document.getElementById("semesterSub").textContent =
    `${s.semesterName || "סמסטר"} • שבוע ${curWeek} מתוך ${s.totalWeeks || 13}`;

  const app = document.getElementById("app");
  if (state.tab === "dashboard") app.innerHTML = renderDashboard();
  else if (state.tab === "tasks") app.innerHTML = renderTasksTab();
  else if (state.tab === "myday") app.innerHTML = renderMyDayTab();
  else if (state.tab === "lessons") app.innerHTML = renderLessonsTab();
  else if (state.tab === "exams") app.innerHTML = renderExamsTab();
  else if (state.tab === "schedule") app.innerHTML = renderScheduleTab();
}

function renderSetupScreen(errMsg = "") {
  document.getElementById("semesterSub").textContent = "חיבור ראשוני";
  const cfg = loadConfig() || { url: "", secret: "" };
  document.getElementById("app").innerHTML = `
    <div class="setup-hero">
      <div style="text-align:center; margin-bottom:20px;">
        <img src="./icon-192.png" alt="לוגו סמסטר בקונטרול" class="brand-logo" style="margin:0 auto 12px; width:64px; height:64px; border-radius:16px;" />
        <h2 style="margin:0 0 6px; font-size:22px;">ברוכים הבאים לסמסטר בקונטרול</h2>
        <p class="helper-text" style="font-size:13.5px;">חברו את כתובת ה-Apps Script פעם אחת, והנתונים יסתנכרנו אוטומטית מהמודל, מהמערכת ומ-Google Tasks.</p>
      </div>
      ${errMsg ? `<div class="badge badge-danger" style="display:block; text-align:center; padding:8px; margin-bottom:14px; border-radius:10px; white-space:normal;">${escapeHtml(errMsg)}</div>` : ""}
      <form id="setupForm">
        <div class="field">
          <label for="setupUrl">כתובת Web App (מסתיימת ב-/exec)</label>
          <input type="url" id="setupUrl" dir="ltr" required value="${escapeHtml(cfg.url)}" placeholder="https://script.google.com/macros/s/.../exec" />
        </div>
        <div class="field">
          <label for="setupSecret">מפתח סודי (SECRET_KEY)</label>
          <input type="password" id="setupSecret" dir="ltr" required value="${escapeHtml(cfg.secret)}" placeholder="המפתח שהוגדר ב-Script Properties" />
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%; padding:12px;">התחברות וטעינת נתונים</button>
      </form>
    </div>
  `;
}

function isMyDayTask(t) {
  return (state.data?.myDay || {})[t.source + ":" + t.id] === todayISO();
}

function wasMyDayYesterday(t) {
  const savedDate = (state.data?.myDay || {})[t.source + ":" + t.id];
  if (!savedDate) return false;
  return diffDays(savedDate, todayISO()) === 1;
}

function renderMyDayTab() {
  const tasks = getAllTasks().filter(t => isMyDayTask(t) && !t.done && !t.hidden);
  return `<div class="card"><h2>☀️ היום שלי</h2><p class="helper-text">משימות שסומנו להיום. עותק ללא תאריך יעד מופיע ברשימת ☀️ היום שלי ב-Google Tasks, כדי להציג בווידג'ט בלי להוסיף אירוע נוסף ליומן.</p></div>` +
    (tasks.length ? `<div class="task-list">${tasks.map(renderTaskRow).join("")}</div>` : `<div class="card empty-state">לא נבחרו משימות להיום. אפשר לסמן ☆ ליד כל מטלה.</div>`);
}

function toggleMyDay(source, id) {
  const task = getAllTasks().find(t => t.source === source && t.id === id);
  if (!task) return;
  const selected = !isMyDayTask(task);
  if (selected && (task.done || task.hidden)) return;
  const key = source + ":" + id;
  enqueueMutation(d => {
    if (!d.myDay) d.myDay = {};
    if (selected) d.myDay[key] = todayISO();
    else delete d.myDay[key];
  }, { action: "setMyDay", source, id, selected }, selected ? "נוספה להיום שלי" : "הוסרה מהיום שלי");
}

function renderDashboard() {
  const s = state.data.settings || {};
  const daysLeft = Math.max(0, diffDays(todayISO(), s.semesterEnd));
  const allTasks = getAllTasks();
  const openTasks = allTasks.filter(t => !t.done && !t.hidden);
  const lessonStats = getLessonStats();
  const nextClass = getNextClass();
  const myDayTasks = allTasks.filter(t => isMyDayTask(t) && !t.done && !t.hidden);
  const weekDates = getWeekRangeISO(0);
  const today = todayISO();

  const nextClassHtml = nextClass ? (() => {
    const c = getCourse(nextClass.courseId);
    return `
      <div class="next-class-box" style="border-right-color:${c.color};">
        <span class="next-class-badge">${escapeHtml(nextClass.label)}</span>
        <div class="next-class-name">${escapeHtml(c.name)}</div>
        <div class="next-class-meta">
          ${escapeHtml(nextClass.typeLabel)} • ${escapeHtml(nextClass.startTime)}–${escapeHtml(nextClass.endTime)}
          ${nextClass.location ? ` • ${escapeHtml(nextClass.location)}` : ""}
        </div>
      </div>
    `;
  })() : `<div class="empty-state" style="padding:14px;">אין שיעורים קרובים בשבועיים הקרובים 🎉</div>`;

  const miniWeekHtml = [0, 1, 2, 3, 4].map(dIdx => {
    const dateIso = weekDates[dIdx];
    const dayEvents = (state.data.schedule || []).filter(e => e.date === dateIso);
    const hasDue = openTasks.some(t => t.dueDate === dateIso);
    return `
      <div class="mini-day ${dateIso === today ? "today" : ""}">
        <div class="mini-day-head">
          <span>${HEB_DAYS_SHORT[dIdx]}</span>
          ${hasDue ? `<span class="mini-task-dot" title="יש הגשה ביום זה"></span>` : ""}
        </div>
        ${dayEvents.map(ev => {
          const c = getCourse(ev.courseId);
          return `<div class="mini-block" style="background:${c.color};" title="${escapeHtml(ev.title)} (${escapeHtml(ev.startTime)})">${escapeHtml(c.shortName)}</div>`;
        }).join("")}
      </div>
    `;
  }).join("");

  const upcomingHtml = openTasks.slice(0, 4).map(renderTaskRow).join("")
    || `<div class="empty-state" style="padding:16px;">אין מטלות פתוחות כרגע!</div>`;

  const gapsHtml = lessonStats.gaps.length
    ? lessonStats.gaps.map(g => `
        <div class="gap-item">
          <div class="gap-course">
            <span class="course-dot" style="background:${g.course.color};"></span>
            <span>${escapeHtml(g.course.shortName || g.course.name)}</span>
          </div>
          <div class="gap-detail">${escapeHtml(g.summary)}</div>
        </div>
      `).join("")
    : `<div class="empty-state" style="padding:14px;">הכול הושלם עד שבוע ${getCurrentSemesterWeek()}! 🔥</div>`;

  return `
    <div class="card"><div class="card-header"><h3 class="card-title">☀️ היום שלי (${myDayTasks.length})</h3><button type="button" class="btn btn-soft btn-sm" data-action="switch-tab" data-target="myday">לכל משימות היום</button></div>${myDayTasks.length ? `<div class="task-list">${myDayTasks.slice(0, 3).map(renderTaskRow).join("")}</div>` : `<div class="helper-text">אפשר לבחור משימות להיום באמצעות כפתור ☆ ליד כל מטלה.</div>`}</div>
    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-value c-primary">${lessonStats.totalDone}/${lessonStats.totalActive}</div>
        <div class="stat-label">שיעורים שהושלמו</div>
      </div>
      <div class="stat-card">
        <div class="stat-value c-warning">${openTasks.length}</div>
        <div class="stat-label">מטלות פתוחות</div>
      </div>
      <div class="stat-card">
        <div class="stat-value c-success">${daysLeft}</div>
        <div class="stat-label">ימים לסוף הסמסטר</div>
      </div>
    </div>

    <div class="dash-grid">
      <div>
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">השיעור הבא</h3>
            <button type="button" class="btn btn-soft btn-sm" data-action="switch-tab" data-target="schedule">למערכת המלאה</button>
          </div>
          ${nextClassHtml}
        </div>

        <div class="card">
          <div class="card-header">
            <h3 class="card-title">הגשות קרובות</h3>
            <button type="button" class="btn btn-soft btn-sm" data-action="switch-tab" data-target="tasks">לכל המטלות (${openTasks.length})</button>
          </div>
          <div class="task-list">${upcomingHtml}</div>
        </div>
      </div>

      <div>
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">השבוע</h3>
            <span class="card-sub">${formatHebDate(weekDates[0])} – ${formatHebDate(weekDates[4])}</span>
          </div>
          <div class="mini-week">${miniWeekHtml}</div>
        </div>

        <div class="card">
          <div class="card-header">
            <h3 class="card-title">פערים בשיעורים</h3>
            <button type="button" class="btn btn-soft btn-sm" data-action="switch-tab" data-target="lessons">למעקב</button>
          </div>
          ${gapsHtml}
        </div>
      </div>
    </div>
  `;
}

function renderTaskRow(t) {
  const c = getCourse(t.courseId);
  const badge = getDueBadge(t.dueDate, t.done, t.hidden, t.source);
  const safeId = escapeHtml(t.id);
  const safeSource = escapeHtml(t.source);

  let actionBtn = "";
  if (t.source === "manual") {
    if (t.hidden) {
      actionBtn = `
        <button type="button" class="task-action-btn restore" title="שחזור מטלה" data-action="restore-manual" data-id="${safeId}">↩️</button>
        <button type="button" class="task-action-btn" title="מחיקה לצמיתות" data-action="delete-manual-permanent" data-id="${safeId}">❌</button>
      `;
    } else {
      actionBtn = `<button type="button" class="task-action-btn" title="העברה ללא רלוונטי (ניתן לשחזר)" data-action="archive-manual" data-id="${safeId}">🗑️</button>`;
    }
  } else if (t.hidden) {
    actionBtn = `<button type="button" class="task-action-btn restore" title="שחזור מטלה" data-action="restore-moodle" data-id="${safeId}">↩️</button>`;
  } else {
    actionBtn = `<button type="button" class="task-action-btn" title="סימון כלא רלוונטית" data-action="ignore-moodle" data-id="${safeId}">🚫</button>`;
  }

  const checkBtn = t.hidden
    ? `<button type="button" class="task-check disabled" disabled title="יש לשחזר כדי לסמן">–</button>`
    : `<button type="button" class="task-check ${t.done ? "checked" : ""}" data-action="toggle-task" data-source="${safeSource}" data-id="${safeId}">${t.done ? "✓" : ""}</button>`;

  const myDayButton = !t.done && !t.hidden
    ? `<button type="button" class="task-action-btn" title="${isMyDayTask(t) ? "הסרה מהיום שלי" : "הוספה להיום שלי"}" data-action="toggle-myday" data-source="${safeSource}" data-id="${safeId}">${isMyDayTask(t) ? "☀️" : "☆"}</button>`
    : "";

  const datePart = t.dueDate
    ? `<span>• ${formatHebDate(t.dueDate)}${t.dueTime ? ` (${escapeHtml(t.dueTime)})` : ""}</span>`
    : "";

  const yesterdayBadge = (!t.done && !t.hidden && wasMyDayYesterday(t))
    ? `<span class="badge badge-warning">☀️ הייתה בהיום שלי אתמול</span>`
    : "";

  return `
    <div class="task-item ${t.done ? "done" : ""} ${t.hidden ? "ignored" : ""}">
      ${checkBtn}
      <div class="task-body">
        <div class="task-title">${escapeHtml(t.title)}</div>
        <div class="task-meta">
          <span style="display:inline-flex; align-items:center; gap:5px; font-weight:600; color:var(--text);">
            <span class="course-dot" style="background:${c.color};"></span>
            ${escapeHtml(c.shortName || t.rawCourse || "כללי")}
          </span>
          ${datePart}
          <span class="badge ${badge.cls}">${escapeHtml(badge.text)}</span>
          ${yesterdayBadge}
          <span class="badge badge-muted">${t.source === "moodle" ? "Moodle" : "ידני"}</span>
        </div>
        ${t.notes ? `<div class="helper-text" style="margin-top:5px;">${escapeHtml(t.notes)}</div>` : ""}
      </div>
      <div class="task-actions">${myDayButton}${actionBtn}</div>
    </div>
  `;
}

function renderTasksTab() {
  const allTasks = getAllTasks();
  const ignoredCount = allTasks.filter(t => t.hidden).length;

  const filtered = allTasks.filter(t => {
    if (state.taskFilterCourse !== "all" && t.courseId !== state.taskFilterCourse) return false;
    if (state.taskFilterStatus === "open") return !t.done && !t.hidden;
    if (state.taskFilterStatus === "done") return t.done && !t.hidden;
    if (state.taskFilterStatus === "ignored") return t.hidden;
    return !t.hidden;
  });

  const courseChips = [
    `<button type="button" class="chip ${state.taskFilterCourse === "all" ? "active" : ""}" data-action="set-task-course" data-course="all">הכול</button>`,
    ...(state.data.courses || []).map(c => `
      <button type="button" class="chip ${state.taskFilterCourse === c.id ? "active" : ""}" data-action="set-task-course" data-course="${escapeHtml(c.id)}">
        <span class="course-dot" style="background:${sanitizeColor(c.color)};"></span>
        ${escapeHtml(c.shortName || c.name)}
      </button>
    `)
  ].join("");

  const calendarTasks = allTasks.filter(t => !t.hidden && Boolean(t.dueDate) && (state.taskFilterCourse === "all" || t.courseId === state.taskFilterCourse));
  const bodyHtml = state.taskView === "list"
    ? (filtered.length
        ? `<div class="task-list">${filtered.map(renderTaskRow).join("")}</div>`
        : `<div class="card empty-state">אין מטלות להצגה בסינון הנוכחי.</div>`)
    : renderTasksCalendar(calendarTasks);

  return `
    <div class="card" style="padding:14px 16px;">
      <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; margin-bottom:12px;">
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <div class="segmented">
            <button type="button" class="${state.taskFilterStatus === "open" ? "active" : ""}" data-action="set-task-status" data-status="open">פתוחות</button>
            <button type="button" class="${state.taskFilterStatus === "done" ? "active" : ""}" data-action="set-task-status" data-status="done">הושלמו</button>
            <button type="button" class="${state.taskFilterStatus === "ignored" ? "active" : ""}" data-action="set-task-status" data-status="ignored">לא רלוונטיות${ignoredCount ? ` (${ignoredCount})` : ""}</button>
            <button type="button" class="${state.taskFilterStatus === "all" ? "active" : ""}" data-action="set-task-status" data-status="all">הכול</button>
          </div>
          <div class="segmented">
            <button type="button" class="${state.taskView === "list" ? "active" : ""}" data-action="set-task-view" data-view="list">רשימה</button>
            <button type="button" class="${state.taskView === "calendar" ? "active" : ""}" data-action="set-task-view" data-view="calendar">לוח שנה</button>
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-add-task">+ מטלה חדשה</button>
      </div>
      <div class="chips-row" style="margin-bottom:0;">${courseChips}</div>
    </div>
    ${bodyHtml}
  `;
}

function renderTasksCalendar(tasks) {
  const year = state.calYear, month = state.calMonth;
  const startDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevDays = new Date(year, month, 0).getDate();
  const today = todayISO();

  const byDate = {};
  tasks.forEach(t => {
    if (!t.dueDate) return;
    if (!byDate[t.dueDate]) byDate[t.dueDate] = [];
    byDate[t.dueDate].push(t);
  });

  const cells = [];
  for (let i = startDow - 1; i >= 0; i--) {
    cells.push(`<div class="cal-cell other"><div class="cal-num">${prevDays - i}</div></div>`);
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const dayTasks = byDate[iso] || [];
    cells.push(`
      <div class="cal-cell ${iso === today ? "today" : ""}">
        <div class="cal-num">${d}</div>
        ${dayTasks.map(t => {
          const c = getCourse(t.courseId);
          return `<div class="cal-pill ${t.done ? "done" : ""}" style="background:${c.color};" title="${escapeHtml(t.title)}" data-action="toggle-task" data-source="${escapeHtml(t.source)}" data-id="${escapeHtml(t.id)}">${escapeHtml(t.title)}</div>`;
        }).join("")}
      </div>
    `);
  }

  return `
    <div class="card">
      <div class="cal-header">
        <button type="button" class="btn btn-soft btn-sm" data-action="shift-cal" data-delta="-1">◀ הקודם</button>
        <strong style="font-size:16px;">${HEB_MONTHS[month]} ${year}</strong>
        <button type="button" class="btn btn-soft btn-sm" data-action="shift-cal" data-delta="1">הבא ▶</button>
      </div>
      <div class="cal-grid">
        ${HEB_DAYS_SHORT.map(d => `<div class="cal-dow">${d}</div>`).join("")}
        ${cells.join("")}
      </div>
    </div>
  `;
}

function renderLessonsTab() {
  const courses = (state.data.courses || []).filter(c => (c.lecturesCount + c.tutorialsCount + c.workshopsCount) > 0);
  const lessons = state.data.lessons || {};
  const curWeek = getCurrentSemesterWeek();

  const cardsHtml = courses.map(c => {
    const color = sanitizeColor(c.color);
    let done = 0, active = 0;
    const groups = [
      { type: "lecture", label: "הרצאות", count: c.lecturesCount },
      { type: "tutorial", label: "תרגולים", count: c.tutorialsCount },
      { type: "workshop", label: "סדנאות", count: c.workshopsCount },
    ].filter(g => g.count > 0);

    groups.forEach(g => {
      for (let i = 1; i <= g.count; i++) {
        const st = lessons[`${c.id}_${g.type}_${i}`] || "todo";
        if (st !== "skipped") active++;
        if (st === "done") done++;
      }
    });

    const pct = active ? Math.round((done / active) * 100) : 0;

    return `
      <div class="card">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px;">
          <div style="display:flex; align-items:center; gap:9px;">
            <span class="course-dot" style="width:12px; height:12px; background:${color};"></span>
            <h3 class="card-title">${escapeHtml(c.name)}</h3>
          </div>
          <span style="font-size:13px; font-weight:700; color:var(--text-muted);">${done}/${active} (${pct}%)</span>
        </div>
        <div class="course-progress-bar">
          <div class="course-progress-fill" style="width:${pct}%; background:${color};"></div>
        </div>
        ${groups.map(g => `
          <div class="lesson-group-title">${g.label}</div>
          <div class="lesson-pills">
            ${Array.from({ length: g.count }, (_, idx) => {
              const num = idx + 1;
              const st = lessons[`${c.id}_${g.type}_${num}`] || "todo";
              return `
                <button type="button" class="lesson-pill ${st} ${num === curWeek ? "current-week" : ""}"
                  title="לחיצה להחלפת מצב (שבוע ${num})"
                  data-action="cycle-lesson" data-course="${escapeHtml(c.id)}" data-type="${g.type}" data-num="${num}">
                  ${st === "done" ? "✓" : num}
                </button>
              `;
            }).join("")}
          </div>
        `).join("")}
      </div>
    `;
  }).join("");

  return `
    <div class="legend-bar">
      <span class="legend-item"><span class="legend-box" style="border:1.5px solid #cbd5e1; background:#f8fafc;"></span>לא הושלם</span>
      <span class="legend-item"><span class="legend-box" style="background:var(--success); color:#fff;">✓</span>הושלם</span>
      <span class="legend-item"><span class="legend-box" style="background:#e2e8f0; color:#64748b; text-decoration:line-through;">5</span>לא רלוונטי / חופש</span>
      <span class="legend-item" style="margin-right:auto;">מסגרת סגולה = שבוע נוכחי (${curWeek})</span>
    </div>
    ${cardsHtml}
  `;
}

function renderExamsTab() {
  const exams = (state.data.exams || [])
    .map(ex => ({ ...ex, activeDate: ex.activeMoed === "B" ? ex.moedB : ex.moedA, course: getCourse(ex.courseId) }))
    .filter(ex => ex.activeDate)
    .sort((a, b) => a.activeDate.localeCompare(b.activeDate));

  if (!exams.length) return `<div class="card empty-state">אין מבחנים מוגדרים בטאב Exams ב-Sheet.</div>`;

  const today = todayISO();
  const html = exams.map((ex, idx) => {
    const d = parseISO(ex.activeDate);
    const daysUntil = diffDays(today, ex.activeDate);
    const countdownBadge = daysUntil < 0
      ? `<span class="badge badge-muted">עבר</span>`
      : daysUntil === 0
        ? `<span class="badge badge-danger">היום!</span>`
        : `<span class="badge badge-primary">בעוד ${daysUntil} ימים</span>`;

    let connector = "";
    if (idx < exams.length - 1) {
      const studyDays = Math.max(0, diffDays(ex.activeDate, exams[idx + 1].activeDate) - 1);
      const gapCls = studyDays <= 2 ? "badge-danger" : studyDays <= 4 ? "badge-warning" : "badge-success";
      const gapText = studyDays === 0 ? "יום אחרי יום!" : studyDays === 1 ? "יום למידה אחד" : `${studyDays} ימי למידה`;
      connector = `<div class="exam-connector"><div class="exam-line"></div><span class="badge ${gapCls}">${gapText}</span></div>`;
    }

    return `
      <div class="exam-card" style="border-right-color:${ex.course.color};">
        <div class="exam-date-box">
          <div class="exam-day">${d.getDate()}</div>
          <div class="exam-month">${HEB_MONTHS[d.getMonth()]}</div>
        </div>
        <div class="exam-info">
          <div class="exam-name">${escapeHtml(ex.course.name)}</div>
          <div class="exam-meta">
            <span>יום ${HEB_DAYS[d.getDay()]}</span>
            ${countdownBadge}
            ${ex.room ? `<span>• ${escapeHtml(ex.room)}</span>` : ""}
          </div>
        </div>
        <div class="segmented">
          <button type="button" class="${ex.activeMoed === "A" ? "active" : ""}" data-action="set-exam-moed" data-course="${escapeHtml(ex.courseId)}" data-moed="A">מועד א'</button>
          <button type="button" class="${ex.activeMoed === "B" ? "active" : ""}" data-action="set-exam-moed" data-course="${escapeHtml(ex.courseId)}" data-moed="B">מועד ב'</button>
        </div>
      </div>
      ${connector}
    `;
  }).join("");

  return `
    <div class="card" style="padding:14px 16px;">
      <strong style="font-size:15px;">ציר מבחנים (${exams.length} קורסים)</strong>
      <div class="helper-text" style="margin:2px 0 0;">לחיצה על מועד א׳/ב׳ מחשבת מחדש את ימי הלמידה בין המבחנים.</div>
    </div>
    <div class="timeline">${html}</div>
  `;
}

function renderScheduleTab() {
  const weekDates = getWeekRangeISO(state.scheduleWeekOffset);
  const schedule = state.data.schedule || [];
  const activeTasks = getAllTasks().filter(t => !t.hidden && Boolean(t.dueDate));
  const today = todayISO();

  const daysHtml = [0, 1, 2, 3, 4, 5, 6].map(dIdx => {
    const iso = weekDates[dIdx];
    const dayEvents = schedule.filter(e => e.date === iso);
    const dayTasks = activeTasks.filter(t => t.dueDate === iso);
    if ((dIdx === 5 || dIdx === 6) && !dayEvents.length && !dayTasks.length) return "";

    const tasksBox = dayTasks.length ? `
      <div class="schedule-tasks-box">
        <div class="schedule-tasks-heading">📌 הגשות היום (${dayTasks.length})</div>
        ${dayTasks.map(t => {
          const c = getCourse(t.courseId);
          const safeId = escapeHtml(t.id);
          const quickBtn = t.source === "manual"
            ? `<button type="button" class="task-action-btn" title="העברה ללא רלוונטי (ניתן לשחזר)" data-action="archive-manual" data-id="${safeId}">🗑️</button>`
            : `<button type="button" class="task-action-btn" title="סימון כלא רלוונטית" data-action="ignore-moodle" data-id="${safeId}">🚫</button>`;
          return `
            <div class="schedule-task-mini ${t.done ? "done" : ""}">
              <button type="button" class="task-check ${t.done ? "checked" : ""}" style="width:19px; height:19px; margin-top:0;"
                data-action="toggle-task" data-source="${escapeHtml(t.source)}" data-id="${safeId}">
                ${t.done ? "✓" : ""}
              </button>
              <span class="course-dot" style="background:${c.color};"></span>
              <span class="sched-task-title">${escapeHtml(t.title)}</span>
              <span class="card-sub">${escapeHtml(c.shortName)}${t.dueTime ? ` • ${escapeHtml(t.dueTime)}` : ""}</span>
              ${quickBtn}
            </div>
          `;
        }).join("")}
      </div>
    ` : "";

    return `
      <div class="schedule-day-card" style="${iso === today ? "border-color:var(--primary);" : ""}">
        <div class="schedule-day-title">
          <span>יום ${HEB_DAYS[dIdx]} ${iso === today ? '<span class="badge badge-primary" style="margin-right:6px;">היום</span>' : ""}</span>
          <span class="card-sub">${formatHebDate(iso)}</span>
        </div>
        ${tasksBox}
        ${dayEvents.length ? dayEvents.map(ev => {
          const c = getCourse(ev.courseId);
          return `
            <div class="schedule-event" style="border-right-color:${c.color};">
              <div class="schedule-time">
                ${escapeHtml(ev.startTime)}
                <span>${escapeHtml(ev.endTime)}</span>
              </div>
              <div style="flex:1;">
                <div style="font-weight:700; font-size:14.5px;">${escapeHtml(c.name)}</div>
                <div class="card-sub" style="margin-top:2px;">
                  ${escapeHtml(ev.typeLabel)}
                  ${ev.location ? ` • ${escapeHtml(ev.location)}` : ""}
                  ${ev.lecturer ? ` • ${escapeHtml(ev.lecturer)}` : ""}
                </div>
              </div>
            </div>
          `;
        }).join("") : (dayTasks.length ? "" : `<div class="card-sub">יום חופשי ✨</div>`)}
      </div>
    `;
  }).join("");

  return `
    <div class="card" style="padding:14px 16px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
      <div class="segmented">
        <button type="button" class="${state.scheduleWeekOffset === 0 ? "active" : ""}" data-action="set-schedule-week" data-offset="0">השבוע</button>
        <button type="button" class="${state.scheduleWeekOffset === 1 ? "active" : ""}" data-action="set-schedule-week" data-offset="1">שבוע הבא</button>
      </div>
      <span class="helper-text" style="margin:0;">כולל שיעורים מיומן "מערכת שעות" והגשות מסונכרנות עם Google Tasks.</span>
    </div>
    ${daysHtml}
  `;
}

// ==========================
// Interactions (with Rollback)
// ==========================
function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function shiftCalMonth(delta) {
  const d = new Date(state.calYear, state.calMonth + delta, 1);
  state.calYear = d.getFullYear();
  state.calMonth = d.getMonth();
  render();
}

function toggleTask(source, id) {
  if (source === "moodle") {
    const item = (state.data.moodleAssignments || []).find(t => t.id === id);
    if (!item || item.ignored) return;
    const nextStatus = item.done ? "open" : "done";
    const meta = { title: item.title, courseId: item.courseId, dueDate: item.dueDate, dueTime: item.dueTime, notes: item.description || "" };
    enqueueMutation(
      d => {
        const target = (d.moodleAssignments || []).find(t => t.id === id);
        if (target) { target.done = nextStatus === "done"; target.status = nextStatus; target.ignored = false; }
        if (nextStatus !== "open" && d.myDay) delete d.myDay["moodle:" + id];
      },
      { action: "setMoodleStatus", eventKey: id, status: nextStatus, taskMeta: meta }
    );
  } else {
    const item = (state.data.manualTasks || []).find(t => t.id === id);
    if (!item || item.archived || item.status === "archived") return;
    const nextStatus = item.done ? "open" : "done";
    enqueueMutation(
      d => {
        const target = (d.manualTasks || []).find(t => t.id === id);
        if (target) { target.done = nextStatus === "done"; target.status = nextStatus; target.archived = false; }
        if (nextStatus !== "open" && d.myDay) delete d.myDay["manual:" + id];
      },
      { action: "setManualStatus", id, status: nextStatus }
    );
  }
}

function setMoodleTaskStatus(id, nextStatus) {
  const item = (state.data.moodleAssignments || []).find(t => t.id === id);
  if (!item) return;
  const meta = { title: item.title, courseId: item.courseId, dueDate: item.dueDate, dueTime: item.dueTime, notes: item.description || "" };
  enqueueMutation(
    d => {
      const target = (d.moodleAssignments || []).find(t => t.id === id);
      if (target) {
        target.status = nextStatus;
        target.ignored = nextStatus === "ignored";
        target.done = nextStatus === "done";
      }
      if (nextStatus !== "open" && d.myDay) delete d.myDay["moodle:" + id];
    },
    { action: "setMoodleStatus", eventKey: id, status: nextStatus, taskMeta: meta },
    nextStatus === "ignored" ? "סומנה כלא רלוונטית והוסרה מ-Google Tasks" : "המטלה שוחזרה"
  );
}

function setManualTaskStatus(id, nextStatus) {
  const item = (state.data.manualTasks || []).find(t => t.id === id);
  if (!item) return;
  enqueueMutation(
    d => {
      const target = (d.manualTasks || []).find(t => t.id === id);
      if (target) {
        target.status = nextStatus;
        target.archived = nextStatus === "archived";
        target.done = nextStatus === "done";
      }
      if (nextStatus !== "open" && d.myDay) delete d.myDay["manual:" + id];
    },
    { action: "setManualStatus", id, status: nextStatus },
    nextStatus === "archived" ? "הועברה ל'לא רלוונטיות' (ניתן לשחזר)" : "המטלה שוחזרה"
  );
}

function deleteManualPermanent(id) {
  if (!window.confirm("למחוק את המטלה לצמיתות? פעולה זו אינה ניתנת לשחזור.")) return;
  enqueueMutation(
    d => {
      d.manualTasks = (d.manualTasks || []).filter(t => t.id !== id);
      if (d.myDay) delete d.myDay["manual:" + id];
    },
    { action: "deleteManualTask", id },
    "המטלה נמחקה לצמיתות"
  );
}

function cycleLesson(courseId, type, num) {
  const key = `${courseId}_${type}_${num}`;
  const cur = (state.data.lessons || {})[key] || "todo";
  const next = cur === "todo" ? "done" : cur === "done" ? "skipped" : "todo";
  enqueueMutation(
    d => {
      if (!d.lessons) d.lessons = {};
      d.lessons[key] = next;
    },
    { action: "setLessonStatus", courseId, type, num, status: next }
  );
}

function setExamMoed(courseId, moed) {
  const ex = (state.data.exams || []).find(e => e.courseId === courseId);
  if (!ex || ex.activeMoed === moed) return;
  enqueueMutation(
    d => {
      const target = (d.exams || []).find(e => e.courseId === courseId);
      if (target) target.activeMoed = moed;
    },
    { action: "setExamMoed", courseId, activeMoed: moed }
  );
}

// ==========================
// Modals & Settings
// ==========================
function openSettings() {
  const cfg = loadConfig() || { url: "", secret: "" };
  document.getElementById("cfgUrl").value = cfg.url || "";
  document.getElementById("cfgSecret").value = cfg.secret || "";
  document.getElementById("lastSyncText").textContent = state.data?.fetchedAt
    ? "סנכרון אחרון: " + new Date(state.data.fetchedAt).toLocaleString("he-IL")
    : "טרם בוצע סנכרון";
  document.getElementById("settingsModal").classList.add("open");
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove("open");
}

function saveCredentials(url, secret) {
  if (!isValidServerUrl(url)) {
    showToast("כתובת לא תקינה — חייבת להתחיל ב-https://script.google.com/macros/s/ ולהסתיים ב-/exec", "error", 4000);
    return false;
  }
  if (!secret || secret.length < 8) {
    showToast("המפתח הסודי קצר מדי (לפחות 8 תווים)", "error");
    return false;
  }
  const cleanUrl = url.trim();
  const cleanSecret = secret.trim();
  const prev = loadConfig();
  const changed = !prev || prev.url !== cleanUrl || prev.secret !== cleanSecret;
  if (changed) {
    localStorage.removeItem(STORAGE_CACHE);
    resetSessionState();
  }
  localStorage.setItem(STORAGE_CFG, JSON.stringify({ url: cleanUrl, secret: cleanSecret }));
  return true;
}

async function handleSettingsSubmit(e) {
  e.preventDefault();
  const url = document.getElementById("cfgUrl").value.trim();
  const secret = document.getElementById("cfgSecret").value.trim();
  const prev = loadConfig();
  const changed = !prev || prev.url !== url || prev.secret !== secret;
  let finishedCleanly = true;

  if (changed && hasPendingSaves()) {
    const proceed = window.confirm(
      "יש כרגע פעולות שמירה פעילות ברקע. בקשה שכבר נשלחה עשויה עדיין להתבצע בשרת הקודם.\n\nלחצו 'אישור' כדי להמתין לסיום השמירה ואז להחליף חיבור, או 'ביטול' כדי לחזור."
    );
    if (!proceed) return;
    state.disconnectPending = true;
    showToast("ממתין לסיום פעולות השמירה לפני החלפת החיבור...", "info", 4000);
    finishedCleanly = await waitForQueueIdle(15000);
  }

  if (!saveCredentials(url, secret)) {
    state.disconnectPending = false;
    return;
  }
  closeModal("settingsModal");
  if (!finishedCleanly) {
    showToast(
      "החיבור הוחלף, אך פעולת שמירה קודמת לא הספיקה להסתיים ועשויה עדיין להתבצע בשרת הקודם",
      "warning",
      5000
    );
    fetchData(false);
  } else {
    fetchData(true);
  }
}

function handleSetupSubmit(e) {
  e.preventDefault();
  const url = document.getElementById("setupUrl").value.trim();
  const secret = document.getElementById("setupSecret").value.trim();
  if (!saveCredentials(url, secret)) return;
  fetchData(true);
}

async function clearLocalData() {
  let finishedCleanly = true;
  if (hasPendingSaves()) {
    const proceed = window.confirm(
      "יש כרגע פעולות שמירה פעילות ברקע. בקשה שכבר נשלחה עשויה עדיין להישמר בשרת גם אם מתנתקים עכשיו.\n\nלחצו 'אישור' כדי להמתין לסיום מסודר של השמירה ורק אז לנתק, או 'ביטול' כדי לבטל את ההתנתקות."
    );
    if (!proceed) return;
    state.disconnectPending = true;
    showToast("ממתין לסיום פעולות השמירה לפני ההתנתקות...", "info", 4000);
    finishedCleanly = await waitForQueueIdle(15000);
  }

  localStorage.removeItem(STORAGE_CFG);
  localStorage.removeItem(STORAGE_CACHE);
  resetSessionState();
  closeModal("settingsModal");
  renderSetupScreen();
  showToast(
    finishedCleanly
      ? "המכשיר נותק והנתונים המקומיים נמחקו"
      : "המכשיר נותק (בקשה שכבר נשלחה עשויה עדיין להישמר בשרת)",
    finishedCleanly ? "info" : "warning",
    4000
  );
}

function openAddTaskModal() {
  const select = document.getElementById("newTaskCourse");
  select.textContent = "";
  const genOpt = document.createElement("option");
  genOpt.value = "general";
  genOpt.textContent = "כללי";
  select.appendChild(genOpt);
  (state.data.courses || []).forEach(c => {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = c.name;
    select.appendChild(opt);
  });
  document.getElementById("newTaskTitle").value = "";
  document.getElementById("newTaskDate").value = "";
  document.getElementById("newTaskTime").value = "";
  document.getElementById("newTaskNotes").value = "";
  document.getElementById("taskModal").classList.add("open");
}

function handleManualTaskSubmit(e) {
  e.preventDefault();
  const dueDate = document.getElementById("newTaskDate").value.trim();
  const dueTime = dueDate ? (document.getElementById("newTaskTime").value.trim() || "23:59") : "";
  const task = {
    id: "m_" + Date.now(),
    courseId: document.getElementById("newTaskCourse").value,
    title: document.getElementById("newTaskTitle").value.trim(),
    dueDate: dueDate,
    dueTime: dueTime,
    done: false,
    notes: document.getElementById("newTaskNotes").value.trim(),
    createdAt: new Date().toISOString(),
  };
  if (!task.title) return;
  closeModal("taskModal");
  enqueueMutation(
    d => {
      if (!d.manualTasks) d.manualTasks = [];
      if (!d.manualTasks.some(t => t.id === task.id)) {
        d.manualTasks.push({ ...task, status: "open", archived: false });
      }
    },
    { action: "addManualTask", ...task },
    "המטלה נוספה וסונכרנה ל-Google Tasks"
  );
}

let toastTimer;
function showToast(msg, level = "info", duration = 2600) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.toggle("toast-error", level === "error" || level === true);
  el.classList.toggle("toast-warning", level === "warning");
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), duration);
}

init();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}
