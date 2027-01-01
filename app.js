"use strict";

const CLIENT_VERSION = "9.2";
const LATEST_SERVER_VERSION = "9.2";
const MIN_REQUIRED_SERVER_VERSION = "8.2";
const SERVER_UPDATE_NOTES = "תפריט הקמה אוטומטי בגיליון, בדיקת תקינות, מתג ניקוי מטלות יתומות והגנה מיומן Moodle ריק.";
const SERVER_UPDATE_GUIDE_URL = ""; // אופציונלי: קישור https למדריך העדכון

const STORAGE_CFG = "semester_control_cfg_v1";
const STORAGE_CACHE = "semester_control_cache_v1";
const APPS_SCRIPT_URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const AUTO_REFRESH_COOLDOWN_MS = 45000;
const COURSE_COLOR_PALETTE = ["#6366f1", "#f59e0b", "#10b981", "#8b5cf6", "#ec4899", "#0ea5e9", "#ef4444", "#14b8a6", "#f97316", "#64748b"];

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
  shownRequiredUpdateToast: false,
  lastFetchTs: 0,
  taskFilterCourse: "all",
  taskFilterStatus: "open", // open | done | ignored | all
  taskView: "list", // list | calendar
  calMonth: new Date().getMonth(),
  calYear: new Date().getFullYear(),
  scheduleWeekOffset: 0,
  semesterEditor: {
    tab: "general",
    busy: false,
    previewNotice: "",
    settings: null,
    courses: [],
    newSemName: "",
    newSemStart: "",
    newSemEnd: "",
    newSemWeeks: 13,
    clearManualOnNew: true,
  },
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


function compareVersionNums(a, b) {
  const pa = String(a || "").replace(/^v/i, "").split(".").map(n => parseInt(n, 10) || 0);
  const pb = String(b || "").replace(/^v/i, "").split(".").map(n => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}

function getServerVersionStatus(data) {
  if (!data) return null;
  const raw = typeof data.serverVersion === "string" ? data.serverVersion.trim() : "";
  const orphanMode = data.orphanCleanupMode === "active" ? "active" : "dry_run";
  if (!raw) {
    return {
      installed: "9.1 או קודמת",
      latest: LATEST_SERVER_VERSION,
      state: "optional",
      orphanMode: orphanMode,
      notes: SERVER_UPDATE_NOTES,
    };
  }
  if (compareVersionNums(raw, MIN_REQUIRED_SERVER_VERSION) < 0) {
    return {
      installed: raw,
      latest: LATEST_SERVER_VERSION,
      state: "required",
      orphanMode: orphanMode,
      notes: SERVER_UPDATE_NOTES,
    };
  }
  if (compareVersionNums(raw, LATEST_SERVER_VERSION) < 0) {
    return {
      installed: raw,
      latest: LATEST_SERVER_VERSION,
      state: "optional",
      orphanMode: orphanMode,
      notes: SERVER_UPDATE_NOTES,
    };
  }
  return {
    installed: raw,
    latest: LATEST_SERVER_VERSION,
    state: "up_to_date",
    orphanMode: orphanMode,
    notes: "",
  };
}

function renderServerVersionBox() {
  const box = document.getElementById("serverVersionBox");
  if (!box) return;
  const st = getServerVersionStatus(state.data);
  if (!st) {
    box.innerHTML = `<div class="helper-text">גרסת ממשק: v${escapeHtml(CLIENT_VERSION)}</div>`;
    return;
  }
  const hasGuideLink = typeof SERVER_UPDATE_GUIDE_URL === "string" && /^https:\/\//.test(SERVER_UPDATE_GUIDE_URL.trim());
  const guideHtml = hasGuideLink
    ? `<div style="margin-top:6px;"><a href="${escapeHtml(SERVER_UPDATE_GUIDE_URL.trim())}" target="_blank" rel="noopener noreferrer" style="color:var(--primary); font-weight:700;">📖 להוראות העדכון</a></div>`
    : `<div class="helper-text" style="margin-top:5px;">לעדכון: מדביקים את Code.gs החדש ב-Apps Script ◄ פריסה ◄ ניהול פריסות ◄ ✏️ ◄ גרסה חדשה.</div>`;

  if (st.state === "up_to_date") {
    const modeLabel = st.orphanMode === "active" ? "פעיל" : "מצב בדיקה (Dry-Run)";
    box.innerHTML = `
      <div style="background:var(--success-soft); border:1px solid #a7f3d0; border-radius:12px; padding:9px 11px; font-size:12.5px; color:#065f46;">
        <div><strong>✅ השרת מעודכן (v${escapeHtml(st.installed)})</strong> • ממשק v${escapeHtml(CLIENT_VERSION)}</div>
        <div style="margin-top:3px; opacity:0.9;">ניקוי מטלות יתומות: ${escapeHtml(modeLabel)} (נשלט מתפריט הגיליון)</div>
      </div>
    `;
  } else if (st.state === "required") {
    box.innerHTML = `
      <div style="background:var(--danger-soft); border:1px solid #fecaca; border-radius:12px; padding:10px 12px; font-size:12.5px; color:#991b1b;">
        <div><strong>⚠️ נדרש עדכון שרת לגרסה v${escapeHtml(st.latest)} (עדכון הכרחי)</strong></div>
        <div style="margin-top:3px;">גרסה מותקנת: v${escapeHtml(st.installed)}</div>
        ${st.notes ? `<div style="margin-top:4px;">${escapeHtml(st.notes)}</div>` : ""}
        ${guideHtml}
      </div>
    `;
  } else {
    box.innerHTML = `
      <div style="background:var(--warning-soft); border:1px solid #fde68a; border-radius:12px; padding:10px 12px; font-size:12.5px; color:#92400e;">
        <div><strong>🔄 זמינה גרסת שרת v${escapeHtml(st.latest)} (עדכון אופציונלי)</strong></div>
        <div style="margin-top:3px;">גרסה מותקנת: ${escapeHtml(st.installed)} • האפליקציה ממשיכה לעבוד כרגיל</div>
        ${st.notes ? `<div style="margin-top:4px;">מה חדש: ${escapeHtml(st.notes)}</div>` : ""}
        ${guideHtml}
      </div>
    `;
  }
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

  document.getElementById("refreshBtn").addEventListener("click", () => fetchData(true, "syncGoogleTasks"));
  document.getElementById("settingsBtn").addEventListener("click", openSettings);
  document.getElementById("settingsForm").addEventListener("submit", handleSettingsSubmit);
  document.getElementById("addTaskForm").addEventListener("submit", handleManualTaskSubmit);

  document.querySelectorAll(".modal-backdrop").forEach(bd => {
    bd.addEventListener("click", e => {
      if (e.target !== bd) return;
      if (bd.id === "semesterModal" && state.semesterEditor.busy) return;
      bd.classList.remove("open");
    });
  });

  const triggerAutoRefresh = () => {
    if (document.visibilityState !== "visible") return;
    const cfg = loadConfig();
    if (!cfg || !isValidServerUrl(cfg.url) || !cfg.secret) return;
    if (state.loading || state.disconnectPending || state.queueRunning || state.pendingQueue.length > 0 || state.semesterEditor.busy) return;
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
      case "open-semester-settings":
        openSemesterSettings(el.dataset.semtab || "general");
        break;
      case "set-sem-tab":
        if (!state.semesterEditor.busy) {
          state.semesterEditor.tab = el.dataset.semtab || "general";
          renderSemesterModal();
        }
        break;
      case "preview-cal-import":
        handlePreviewFromCalendar();
        break;
      case "trigger-ics-upload": {
        const inp = document.getElementById("icsFileInput");
        if (inp) { inp.value = ""; inp.click(); }
        break;
      }
      case "discard-sem-preview":
        loadSemesterEditorFromState();
        renderSemesterModal();
        showToast("התצוגה המקדימה בוטלה");
        break;
      case "add-sem-course":
        addSemesterEditorCourse();
        break;
      case "remove-sem-course":
        removeSemesterEditorCourse(Number(el.dataset.idx));
        break;
      case "save-semester-config":
        handleSaveSemesterConfig();
        break;
      case "start-new-semester":
        handleArchiveAndStartNew();
        break;
      case "restore-archive":
        handleRestoreArchive(el.dataset.archiveId, el.dataset.archiveName || "");
        break;
    }
  });

  const icsInput = document.getElementById("icsFileInput");
  if (icsInput) {
    icsInput.addEventListener("change", handleIcsFileSelected);
  }

  const semModal = document.getElementById("semesterModal");
  if (semModal) {
    const syncEditorField = e => {
      const target = e.target;
      if (!target) return;
      if (target.dataset.semField && state.semesterEditor.settings) {
        const f = target.dataset.semField;
        state.semesterEditor.settings[f] = f === "totalWeeks" ? Number(target.value) || "" : target.value;
      } else if (target.dataset.newsemField) {
        const f = target.dataset.newsemField;
        if (target.type === "checkbox") state.semesterEditor[f] = target.checked;
        else state.semesterEditor[f] = f === "newSemWeeks" ? (Number(target.value) || "") : target.value;
      } else if (target.dataset.courseField !== undefined && target.dataset.courseIdx !== undefined) {
        const idx = Number(target.dataset.courseIdx);
        const c = state.semesterEditor.courses[idx];
        if (!c) return;
        const f = target.dataset.courseField;
        if (target.type === "checkbox") {
          c[f] = target.checked;
          const card = target.closest(".course-edit-card");
          if (card) card.classList.toggle("inactive", !c.active);
        } else if (f === "lecturesCount" || f === "tutorialsCount" || f === "workshopsCount") {
          c[f] = Math.max(0, Math.min(50, Number(target.value) || 0));
        } else {
          c[f] = target.value;
        }
      }
    };
    semModal.addEventListener("input", syncEditorField);
    semModal.addEventListener("change", syncEditorField);
  }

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
  state.shownRequiredUpdateToast = false;
  state.lastFetchTs = 0;
  state.semesterEditor = {
    tab: "general",
    busy: false,
    previewNotice: "",
    settings: null,
    courses: [],
    newSemName: "",
    newSemStart: "",
    newSemEnd: "",
    newSemWeeks: 13,
    clearManualOnNew: true,
  };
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
    err.serverError = json && json.error ? String(json.error) : "";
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
    const verStatus = getServerVersionStatus(json);
    if ((json.tasksSync && json.tasksSync.ok === false) || (json.myDaySync && json.myDaySync.ok === false)) {
      showToast("הנתונים נטענו, אך סנכרון Google Tasks או היום שלי נכשל חלקית — נסו שוב בעוד רגע", "warning", 4500);
    } else if (verStatus && verStatus.state === "required" && !state.shownRequiredUpdateToast) {
      state.shownRequiredUpdateToast = true;
      showToast("נדרש עדכון שרת לגרסה v" + verStatus.latest + " — פרטים בהגדרות (⚙️)", "warning", 5000);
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
  if (state.taskFilterCourse !== "all" && state.taskFilterCourse !== "general" && !(state.data.courses || []).some(c => c.id === state.taskFilterCourse)) {
    state.taskFilterCourse = "all";
  }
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
    `),
    `<button type="button" class="chip ${state.taskFilterCourse === "general" ? "active" : ""}" data-action="set-task-course" data-course="general"><span class="course-dot" style="background:#64748b;"></span>כללי</button>`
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

  if (!courses.length) {
    return `
      <div class="card empty-state">
        <div style="margin-bottom:12px;">אין קורסים מוגדרים עדיין לסמסטר זה.</div>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-semester-settings" data-semtab="general">🎓 הגדרת או ייבוא קורסים</button>
      </div>
    `;
  }

  return `
    <div class="legend-bar">
      <span class="legend-item"><span class="legend-box" style="border:1.5px solid #cbd5e1; background:#f8fafc;"></span>לא הושלם</span>
      <span class="legend-item"><span class="legend-box" style="background:var(--success); color:#fff;">✓</span>הושלם</span>
      <span class="legend-item"><span class="legend-box" style="background:#e2e8f0; color:#64748b; text-decoration:line-through;">5</span>לא רלוונטי / חופש</span>
      <span class="legend-item" style="margin-right:auto;">מסגרת סגולה = שבוע נוכחי (${curWeek})</span>
      <button type="button" class="btn btn-soft btn-sm" data-action="open-semester-settings" data-semtab="courses">⚙️ עריכת קורסים</button>
    </div>
    ${cardsHtml}
  `;
}

function renderExamsTab() {
  const activeCourseIds = new Set((state.data.courses || []).map(c => c.id));
  const exams = (state.data.exams || [])
    .filter(ex => activeCourseIds.has(ex.courseId))
    .map(ex => {
      const effectiveMoed = (ex.activeMoed === "B" && ex.moedB) || (!ex.moedA && ex.moedB) ? "B" : "A";
      const activeDate = effectiveMoed === "B" ? ex.moedB : ex.moedA;
      return { ...ex, activeMoed: effectiveMoed, activeDate, course: getCourse(ex.courseId) };
    })
    .filter(ex => ex.activeDate)
    .sort((a, b) => a.activeDate.localeCompare(b.activeDate));

  if (!exams.length) {
    return `
      <div class="card empty-state">
        <div style="margin-bottom:12px;">אין מבחנים מוגדרים לסמסטר זה.</div>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-semester-settings" data-semtab="courses">🎓 הוספה או ייבוא מבחנים</button>
      </div>
    `;
  }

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
          <button type="button" class="${ex.activeMoed === "A" ? "active" : ""}" ${!ex.moedA ? 'disabled title="לא הוזן תאריך למועד א׳"' : ""} data-action="set-exam-moed" data-course="${escapeHtml(ex.courseId)}" data-moed="A">מועד א'</button>
          <button type="button" class="${ex.activeMoed === "B" ? "active" : ""}" ${!ex.moedB ? 'disabled title="לא הוזן תאריך למועד ב׳"' : ""} data-action="set-exam-moed" data-course="${escapeHtml(ex.courseId)}" data-moed="B">מועד ב'</button>
        </div>
      </div>
      ${connector}
    `;
  }).join("");

  return `
    <div class="card" style="padding:14px 16px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
      <div>
        <strong style="font-size:15px;">ציר מבחנים (${exams.length} קורסים)</strong>
        <div class="helper-text" style="margin:2px 0 0;">לחיצה על מועד א׳/ב׳ מחשבת מחדש את ימי הלמידה בין המבחנים.</div>
      </div>
      <button type="button" class="btn btn-soft btn-sm" data-action="open-semester-settings" data-semtab="courses">⚙️ עריכת מועדים</button>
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
  if ((moed === "A" && !ex.moedA) || (moed === "B" && !ex.moedB)) return;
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
  renderServerVersionBox();
  document.getElementById("settingsModal").classList.add("open");
}

function closeModal(id, force = false) {
  if (!force && id === "semesterModal" && state.semesterEditor.busy) return;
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

// ==========================
// Semester Settings, CheeseFork Import & Safe Archiving (v9.2)
// ==========================
function normalizeCourseNameClient(s) {
  return String(s || "")
    .replace(/['"״׳`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function suggestShortNameClient(fullName) {
  const clean = String(fullName || "").trim();
  if (clean.length <= 16) return clean;
  const words = clean.split(/\s+/);
  if (words.length >= 2) {
    const two = words.slice(0, 2).join(" ");
    if (two.length <= 18) return two;
  }
  return clean.slice(0, 16).trim();
}

function loadSemesterEditorFromState() {
  const s = state.data?.settings || {};
  const allCourses = state.data?.allCourses || state.data?.courses || [];
  const exams = state.data?.exams || [];

  state.semesterEditor.previewNotice = "";
  state.semesterEditor.settings = {
    semesterName: String(s.semesterName || ""),
    semesterStart: String(s.semesterStart || ""),
    semesterEnd: String(s.semesterEnd || ""),
    totalWeeks: Number(s.totalWeeks) || 13,
    moodleCalendarName: String(s.moodleCalendarName || "Moodle Assignments"),
    scheduleCalendarName: String(s.scheduleCalendarName || "מערכת שעות"),
  };

  state.semesterEditor.courses = allCourses.map(c => {
    const ex = exams.find(e => e.courseId === c.id) || {};
    return {
      id: String(c.id || ""),
      name: String(c.name || ""),
      shortName: String(c.shortName || c.name || ""),
      color: sanitizeColor(c.color),
      code: String(c.code || ""),
      lecturesCount: Number(c.lecturesCount) || 0,
      tutorialsCount: Number(c.tutorialsCount) || 0,
      workshopsCount: Number(c.workshopsCount) || 0,
      active: c.active !== false,
      moedA: String(ex.moedA || ""),
      moedB: String(ex.moedB || ""),
      activeMoed: ex.activeMoed === "B" ? "B" : "A",
      room: String(ex.room || ""),
      notes: String(ex.notes || ""),
    };
  });
}

function openSemesterSettings(initialTab = "general") {
  if (!state.data) {
    showToast("יש להתחבר לשרת לפני עריכת הגדרות הסמסטר", "warning");
    return;
  }
  closeModal("settingsModal");
  state.semesterEditor.tab = initialTab;
  state.semesterEditor.busy = false;
  loadSemesterEditorFromState();
  renderSemesterModal();
  document.getElementById("semesterModal").classList.add("open");
}

function generateClientCourseId(usedSet, seedIdx) {
  const stamp = Date.now().toString(36);
  let n = (seedIdx || 0) + 1;
  let id = "c_" + stamp + "_" + n;
  while (usedSet.has(id)) {
    n += 1;
    id = "c_" + stamp + "_" + n;
  }
  usedSet.add(id);
  return id;
}

function addSemesterEditorCourse() {
  const ed = state.semesterEditor;
  const used = new Set(ed.courses.map(c => c.id));
  const newId = generateClientCourseId(used, ed.courses.length);
  const totalWeeks = Number(ed.settings?.totalWeeks) || 13;
  ed.courses.push({
    id: newId,
    name: "",
    shortName: "",
    color: COURSE_COLOR_PALETTE[ed.courses.length % COURSE_COLOR_PALETTE.length],
    code: "",
    lecturesCount: totalWeeks,
    tutorialsCount: totalWeeks,
    workshopsCount: 0,
    active: true,
    moedA: "",
    moedB: "",
    activeMoed: "A",
    room: "",
    notes: "",
  });
  renderSemesterModal();
}

function removeSemesterEditorCourse(idx) {
  if (idx < 0 || idx >= state.semesterEditor.courses.length) return;
  state.semesterEditor.courses.splice(idx, 1);
  renderSemesterModal();
}

function parseCheeseForkIcs(text) {
  const unfolded = String(text || "").replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);

  let semesterName = "";
  const events = [];
  let cur = null;

  const unescapeIcs = val => String(val || "")
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line === "BEGIN:VEVENT") {
      cur = {};
      continue;
    }
    if (line === "END:VEVENT") {
      if (cur) events.push(cur);
      cur = null;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const left = line.slice(0, colon);
    const val = line.slice(colon + 1);
    const key = left.split(";")[0].toUpperCase();
    const params = left.slice(key.length).toUpperCase();

    if (!cur) {
      if ((key === "NAME" || key === "X-WR-CALNAME") && !semesterName) {
        semesterName = unescapeIcs(val);
      }
      continue;
    }

    if (key === "SUMMARY") cur.summary = unescapeIcs(val);
    else if (key === "DTSTART") {
      cur.dtstart = val.trim();
      cur.isAllDay = params.includes("VALUE=DATE") || /^\d{8}$/.test(val.trim());
    } else if (key === "RRULE") {
      cur.rrule = val.trim();
    }
  }

  const parseIcsDate = raw => {
    const m = String(raw || "").match(/^(\d{4})(\d{2})(\d{2})/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
  };

  const subtractOneDayIso = iso => {
    const d = parseISO(iso);
    if (!d) return iso;
    d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  const existingCourses = state.data?.allCourses || state.data?.courses || [];
  const existingExams = state.data?.exams || [];
  const usedIds = new Set(existingCourses.map(c => c.id));
  const byNorm = {};
  const order = [];
  let colorIdx = 0;

  let minClassDate = "";
  let maxClassDate = "";
  let matchedClasses = 0;
  let matchedExams = 0;

  const ensureCourse = rawName => {
    const clean = String(rawName || "").trim();
    const norm = normalizeCourseNameClient(clean);
    if (!norm) return null;
    if (byNorm[norm]) return byNorm[norm];

    const prev = existingCourses.find(c => normalizeCourseNameClient(c.name) === norm);
    let id = prev ? prev.id : "";
    if (!id) {
      id = generateClientCourseId(usedIds, order.length);
    }
    const prevEx = prev ? existingExams.find(ex => ex.courseId === prev.id) : null;
    const entry = {
      id,
      name: clean,
      shortName: prev ? prev.shortName : suggestShortNameClient(clean),
      color: prev ? sanitizeColor(prev.color) : COURSE_COLOR_PALETTE[colorIdx++ % COURSE_COLOR_PALETTE.length],
      code: prev ? String(prev.code || "") : "",
      hasLecture: false,
      hasTutorial: false,
      hasWorkshop: false,
      active: true,
      moedA: "",
      moedB: "",
      activeMoed: prevEx && prevEx.activeMoed === "B" ? "B" : "A",
      room: prevEx ? String(prevEx.room || "") : "",
      notes: prevEx ? String(prevEx.notes || "") : "",
    };
    byNorm[norm] = entry;
    order.push(norm);
    return entry;
  };

  for (const ev of events) {
    const summary = ev.summary || "";
    const startIso = parseIcsDate(ev.dtstart);
    if (!summary || !startIso) continue;

    const mA = summary.match(/^(?:מועד\s*א['"״׳]?|moed\s*a)\s*[-–:]\s*(.+)$/i);
    const mB = summary.match(/^(?:מועד\s*ב['"״׳]?|moed\s*b)\s*[-–:]\s*(.+)$/i);
    if (mA || mB) {
      const entry = ensureCourse((mA || mB)[1]);
      if (!entry) continue;
      matchedExams += 1;
      if (mA && !entry.moedA) entry.moedA = startIso;
      if (mB && !entry.moedB) entry.moedB = startIso;
      continue;
    }

    if (ev.isAllDay) continue;
    const sepIdx = summary.indexOf(" - ");
    if (sepIdx === -1) continue;
    const typeLabel = summary.slice(0, sepIdx).trim();
    const courseName = summary.slice(sepIdx + 3).trim();
    const entry = ensureCourse(courseName);
    if (!entry) continue;

    matchedClasses += 1;
    if (!minClassDate || startIso < minClassDate) minClassDate = startIso;

    let endIso = startIso;
    if (ev.rrule) {
      const untilMatch = ev.rrule.match(/UNTIL=(\d{8}(?:T\d{6}Z?)?)/i);
      if (untilMatch) {
        const rawUntil = untilMatch[1];
        const parsedUntil = parseIcsDate(rawUntil);
        endIso = /T000000Z$/i.test(rawUntil) ? subtractOneDayIso(parsedUntil) : parsedUntil;
      }
    }
    if (!maxClassDate || endIso > maxClassDate) maxClassDate = endIso;

    if (/הרצאה|lecture/i.test(typeLabel)) entry.hasLecture = true;
    else if (/תרגול|תרגיל|tutorial/i.test(typeLabel)) entry.hasTutorial = true;
    else if (/סדנה|סדנא|מעבדה|workshop|lab/i.test(typeLabel)) entry.hasWorkshop = true;
  }

  const totalWeeks = (minClassDate && maxClassDate)
    ? Math.min(Math.max(Math.round(diffDays(minClassDate, maxClassDate) / 7), 1), 20)
    : (Number(state.semesterEditor.settings?.totalWeeks) || 13);

  const courses = order.map(norm => {
    const e = byNorm[norm];
    return {
      id: e.id,
      name: e.name,
      shortName: e.shortName,
      color: e.color,
      code: e.code,
      lecturesCount: e.hasLecture ? totalWeeks : 0,
      tutorialsCount: e.hasTutorial ? totalWeeks : 0,
      workshopsCount: e.hasWorkshop ? totalWeeks : 0,
      active: true,
      moedA: e.moedA,
      moedB: e.moedB,
      activeMoed: e.activeMoed,
      room: e.room,
      notes: e.notes,
    };
  });

  return {
    semesterName,
    semesterStart: minClassDate,
    semesterEnd: maxClassDate,
    totalWeeks,
    courses,
    matchedClasses,
    matchedExams,
  };
}

async function handleIcsFileSelected(e) {
  const file = e.target && e.target.files && e.target.files[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) {
    showToast("קובץ ה-ICS גדול מדי (מעל 2MB)", "error");
    return;
  }
  try {
    const text = await file.text();
    const parsed = parseCheeseForkIcs(text);
    if (!parsed.courses.length) {
      showToast("לא זוהו קורסים או מבחנים בקובץ ה-ICS שנבחר", "warning", 4000);
      return;
    }
    const ed = state.semesterEditor;
    if (parsed.semesterName) ed.settings.semesterName = parsed.semesterName;
    if (parsed.semesterStart) ed.settings.semesterStart = parsed.semesterStart;
    if (parsed.semesterEnd) ed.settings.semesterEnd = parsed.semesterEnd;
    if (parsed.totalWeeks) ed.settings.totalWeeks = parsed.totalWeeks;
    ed.courses = parsed.courses;
    ed.previewNotice = `תצוגה מקדימה מקובץ ICS: נמצאו ${parsed.courses.length} קורסים ו-${parsed.matchedExams} מועדי מבחנים (כולל תאריכי סמסטר). ניתן לערוך שמות, צבעים וקודים — דבר לא נשמר ולא נפתחו רשימות ב-Google Tasks עד ללחיצה על "שמירת הגדרות סמסטר".`;
    ed.tab = "courses";
    renderSemesterModal();
    showToast(`נטענו ${parsed.courses.length} קורסים לתצוגה מקדימה`);
  } catch (err) {
    console.error(err);
    showToast("שגיאה בקריאת קובץ ה-ICS", "error");
  }
}

async function handlePreviewFromCalendar() {
  const ed = state.semesterEditor;
  if (ed.busy || !ed.settings) return;
  const start = String(ed.settings.semesterStart || "").trim();
  const end = String(ed.settings.semesterEnd || "").trim();
  if (!start || !end) {
    showToast("יש להזין תאריך התחלה ותאריך סיום לסמסטר לפני משיכה מהיומן (כדי לסנן סמסטרים קודמים)", "warning", 4500);
    return;
  }

  ed.busy = true;
  renderSemesterModal();
  try {
    const res = await callApi({
      action: "previewSemesterFromCalendar",
      scheduleCalendarName: ed.settings.scheduleCalendarName,
      semesterStart: start,
      semesterEnd: end,
      totalWeeks: Number(ed.settings.totalWeeks) || 13,
    });
    const prev = res.preview || { courses: [], matchedClasses: 0, matchedExams: 0 };
    if (!prev.courses.length) {
      showToast("לא נמצאו קורסים או מבחנים ביומן בטווח התאריכים שנבחר", "warning", 4500);
      return;
    }
    ed.courses = prev.courses.map(c => ({
      ...c,
      color: sanitizeColor(c.color),
      activeMoed: c.activeMoed === "B" ? "B" : "A",
    }));
    ed.previewNotice = `תצוגה מקדימה מיומן "${prev.calendarName}": נמצאו ${prev.courses.length} קורסים ו-${prev.matchedExams} מועדי מבחנים בטווח ${formatHebDate(start)}–${formatHebDate(end)}. ניתן לבדוק ולתקן כל פרט — דבר לא נשמר ולא נפתחו רשימות ב-Google Tasks עד לשמירה.`;
    ed.tab = "courses";
    showToast(`נטענו ${prev.courses.length} קורסים מהיומן לתצוגה מקדימה`);
  } catch (err) {
    console.error(err);
    if (err.serverError === "Calendar not found") {
      showToast("היומן לא נמצא ב-Google Calendar — בדקו את שם היומן", "error", 4500);
    } else if (err.serverError === "Invalid semester range") {
      showToast("טווח תאריכי הסמסטר אינו תקין (ודאו שתאריך הסיום אחרי ההתחלה)", "error", 4000);
    } else {
      showToast("שגיאה במשיכת הנתונים מהיומן: " + (err.message || "נסו שוב"), "error", 4000);
    }
  } finally {
    ed.busy = false;
    renderSemesterModal();
  }
}

async function handleSaveSemesterConfig() {
  const ed = state.semesterEditor;
  if (ed.busy || state.disconnectPending || !ed.settings) return;

  const s = ed.settings;
  const totalWeeks = Number(s.totalWeeks);
  if (!Number.isInteger(totalWeeks) || totalWeeks < 1 || totalWeeks > 30) {
    showToast("מספר השבועות חייב להיות מספר שלם בין 1 ל-30", "error");
    return;
  }
  if (s.semesterStart && s.semesterEnd && s.semesterStart > s.semesterEnd) {
    showToast("תאריך סיום הסמסטר חייב להיות אחרי תאריך ההתחלה", "error");
    return;
  }

  for (let i = 0; i < ed.courses.length; i++) {
    if (!String(ed.courses[i].name || "").trim()) {
      ed.tab = "courses";
      renderSemesterModal();
      showToast(`יש להזין שם מלא לקורס מספר ${i + 1} (או להסיר אותו)`, "error", 3500);
      return;
    }
  }

  if (hasPendingSaves()) {
    showToast("ממתין לסיום שמירות פעילות ברקע...", "info");
    const ok = await waitForQueueIdle(15000);
    if (!ok) {
      showToast("פעולת שמירה קודמת טרם הסתיימה — נסו שוב בעוד רגע", "warning", 4000);
      return;
    }
  }

  ed.busy = true;
  renderSemesterModal();
  try {
    const coursesPayload = ed.courses.map(c => ({
      id: c.id,
      name: String(c.name || "").trim(),
      shortName: String(c.shortName || "").trim() || suggestShortNameClient(c.name),
      color: sanitizeColor(c.color),
      code: String(c.code || "").trim(),
      lecturesCount: Number(c.lecturesCount) || 0,
      tutorialsCount: Number(c.tutorialsCount) || 0,
      workshopsCount: Number(c.workshopsCount) || 0,
      active: c.active !== false,
    }));

    const examsPayload = ed.courses
      .filter(c => c.moedA || c.moedB)
      .map(c => ({
        courseId: c.id,
        moedA: String(c.moedA || "").trim(),
        moedB: String(c.moedB || "").trim(),
        activeMoed: c.activeMoed === "B" ? "B" : "A",
        room: String(c.room || "").trim(),
        notes: String(c.notes || "").trim(),
      }));

    await callApi({
      action: "saveSemesterConfig",
      settings: {
        semesterName: String(s.semesterName || "").trim() || "סמסטר",
        semesterStart: String(s.semesterStart || "").trim(),
        semesterEnd: String(s.semesterEnd || "").trim(),
        totalWeeks: totalWeeks,
        moodleCalendarName: String(s.moodleCalendarName || "").trim() || "Moodle Assignments",
        scheduleCalendarName: String(s.scheduleCalendarName || "").trim() || "מערכת שעות",
      },
      courses: coursesPayload,
      exams: examsPayload,
    });

    ed.previewNotice = "";
    closeModal("semesterModal", true);
    showToast("הגדרות הסמסטר נשמרו בהצלחה — מעדכן נתונים...");
    await fetchData(false);
  } catch (err) {
    console.error(err);
    showToast("שגיאה בשמירת הגדרות הסמסטר: " + (err.message || "נסו שוב"), "error", 4500);
  } finally {
    ed.busy = false;
    if (document.getElementById("semesterModal").classList.contains("open")) {
      renderSemesterModal();
    }
  }
}

async function handleArchiveAndStartNew() {
  const ed = state.semesterEditor;
  if (ed.busy || state.disconnectPending) return;

  const nStart = String(ed.newSemStart || "").trim();
  const nEnd = String(ed.newSemEnd || "").trim();
  if (nStart && nEnd && nStart > nEnd) {
    showToast("תאריך סיום הסמסטר החדש חייב להיות אחרי תאריך ההתחלה", "error", 3500);
    return;
  }

  const confirmMsg =
    "לארכב את הסמסטר הנוכחי ולהתחיל סמסטר חדש?\n\n" +
    "כל הקורסים, המבחנים, מעקב השיעורים והמטלות של הסמסטר הנוכחי יישמרו קודם אוטומטית בארכיון, וניתן יהיה לשחזר אותם בכל עת.\n" +
    "רשימות ומשימות ב-Google Tasks לא יימחקו.";
  if (!window.confirm(confirmMsg)) return;

  if (hasPendingSaves()) {
    const ok = await waitForQueueIdle(15000);
    if (!ok) {
      showToast("פעולת שמירה קודמת טרם הסתיימה — נסו שוב בעוד רגע", "warning", 4000);
      return;
    }
  }

  ed.busy = true;
  renderSemesterModal();
  try {
    await callApi({
      action: "archiveAndStartNewSemester",
      clearManualTasks: ed.clearManualOnNew !== false,
      newSemesterName: String(ed.newSemName || "").trim() || "סמסטר חדש",
      newSemesterStart: String(ed.newSemStart || "").trim(),
      newSemesterEnd: String(ed.newSemEnd || "").trim(),
      newTotalWeeks: Number(ed.newSemWeeks) || 13,
    });
    showToast("הסמסטר הקודם נשמר בארכיון! כעת אפשר לייבא את הסמסטר החדש", "info", 4500);
    await fetchData(false);
    ed.newSemName = "";
    ed.newSemStart = "";
    ed.newSemEnd = "";
    ed.newSemWeeks = 13;
    ed.tab = "general";
    loadSemesterEditorFromState();
  } catch (err) {
    console.error(err);
    showToast("שגיאה במעבר לסמסטר חדש: " + (err.message || "נסו שוב"), "error", 4500);
  } finally {
    ed.busy = false;
    renderSemesterModal();
  }
}

async function handleRestoreArchive(archiveId, archiveName) {
  const ed = state.semesterEditor;
  if (ed.busy || state.disconnectPending || !archiveId) return;

  const confirmMsg =
    `לשחזר את "${archiveName}"?\n\n` +
    "הסמסטר הנוכחי יישמר קודם אוטומטית בארכיון כדי ששום מידע לא ילך לאיבוד.";
  if (!window.confirm(confirmMsg)) return;

  if (hasPendingSaves()) {
    const ok = await waitForQueueIdle(15000);
    if (!ok) {
      showToast("פעולת שמירה קודמת טרם הסתיימה — נסו שוב בעוד רגע", "warning", 4000);
      return;
    }
  }

  ed.busy = true;
  renderSemesterModal();
  try {
    await callApi({ action: "restoreSemesterArchive", archiveId });
    closeModal("semesterModal", true);
    showToast(`הסמסטר "${archiveName}" שוחזר בהצלחה`);
    await fetchData(false);
  } catch (err) {
    console.error(err);
    showToast("שגיאה בשחזור הארכיון: " + (err.message || "נסו שוב"), "error", 4500);
  } finally {
    ed.busy = false;
    if (document.getElementById("semesterModal").classList.contains("open")) {
      renderSemesterModal();
    }
  }
}

function renderSemesterModal() {
  const container = document.getElementById("semesterModalBody");
  if (!container) return;
  const ed = state.semesterEditor;
  const s = ed.settings || {};
  const disabledAttr = ed.busy ? "disabled" : "";
  const calOptions = (state.data?.calendarNames || [])
    .map(name => `<option value="${escapeHtml(name)}"></option>`)
    .join("");

  const tabsHtml = `
    <div class="modal-tabs">
      <div class="segmented">
        <button type="button" class="${ed.tab === "general" ? "active" : ""}" data-action="set-sem-tab" data-semtab="general" ${disabledAttr}>📅 כללי וייבוא</button>
        <button type="button" class="${ed.tab === "courses" ? "active" : ""}" data-action="set-sem-tab" data-semtab="courses" ${disabledAttr}>📚 קורסים ומבחנים (${ed.courses.length})</button>
        <button type="button" class="${ed.tab === "archive" ? "active" : ""}" data-action="set-sem-tab" data-semtab="archive" ${disabledAttr}>🗂️ סמסטר חדש וארכיון</button>
      </div>
    </div>
  `;

  let bodyHtml = "";

  if (ed.tab === "general") {
    bodyHtml = `
      <datalist id="calendarNamesList">${calOptions}</datalist>
      <div class="field-row">
        <div class="field">
          <label for="semNameInput">שם הסמסטר</label>
          <input type="text" id="semNameInput" maxlength="80" data-sem-field="semesterName" value="${escapeHtml(s.semesterName)}" placeholder="למשל: אביב 2027" ${disabledAttr} />
        </div>
        <div class="field">
          <label for="semWeeksInput">מספר שבועות</label>
          <input type="number" id="semWeeksInput" min="1" max="30" data-sem-field="totalWeeks" value="${escapeHtml(s.totalWeeks)}" ${disabledAttr} />
        </div>
      </div>
      <div class="field-row">
        <div class="field">
          <label for="semStartInput">תאריך התחלה</label>
          <input type="date" id="semStartInput" data-sem-field="semesterStart" value="${escapeHtml(s.semesterStart)}" ${disabledAttr} />
        </div>
        <div class="field">
          <label for="semEndInput">תאריך סיום</label>
          <input type="date" id="semEndInput" data-sem-field="semesterEnd" value="${escapeHtml(s.semesterEnd)}" ${disabledAttr} />
        </div>
      </div>
      <div class="field-row">
        <div class="field">
          <label for="semScheduleCalInput">יומן מערכת שעות</label>
          <input type="text" id="semScheduleCalInput" list="calendarNamesList" maxlength="120" data-sem-field="scheduleCalendarName" value="${escapeHtml(s.scheduleCalendarName)}" placeholder="מערכת שעות" ${disabledAttr} />
        </div>
        <div class="field">
          <label for="semMoodleCalInput">יומן מטלות Moodle</label>
          <input type="text" id="semMoodleCalInput" list="calendarNamesList" maxlength="120" data-sem-field="moodleCalendarName" value="${escapeHtml(s.moodleCalendarName)}" placeholder="Moodle Assignments" ${disabledAttr} />
        </div>
      </div>

      <div class="import-box">
        <strong style="font-size:14px; color:var(--primary);">✨ משיכה אוטומטית מצ'יזפורק (תצוגה מקדימה לפני שמירה)</strong>
        <div class="helper-text" style="margin-top:4px; color:#334155;">
          אפשר למשוך את הקורסים ומועדי המבחנים ישירות מיומן מערכת השעות (לפי תאריכי הסמסטר שלמעלה) או מקובץ ה-<code>.ics</code> שהורדתם מצ'יזפורק (ממלא גם את תאריכי הסמסטר אוטומטית). דבר לא יישמר ולא ייפתחו רשימות ב-Google Tasks לפני אישור.
        </div>
        <div class="import-actions">
          <button type="button" class="btn btn-primary btn-sm" data-action="preview-cal-import" ${disabledAttr}>${ed.busy ? "סורק יומן..." : "📅 משיכה מיומן מערכת השעות"}</button>
          <button type="button" class="btn btn-soft btn-sm" data-action="trigger-ics-upload" ${disabledAttr}>📄 טעינת קובץ .ics מצ'יזפורק</button>
        </div>
      </div>
    `;
  } else if (ed.tab === "courses") {
    const previewHtml = ed.previewNotice ? `
      <div class="preview-banner">
        <div><strong>⚠️ ${escapeHtml(ed.previewNotice)}</strong></div>
        <div style="margin-top:8px;">
          <button type="button" class="btn btn-soft btn-sm" data-action="discard-sem-preview" ${disabledAttr}>ביטול תצוגה מקדימה וחזרה לקיים</button>
        </div>
      </div>
    ` : "";

    const coursesCards = ed.courses.length ? ed.courses.map((c, idx) => `
      <div class="course-edit-card ${c.active === false ? "inactive" : ""}">
        <div class="course-edit-grid">
          <div class="course-edit-top">
            <input type="color" class="color-input" title="צבע הקורס" data-course-idx="${idx}" data-course-field="color" value="${sanitizeColor(c.color)}" ${disabledAttr} />
            <div class="field field-compact" style="flex:2; min-width:150px;">
              <label>שם מלא (כמו ביומן/מודל)</label>
              <input type="text" maxlength="120" data-course-idx="${idx}" data-course-field="name" value="${escapeHtml(c.name)}" placeholder="למשל: תורת המעגלים החשמליים" ${disabledAttr} />
            </div>
            <div class="field field-compact" style="flex:1; min-width:105px;">
              <label>שם קצר</label>
              <input type="text" maxlength="40" data-course-idx="${idx}" data-course-field="shortName" value="${escapeHtml(c.shortName)}" placeholder="מעגלים" ${disabledAttr} />
            </div>
            <label class="toggle-inline" title="קורס פעיל">
              <input type="checkbox" data-course-idx="${idx}" data-course-field="active" ${c.active !== false ? "checked" : ""} ${disabledAttr} />
              פעיל
            </label>
            <button type="button" class="task-action-btn" title="הסרת קורס מהרשימה" data-action="remove-sem-course" data-idx="${idx}" ${disabledAttr}>🗑️</button>
          </div>

          <div class="mini-fields-4">
            <div class="field field-compact">
              <label>קוד קורס (למודל)</label>
              <input type="text" dir="ltr" maxlength="20" data-course-idx="${idx}" data-course-field="code" value="${escapeHtml(c.code)}" placeholder="אופציונלי" ${disabledAttr} />
            </div>
            <div class="field field-compact">
              <label>הרצאות</label>
              <input type="number" min="0" max="50" data-course-idx="${idx}" data-course-field="lecturesCount" value="${Number(c.lecturesCount) || 0}" ${disabledAttr} />
            </div>
            <div class="field field-compact">
              <label>תרגולים</label>
              <input type="number" min="0" max="50" data-course-idx="${idx}" data-course-field="tutorialsCount" value="${Number(c.tutorialsCount) || 0}" ${disabledAttr} />
            </div>
            <div class="field field-compact">
              <label>סדנאות</label>
              <input type="number" min="0" max="50" data-course-idx="${idx}" data-course-field="workshopsCount" value="${Number(c.workshopsCount) || 0}" ${disabledAttr} />
            </div>
          </div>

          <div class="mini-fields-3">
            <div class="field field-compact">
              <label>מועד א'</label>
              <input type="date" data-course-idx="${idx}" data-course-field="moedA" value="${escapeHtml(c.moedA)}" ${disabledAttr} />
            </div>
            <div class="field field-compact">
              <label>מועד ב'</label>
              <input type="date" data-course-idx="${idx}" data-course-field="moedB" value="${escapeHtml(c.moedB)}" ${disabledAttr} />
            </div>
            <div class="field field-compact">
              <label>חדר / הערה</label>
              <input type="text" maxlength="80" data-course-idx="${idx}" data-course-field="room" value="${escapeHtml(c.room)}" placeholder="אופציונלי" ${disabledAttr} />
            </div>
          </div>
        </div>
      </div>
    `).join("") : `<div class="empty-state" style="padding:18px;">אין קורסים ברשימה. אפשר להוסיף ידנית או למשוך מצ'יזפורק בלשונית "כללי וייבוא".</div>`;

    bodyHtml = `
      ${previewHtml}
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:10px; flex-wrap:wrap;">
        <span class="helper-text" style="margin:0;">ניתן לכבות קורס (הסרת V מ"פעיל") או להסיר אותו, ולעדכן צבעים ומועדי מבחנים.</span>
        <button type="button" class="btn btn-soft btn-sm" data-action="add-sem-course" ${disabledAttr}>+ הוספת קורס</button>
      </div>
      ${coursesCards}
    `;
  } else {
    const archives = state.data?.archives || [];
    const archivesHtml = archives.length ? archives.map(a => `
      <div class="archive-item">
        <div>
          <div style="font-weight:800; font-size:14px;">${escapeHtml(a.semesterName)}</div>
          <div class="helper-text" style="margin-top:2px;">
            ${a.archivedAt ? escapeHtml(new Date(a.archivedAt).toLocaleDateString("he-IL")) : ""}
            ${a.summary ? ` • ${escapeHtml(a.summary)}` : ""}
          </div>
        </div>
        <button type="button" class="btn btn-soft btn-sm" data-action="restore-archive" data-archive-id="${escapeHtml(a.archiveId)}" data-archive-name="${escapeHtml(a.semesterName)}" ${disabledAttr}>↩️ שחזור</button>
      </div>
    `).join("") : `<div class="helper-text">אין עדיין סמסטרים שמורים בארכיון.</div>`;

    bodyHtml = `
      <div class="course-edit-card" style="background:var(--surface);">
        <strong style="font-size:15px;">🔄 התחלת סמסטר חדש (בטוחה)</strong>
        <p class="helper-text" style="margin:6px 0 12px;">
          שומר אוטומטית עותק מלא של הסמסטר הנוכחי בארכיון (קורסים, מבחנים, שיעורים ומטלות) ופותח סמסטר חדש ונקי. רשימות ומשימות ב-Google Tasks נשמרות ללא מחיקה.
        </p>
        <div class="field-row">
          <div class="field field-compact">
            <label>שם הסמסטר החדש</label>
            <input type="text" maxlength="80" data-newsem-field="newSemName" value="${escapeHtml(ed.newSemName)}" placeholder="למשל: אביב 2027" ${disabledAttr} />
          </div>
          <div class="field field-compact">
            <label>מספר שבועות</label>
            <input type="number" min="1" max="30" data-newsem-field="newSemWeeks" value="${escapeHtml(ed.newSemWeeks)}" ${disabledAttr} />
          </div>
        </div>
        <div class="field-row" style="margin-top:8px;">
          <div class="field field-compact">
            <label>תאריך התחלה (אופציונלי)</label>
            <input type="date" data-newsem-field="newSemStart" value="${escapeHtml(ed.newSemStart)}" ${disabledAttr} />
          </div>
          <div class="field field-compact">
            <label>תאריך סיום (אופציונלי)</label>
            <input type="date" data-newsem-field="newSemEnd" value="${escapeHtml(ed.newSemEnd)}" ${disabledAttr} />
          </div>
        </div>
        <label class="toggle-inline" style="margin-top:10px; color:var(--text);">
          <input type="checkbox" data-newsem-field="clearManualOnNew" ${ed.clearManualOnNew !== false ? "checked" : ""} ${disabledAttr} />
          ניקוי מטלות ידניות מהסמסטר הקודם (יישמרו בארכיון; סימוני Moodle אחרונים נשמרים למניעת כפילויות)
        </label>
        <div style="margin-top:12px;">
          <button type="button" class="btn btn-primary btn-sm" data-action="start-new-semester" ${disabledAttr}>${ed.busy ? "מארכב ומאפס..." : "🗂️ ארכוב הנוכחי והתחלת סמסטר חדש"}</button>
        </div>
      </div>

      <div class="course-edit-card" style="background:var(--surface); margin-top:12px;">
        <strong style="font-size:15px;">📦 ארכיון סמסטרים קודמים (${archives.length})</strong>
        <p class="helper-text" style="margin:4px 0 10px;">
          לפני כל שחזור, המצב הנוכחי נשמר אוטומטית בארכיון כדי למנוע אובדן נתונים.
        </p>
        ${archivesHtml}
      </div>
    `;
  }

  const footerHtml = ed.tab !== "archive" ? `
    <div class="modal-footer">
      <span class="helper-text" style="margin:0;">${ed.previewNotice ? "יש תצוגה מקדימה שטרם נשמרה" : "שינויים יישמרו ב-Google Sheets בלחיצה על שמירה"}</span>
      <div style="display:flex; gap:8px;">
        <button type="button" class="btn btn-soft btn-sm" data-action="close-modal" data-modal="semesterModal" ${disabledAttr}>סגירה</button>
        <button type="button" class="btn btn-primary btn-sm" data-action="save-semester-config" ${disabledAttr}>${ed.busy ? "שומר..." : "💾 שמירת הגדרות סמסטר"}</button>
      </div>
    </div>
  ` : `
    <div class="modal-footer">
      <span class="helper-text" style="margin:0;">כל מעבר ושחזור נשמרים בארכיון הגיליון</span>
      <button type="button" class="btn btn-soft btn-sm" data-action="close-modal" data-modal="semesterModal" ${disabledAttr}>סגירה</button>
    </div>
  `;

  container.innerHTML = tabsHtml + bodyHtml + footerHtml;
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
