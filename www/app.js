/**
 * LedgerFlow — Premium Columnar Spreadsheet Workspace Orchestration Engine
 * Implements state management, dynamic vertical columns (Group by Borrower),
 * double-decker inline cell editors, canvas confetti, and CSV backup.
 */

// ==========================================================================
// 1. Core State & Storage Management
// ==========================================================================
class LedgerState {
  constructor() {
    this.entries = [];      // v2 ledger entries (see js/ledger.js): the source of truth
    this.settings = { settingsVersion: 3, budget: Ledger.emptyBudget() };
    this.splits = [];       // split records (Ledger.splitBill); entries link to them by splitId
    this.activities = [];
    this.customReminders = [];
    this.activeTab = "dashboard";
    this.filters = {
      type: "all",
      search: "",
      sort: "date-desc"
    };
    this.selectedTransactionId = null; // id of the entry open in the drawer
    this.personSheetKey = null;        // person key open in the person sheet
    this.theme = "dark";
  }

  load() {
    // Load Theme
    const storedTheme = localStorage.getItem("lf_theme");
    if (storedTheme) {
      this.theme = storedTheme;
    } else {
      const prefersLight = window.matchMedia("(prefers-color-scheme: light)").matches;
      this.theme = prefersLight ? "light" : "dark";
    }
    document.documentElement.setAttribute("data-theme", this.theme);

    // Clean slate one-time reset check to wipe existing local storage dummy data
    const wasReset = localStorage.getItem("lf_clean_slate_reset_v1");
    // Never wipe once data has been migrated to v2: a lost flag (e.g. restored storage) must not cost real data.
    if (!wasReset) {
      if (localStorage.getItem("lf_schema_version") !== "2") {
        localStorage.removeItem("lf_transactions");
        localStorage.removeItem("lf_people");
        localStorage.removeItem("lf_activities");
        localStorage.removeItem("lf_custom_reminders");
      }
      localStorage.setItem("lf_clean_slate_reset_v1", "true");
    }

    // Legacy key from an older build; no longer used
    localStorage.removeItem("lf_people");

    // Load Activities
    const storedActivities = localStorage.getItem("lf_activities");
    if (storedActivities) {
      try {
        this.activities = JSON.parse(storedActivities);
      } catch (e) {
        this.activities = [
          { id: "act-init", text: "Ledger initialized with starter workspace.", time: new Date().toISOString(), icon: "🚀" }
        ];
      }
    } else {
      this.activities = [
        { id: "act-init", text: "Ledger initialized with starter workspace.", time: new Date().toISOString(), icon: "🚀" }
      ];
      localStorage.setItem("lf_activities", JSON.stringify(this.activities));
    }

    // Load Custom Reminders
    const storedReminders = localStorage.getItem("lf_custom_reminders");
    if (storedReminders) {
      try {
        this.customReminders = JSON.parse(storedReminders);
      } catch (e) {
        this.customReminders = [];
      }
    } else {
      this.customReminders = [];
    }

    // v2 entries are the source of truth. The first v2 run migrates the old v1 records once;
    // lf_transactions is then left untouched in storage as a frozen backup.
    let loadedEntries = null;
    if (localStorage.getItem("lf_schema_version") === "2") {
      try { loadedEntries = JSON.parse(localStorage.getItem("lf_entries")); } catch (e) { loadedEntries = null; }
    }
    if (Array.isArray(loadedEntries)) {
      this.entries = loadedEntries;
    } else {
      let v1 = [];
      try { v1 = JSON.parse(localStorage.getItem("lf_transactions")) || []; } catch (e) { v1 = []; }
      this.entries = Ledger.migrateV1(v1);
      this.save(true);
    }
    let rawSettings = null;
    try { rawSettings = JSON.parse(localStorage.getItem("lf_settings")); } catch (e) { rawSettings = null; }
    this.settings = Ledger.migrateSettings(rawSettings, todayLocalISO());
    try {
      const sp = JSON.parse(localStorage.getItem("lf_splits"));
      this.splits = Array.isArray(sp) ? sp.filter(x => x && x.id) : [];
    } catch (e) { this.splits = []; }
    // v2 → v3 settings: write the converted budget once (the v2 values stay inside legacyMonthly)
    if (!rawSettings || rawSettings.settingsVersion !== 3) this.save(true);
  }

  save(silent = false) {
    if (!silent) {
      window.dispatchEvent(new CustomEvent("lf_autosave_start"));
    }
    try {
      localStorage.setItem("lf_entries", JSON.stringify(this.entries));
      localStorage.setItem("lf_settings", JSON.stringify(this.settings));
      localStorage.setItem("lf_splits", JSON.stringify(this.splits));
      localStorage.setItem("lf_schema_version", "2");
      localStorage.setItem("lf_activities", JSON.stringify(this.activities));
      localStorage.setItem("lf_custom_reminders", JSON.stringify(this.customReminders));
      localStorage.setItem(LFStorage.STAMP_KEY, String(Date.now())); // lets the native mirror tell which copy is newer
    } catch (e) {
      console.error("Failed to save ledger", e);
      window.dispatchEvent(new CustomEvent("lf_autosave_error"));
      return;
    }

    LFStorage.scheduleMirror();

    if (!silent) {
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent("lf_autosave_end"));
      }, 400);
    }
  }

  logActivity(text, icon = "📝") {
    const newActivity = {
      id: Ledger.newId("act"),
      text,
      time: new Date().toISOString(),
      icon
    };
    this.activities.unshift(newActivity);
    if (this.activities.length > 25) {
      this.activities.pop();
    }
    this.save(true);
    window.dispatchEvent(new CustomEvent("lf_activity_logged"));
  }
}

// ==========================================================================
// 12. Onboarding Walkthrough Manager
// ==========================================================================
class WalkthroughManager {
  constructor() {
    this.overlay = document.getElementById("walkthrough-overlay");
    this.steps = document.querySelectorAll(".walkthrough-step");
    this.dots = document.querySelectorAll(".step-dot");
    this.btnNext = document.getElementById("btn-walkthrough-next");
    this.btnSkip = document.getElementById("btn-walkthrough-skip");
    this.currentStep = 1;
    this.totalSteps = this.steps.length;

    if (this.btnNext) {
      this.btnNext.addEventListener("click", () => this.nextStep());
    }
    if (this.btnSkip) {
      this.btnSkip.addEventListener("click", () => this.complete());
    }
  }

  init() {
    const isFirstTime = !localStorage.getItem("lf_walkthrough_completed");
    if (isFirstTime) {
      setTimeout(() => this.show(), 1000);
    }
  }

  show() {
    this.overlay.classList.add("active");
    this.overlay.setAttribute("aria-hidden", "false");
  }

  nextStep() {
    if (this.currentStep < this.totalSteps) {
      this.currentStep++;
      this.updateUI();
      if (this.currentStep === this.totalSteps) {
        this.btnNext.textContent = "Get Started";
      }
    } else {
      this.complete();
    }
  }

  updateUI() {
    this.steps.forEach(s => s.classList.remove("active"));
    this.dots.forEach(d => d.classList.remove("active"));

    const activeStep = document.querySelector(`.walkthrough-step[data-step="${this.currentStep}"]`);
    if (activeStep) activeStep.classList.add("active");

    if (this.dots[this.currentStep - 1]) {
      this.dots[this.currentStep - 1].classList.add("active");
    }
  }

  complete() {
    this.overlay.classList.remove("active");
    this.overlay.setAttribute("aria-hidden", "true");
    localStorage.setItem("lf_walkthrough_completed", "true");
    LFStorage.scheduleMirror();
  }
}

const walkthrough = new WalkthroughManager();

// Instantiate global state
const state = new LedgerState();

// ---- Shared helpers ----
function escapeHTML(val) {
  return String(val === undefined || val === null ? "" : val)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Local-calendar YYYY-MM-DD (toISOString would give the UTC date, off by a day in IST mornings)
function todayLocalISO() {
  return Ledger.localISO(new Date());
}

// ---- Day rollover: the daily budget is keyed by the local date, so it "resets" by re-rendering
// when the date changes — at midnight while the app is open, or on return from the background.
let renderedDay = null;
let midnightTimer = null;

function refreshIfNewDay() {
  const today = todayLocalISO();
  if (renderedDay !== null && today !== renderedDay) {
    renderedDay = today;
    renderApp();
    scheduleNotificationSync();
  }
  renderedDay = today;
}

function scheduleMidnightRefresh() {
  clearTimeout(midnightTimer);
  // +1s so the timer lands safely after 00:00 even if it fires a hair early
  midnightTimer = setTimeout(() => {
    refreshIfNewDay();
    scheduleMidnightRefresh();
  }, Ledger.msUntilNextLocalMidnight(new Date()) + 1000);
  if (midnightTimer && typeof midnightTimer.unref === "function") midnightTimer.unref();
}

function bindDayRollover() {
  renderedDay = todayLocalISO();
  scheduleMidnightRefresh();
  // WebView timers pause in the background: re-check whenever the app becomes visible again
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") { refreshIfNewDay(); scheduleMidnightRefresh(); }
    else LFStorage.flush(); // going to the background: don't leave a debounced mirror write pending
  });
  const App = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (isNativeApp() && App && typeof App.addListener === "function") {
    App.addListener("resume", () => { refreshIfNewDay(); scheduleMidnightRefresh(); });
    App.addListener("pause", () => { LFStorage.flush(); });
  }
}





// ==========================================================================
// 2. DOM Elements & Initialization Setup
// ==========================================================================
document.addEventListener("DOMContentLoaded", () => {
  // Native app: reconcile localStorage with the durable native mirror first (js/storage.js), then boot.
  // Elsewhere (browser, tests) boot immediately and synchronously.
  if (LFStorage.isNative()) LFStorage.hydrate().then(boot, boot);
  else boot();
});

function boot() {
  state.load();
  initDOMElements();
  bindEventHandlers();
  initThemeToggle();
  
  // Initial renders
  renderApp();
  applyNativeChrome();
  hideSplash();
  bindDayRollover();
  scheduleNotificationSync();

  // Initialize walkthrough
  walkthrough.init();

  // Custom Events
  window.addEventListener("lf_autosave_start", () => setSaveStatus("saving"));
  window.addEventListener("lf_autosave_end", () => {
    scheduleNotificationSync();
    setSaveStatus("saved");
  });
  window.addEventListener("lf_autosave_error", () => setSaveStatus("error"));

  window.addEventListener("lf_activity_logged", () => {
    });
}

let el = {};

function initDOMElements() {
  el = {
    navDashboard: document.getElementById("nav-dashboard"),
    navPeople: document.getElementById("nav-people"),
    navSpends: document.getElementById("nav-spends"),
    navLedger: document.getElementById("nav-ledger"),
    navReminders: document.getElementById("nav-reminders"),
    remindersCount: document.getElementById("reminders-count"),
    
    pageTitle: document.getElementById("page-title"),
    pageSubtitle: document.getElementById("page-subtitle"),
    themeToggle: document.getElementById("theme-toggle"),
    
    btnExportCsv: document.getElementById("btn-export-csv"),
    btnImportCsv: document.getElementById("btn-import-csv"),
    btnQuickAdd: document.getElementById("btn-quick-add"),
    csvFileInput: document.getElementById("csv-file-input"),
    
    secDashboard: document.getElementById("section-dashboard"),
    secPeople: document.getElementById("section-people"),
    secSpends: document.getElementById("section-spends"),
    secLedger: document.getElementById("section-ledger"),
    peopleList: document.getElementById("people-list"),
    secReminders: document.getElementById("section-reminders"),
    
    
    customReminderForm: document.getElementById("custom-reminder-form"),
    reminderInputText: document.getElementById("reminder-input-text"),
    reminderInputDate: document.getElementById("reminder-input-date"),
    reminderSelectPriority: document.getElementById("reminder-select-priority"),
    
    searchInput: document.getElementById("search-input"),
    btnClearSearch: document.getElementById("btn-clear-search"),
    filterPills: document.querySelectorAll(".filter-pill"),
    sortSelect: document.getElementById("sort-select"),
    
    ledgerTable: document.getElementById("ledger-table"),
    ledgerTableHead: document.getElementById("ledger-table-head"),
    ledgerTableBody: document.getElementById("ledger-table-body"),
    btnAddTableRow: document.getElementById("btn-add-table-row"),
    visibleRowsCount: document.getElementById("visible-rows-count"),
    totalRowsCount: document.getElementById("total-rows-count"),
    
    remindersListContainer: document.getElementById("reminders-list-container"),
    
    quickAddModal: document.getElementById("quick-add-modal"),
    quickAddForm: document.getElementById("quick-add-form"),
    btnCloseModal: document.getElementById("btn-close-modal"),
    btnCancelModal: document.getElementById("btn-cancel-modal"),
    
    drawerOverlay: document.getElementById("detail-drawer-overlay"),
    btnCloseDrawer: document.getElementById("btn-close-drawer"),
    btnDrawerSaveClose: document.getElementById("btn-drawer-save-close"),
    btnDrawerDeleteRow: document.getElementById("btn-drawer-delete-row"),
    drawerNameTitle: document.getElementById("drawer-name-title"),
    drawerTypeSubtitle: document.getElementById("drawer-type-subtitle"),
    
    drName: document.getElementById("drawer-input-name"),
    drType: document.getElementById("drawer-select-type"),
    drAmount: document.getElementById("drawer-input-amount"),
    drDate: document.getElementById("drawer-input-date"),
    drDue: document.getElementById("drawer-input-due"),
    drTagsList: document.getElementById("drawer-tags-list"),
    drTagNewInput: document.getElementById("drawer-tag-new-input"),
    btnDrAddTag: document.getElementById("btn-drawer-add-tag"),
    drDescription: document.getElementById("drawer-input-description"),
    drAuditLog: document.getElementById("drawer-audit-log"),

    confettiCanvas: document.getElementById("confetti-canvas"),

    spPrev: document.getElementById("sp-prev"),
    spNext: document.getElementById("sp-next"),
    spPeriod: document.getElementById("sp-period"),
    spModeMonth: document.getElementById("sp-mode-month"),
    spModeYear: document.getElementById("sp-mode-year"),
    spTotal: document.getElementById("sp-total"),
    spCompare: document.getElementById("sp-compare"),
    spBarsTitle: document.getElementById("sp-bars-title"),
    spReadout: document.getElementById("sp-readout"),
    spBars: document.getElementById("sp-bars"),
    spDonut: document.getElementById("sp-donut"),
    spViewOverview: document.getElementById("sp-view-overview"),
    spViewCategories: document.getElementById("sp-view-categories"),
    spBarsPanel: document.getElementById("sp-bars-panel"),
    spCatPanel: document.getElementById("sp-cat-panel"),
    spCatRows: document.getElementById("sp-cat-rows"),
    spCatHint: document.getElementById("sp-cat-hint"),
    spFilterChip: document.getElementById("sp-filter-chip"),
    spListTitle: document.getElementById("sp-list-title"),
    spListPanel: document.getElementById("sp-list-panel"),
    spList: document.getElementById("sp-list"),
    spBudgetPanel: document.getElementById("sp-budget-panel"),
    spBudget: document.getElementById("sp-budget"),
    btnBudgetEdit: document.getElementById("btn-budget-edit"),
    bdOverlay: document.getElementById("budget-sheet-overlay"),
    bdForm: document.getElementById("budget-form"),
    bdDaily: document.getElementById("bd-daily"),
    dlgOverlay: document.getElementById("dialog-overlay"),
    dlgTitle: document.getElementById("dlg-title"),
    dlgMessage: document.getElementById("dlg-message"),
    dlgOk: document.getElementById("dlg-ok"),
    dlgCancel: document.getElementById("dlg-cancel"),
    exBudgetHint: document.getElementById("ex-budget-hint"),
    bdModeAmount: document.getElementById("bd-mode-amount"),
    bdModePercent: document.getElementById("bd-mode-percent"),
    bdMeterFill: document.getElementById("bd-meter-fill"),
    bdRemaining: document.getElementById("bd-remaining"),
    bdEven: document.getElementById("bd-even"),
    bdClear: document.getElementById("bd-clear"),
    btnBdSave: document.getElementById("btn-bd-save"),
    bdCats: document.getElementById("bd-cats"),
    btnCloseBudget: document.getElementById("btn-close-budget"),
    btnBdCancel: document.getElementById("btn-bd-cancel"),
    toast: document.getElementById("toast"),
    exSplitToggle: document.getElementById("ex-split-toggle"),
    exSplitOn: document.getElementById("ex-split-on"),
    exSplitBox: document.getElementById("ex-split"),
    exSplitFriends: document.getElementById("ex-split-friends"),
    exSplitNew: document.getElementById("ex-split-new"),
    exSplitAdd: document.getElementById("ex-split-add"),
    exSplitPayer: document.getElementById("ex-split-payer"),
    exSplitMe: document.getElementById("ex-split-me"),
    exSplitEqual: document.getElementById("ex-split-equal"),
    exSplitCustom: document.getElementById("ex-split-custom"),
    exSplitShares: document.getElementById("ex-split-shares"),
    exSplitSummary: document.getElementById("ex-split-summary"),
    exSplitCount: document.getElementById("ex-split-count"),
    exOverlay: document.getElementById("expense-sheet-overlay"),
    exTitle: document.getElementById("ex-title"),
    exForm: document.getElementById("expense-form"),
    exAmount: document.getElementById("ex-amount"),
    exCats: document.getElementById("ex-cats"),
    exDate: document.getElementById("ex-date"),
    exNote: document.getElementById("ex-note"),
    btnCloseExpense: document.getElementById("btn-close-expense"),
    btnExCancel: document.getElementById("btn-ex-cancel"),
    btnExDelete: document.getElementById("btn-ex-delete"),

    hdMore: document.getElementById("hd-more"),
    hdTheme: document.getElementById("hd-theme"),
    hdMenu: document.getElementById("hd-menu"),
    hdBackup: document.getElementById("hd-backup"),
    hdRestore: document.getElementById("hd-restore"),
    hmMenuBackup: document.getElementById("hm-menu-backup"),
    hmMenuRestore: document.getElementById("hm-menu-restore"),
    backupFileInput: document.getElementById("backup-file-input"),
    hdExport: document.getElementById("hd-export"),
    hdImport: document.getElementById("hd-import"),
    hmBell: document.getElementById("hm-bell"),
    hmBellDot: document.getElementById("hm-bell-dot"),
    hmMenuBtn: document.getElementById("hm-menu-btn"),
    hmMenu: document.getElementById("hm-menu"),
    hmMenuExport: document.getElementById("hm-menu-export"),
    hmMenuImport: document.getElementById("hm-menu-import"),
    hmMenuTheme: document.getElementById("hm-menu-theme"),
    hmTotalLabel: document.getElementById("hm-total-label"),
    hmScopeBtn: document.getElementById("hm-scope-btn"),
    hmScopeLabel: document.getElementById("hm-scope-label"),
    hmScopeMenu: document.getElementById("hm-scope-menu"),
    hmTotal: document.getElementById("hm-total"),
    hmBadge: document.getElementById("hm-badge"),
    hmToday: document.getElementById("hm-today"),
    hmWeek: document.getElementById("hm-week"),
    hmTodayTrend: document.getElementById("hm-today-trend"),
    hmWeekTrend: document.getElementById("hm-week-trend"),
    hmLend: document.getElementById("hm-lend"),
    hmBorrow: document.getElementById("hm-borrow"),
    hmAddSpend: document.getElementById("hm-add-spend"),
    hmTrack: document.getElementById("hm-track"),
    hmAddCard: document.getElementById("hm-add-card"),
    hmInsight: document.getElementById("hm-insight"),
    hmInsightText: document.getElementById("hm-insight-text"),
    hmGoal: document.getElementById("hm-goal"),
    hmGoalMenu: document.getElementById("hm-goal-menu"),
    hmRing: document.getElementById("hm-ring"),
    hmGoalTitle: document.getElementById("hm-goal-title"),
    hmGoalSub: document.getElementById("hm-goal-sub"),
    hmPager: document.getElementById("hm-pager"),
    hmRecent: document.getElementById("hm-recent"),

    psOverlay: document.getElementById("person-sheet-overlay"),
    psName: document.getElementById("ps-name"),
    psBalance: document.getElementById("ps-balance"),
    psSub: document.getElementById("ps-sub"),
    psActions: document.getElementById("ps-actions"),
    btnPsSettle: document.getElementById("btn-ps-settle"),
    btnClosePersonSheet: document.getElementById("btn-close-person-sheet"),
    psForm: document.getElementById("ps-form"),
    psFormTitle: document.getElementById("ps-form-title"),
    psPresets: document.getElementById("ps-presets"),
    psAmount: document.getElementById("ps-amount"),
    psDate: document.getElementById("ps-date"),
    psDue: document.getElementById("ps-due"),
    psDueGroup: document.getElementById("ps-due-group"),
    psNote: document.getElementById("ps-note"),
    psHint: document.getElementById("ps-hint"),
    btnPsCancel: document.getElementById("btn-ps-cancel"),
    psTimeline: document.getElementById("ps-timeline")
  };
}

// Save status shows in the sidebar badge (desktop) and in the phone menus; a failed save also
// raises a toast and a red dot on the menu buttons, because on phones nothing else would show it.
const SAVE_TEXT = { saving: "Saving...", saved: "Saved", error: "Save failed" };
function setSaveStatus(kind) {
  const badge = document.getElementById("autosave-status");
  if (badge) {
    badge.classList.toggle("saving", kind === "saving");
    badge.querySelector(".badge-text").textContent = SAVE_TEXT[kind];
  }
  document.querySelectorAll(".js-save-status").forEach(n => {
    n.textContent = SAVE_TEXT[kind];
    n.className = "hm-pop-status js-save-status" + (kind === "saving" ? " saving" : kind === "error" ? " error" : "");
  });
  [el.hmMenuBtn, el.hdMore].forEach(b => { if (b) b.classList.toggle("has-error", kind === "error"); });
  if (kind === "error" && el.toast) {
    showToast("Could not save your changes. Free up storage, then make a backup from the ⋯ menu.", "over", 8000);
  }
}

// Android status bar follows the in-app theme (background colour = page background, icons readable).
// No-op in the browser. Plugin calls are fire-and-forget: a failure must never break the app.
const STATUS_BAR_COLORS = { dark: "#0d0d0d", light: "#f4f4f5" };
function applyNativeChrome() {
  if (!isNativeApp()) return;
  const SB = window.Capacitor.Plugins && window.Capacitor.Plugins.StatusBar;
  if (!SB) return;
  const dark = state.theme === "dark";
  const quiet = (p) => { if (p && typeof p.catch === "function") p.catch(() => {}); };
  try {
    quiet(SB.setOverlaysWebView({ overlay: false }));
    quiet(SB.setBackgroundColor({ color: STATUS_BAR_COLORS[dark ? "dark" : "light"] }));
    quiet(SB.setStyle({ style: dark ? "DARK" : "LIGHT" })); // DARK = light icons, for a dark bar
  } catch (e) { console.error("Status bar setup failed", e); }
}

// Hide the launch splash as soon as the first screen is drawn (it also auto-hides after 800ms as a safety net)
function hideSplash() {
  if (!isNativeApp()) return;
  const SS = window.Capacitor.Plugins && window.Capacitor.Plugins.SplashScreen;
  try {
    const p = SS && SS.hide({ fadeOutDuration: 150 });
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch (e) { /* the auto-hide timer covers it */ }
}

function toggleTheme() {
  state.theme = state.theme === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", state.theme);
  localStorage.setItem("lf_theme", state.theme);
  LFStorage.scheduleMirror();
  applyNativeChrome();
}

function initThemeToggle() {
  el.themeToggle.addEventListener("click", toggleTheme);
}

function switchTab(targetTab) {
  state.activeTab = targetTab;
  document.documentElement.classList.toggle("home-active", targetTab === "dashboard");
  
  el.navDashboard.classList.toggle("active", targetTab === "dashboard");
  el.navPeople.classList.toggle("active", targetTab === "people");
  el.navSpends.classList.toggle("active", targetTab === "spends");
  el.navLedger.classList.toggle("active", targetTab === "ledger");
  el.navReminders.classList.toggle("active", targetTab === "reminders");
  
  el.secDashboard.classList.toggle("active", targetTab === "dashboard");
  el.secPeople.classList.toggle("active", targetTab === "people");
  el.secSpends.classList.toggle("active", targetTab === "spends");
  el.secLedger.classList.toggle("active", targetTab === "ledger");
  el.btnQuickAdd.textContent = targetTab === "spends" ? "Add Spend" : "Quick Entry";
  el.secReminders.classList.toggle("active", targetTab === "reminders");
  
  if (targetTab === "dashboard") {
    el.pageTitle.textContent = "Dashboard Hub";
    el.pageSubtitle.textContent = "Welcome back. Here is your financial posture at a glance.";
  } else if (targetTab === "people") {
    el.pageTitle.textContent = "People";
    el.pageSubtitle.textContent = "One running balance per person. Repayments in chunks just work.";
  } else if (targetTab === "spends") {
    el.pageTitle.textContent = "Spends";
    el.pageSubtitle.textContent = "Your own spending, this month and this year.";
  } else if (targetTab === "ledger") {
    el.pageTitle.textContent = "Logs";
    el.pageSubtitle.textContent = "Every lent, borrowed and repaid entry, newest first.";
  } else if (targetTab === "reminders") {
    el.pageTitle.textContent = "Reminders & Alerts";
    el.pageSubtitle.textContent = "Calculated schedules based on payment terms and due dates.";
  }
  
  renderApp();
}

function bindEventHandlers() {
  el.navDashboard.addEventListener("click", () => switchTab("dashboard"));
  el.navPeople.addEventListener("click", () => switchTab("people"));
  el.navSpends.addEventListener("click", () => switchTab("spends"));
  el.navLedger.addEventListener("click", () => switchTab("ledger"));
  el.navReminders.addEventListener("click", () => switchTab("reminders"));
  
  const setQaKind = (kind) => {
    document.getElementById("form-type").value = kind;
    document.querySelectorAll("#form-kind-seg .seg-btn").forEach(b => b.classList.toggle("active", b.dataset.kind === kind));
    const isLoan = kind === "lent" || kind === "borrowed";
    document.getElementById("form-due-group").style.display = isLoan ? "" : "none";
  };
  document.querySelectorAll("#form-kind-seg .seg-btn").forEach(b => b.addEventListener("click", () => setQaKind(b.dataset.kind)));

  const openModal = () => {
    setQaKind("lent");
    const dl = document.getElementById("people-datalist");
    dl.innerHTML = "";
    Ledger.computeBalances(state.entries, todayLocalISO()).forEach(p => {
      const o = document.createElement("option");
      o.value = p.name;
      dl.appendChild(o);
    });
    el.quickAddModal.classList.add("active");
    el.quickAddModal.setAttribute("aria-hidden", "false");
    document.getElementById("form-date").value = todayLocalISO();
    document.getElementById("form-name").focus();
  };
  
  const closeModal = () => {
    el.quickAddModal.classList.remove("active");
    el.quickAddModal.setAttribute("aria-hidden", "true");
    el.quickAddForm.reset();
    document.getElementById("form-type").value = "lent";
  };
  
  quickAddOpener = (kind) => { openModal(); setQaKind(kind || "lent"); };
  el.btnQuickAdd.addEventListener("click", () => {
    if (state.activeTab === "spends") openExpenseSheet(null);
    else openModal();
  });
  el.btnCloseModal.addEventListener("click", closeModal);
  el.btnCancelModal.addEventListener("click", closeModal);
  
  el.quickAddForm.addEventListener("submit", (e) => {
    e.preventDefault();
    createRecordFromForm();
    closeModal();
  });

  if (el.customReminderForm) {
    el.customReminderForm.addEventListener("submit", (e) => {
      e.preventDefault();
      addCustomReminder();
    });
  }

  // Table add row click binding
  el.btnAddTableRow.style.display = "inline-flex";
  el.btnAddTableRow.addEventListener("click", () => {
    openModal();
  });
  
  el.searchInput.addEventListener("input", (e) => {
    state.filters.search = e.target.value.trim().toLowerCase();
    el.btnClearSearch.style.display = state.filters.search ? "block" : "none";
    renderTable();
  });
  
  el.btnClearSearch.addEventListener("click", () => {
    el.searchInput.value = "";
    state.filters.search = "";
    el.btnClearSearch.style.display = "none";
    renderTable();
  });
  
  el.filterPills.forEach(pill => {
    pill.addEventListener("click", (e) => {
      el.filterPills.forEach(p => {
        p.classList.remove("active");
        p.setAttribute("aria-checked", "false");
      });
      pill.classList.add("active");
      pill.setAttribute("aria-checked", "true");
      state.filters.type = pill.getAttribute("data-filter");
      renderTable();
    });
  });
  
  el.sortSelect.addEventListener("change", (e) => {
    state.filters.sort = e.target.value;
    renderTable();
  });
  
  const closeDrawer = () => {
    el.drawerOverlay.classList.remove("active");
    el.drawerOverlay.setAttribute("aria-hidden", "true");
    state.selectedTransactionId = null;
    renderTable();
  };

  // Closing without saving asks first if the form has unsaved edits
  const requestCloseDrawer = async () => {
    if (drawerIsDirty() && !(await askConfirm("Discard unsaved changes to this record?", { title: "Discard changes?", confirmLabel: "Discard", danger: true }))) return;
    closeDrawer();
  };
  
  el.btnCloseDrawer.addEventListener("click", requestCloseDrawer);
  el.drawerOverlay.addEventListener("click", (e) => {
    if (e.target === el.drawerOverlay) requestCloseDrawer();
  });
  el.quickAddModal.addEventListener("click", (e) => {
    if (e.target === el.quickAddModal) closeModal();
  });
  // One place that knows the layer order. Escape (desktop) and the Android Back button both use it.
  closeTopLayer = (fromKeyboard) => {
    if (dialogResolve) { closeDialog(false); return true; } // an open dialog always sits on top
    if (walkthrough.overlay && walkthrough.overlay.classList.contains("active")) { walkthrough.complete(); return true; }
    const importModal = document.getElementById("import-choice-modal");
    if (importModal.classList.contains("active")) { document.getElementById("btn-import-cancel").click(); return true; }
    if ([el.hmMenu, el.hmScopeMenu, el.hdMenu].some(m => !m.hidden)) { closeHomePops(); return true; }
    const editing = document.querySelector(".cell-double-decker-editing");
    if (editing) {
      // The cell editor handles its own Escape; for Back, send it one so the edit is cancelled
      if (!fromKeyboard) {
        const input = editing.querySelector("input, select, textarea");
        if (input) input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      }
      return true;
    }
    if (el.quickAddModal.classList.contains("active")) { closeModal(); return true; }
    if (el.drawerOverlay.classList.contains("active")) { requestCloseDrawer(); return true; }
    if (el.bdOverlay.classList.contains("active")) { closeBudgetSheet(); return true; }
    if (el.exOverlay.classList.contains("active")) { closeExpenseSheet(); return true; }
    if (el.psOverlay.classList.contains("active")) { if (psKind) closePsForm(); else closePersonSheet(); return true; }
    return false;
  };
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeTopLayer(true);
  });
  el.btnDrawerSaveClose.addEventListener("click", () => {
    if (saveDrawerChanges() !== false) closeDrawer();
  });
  el.btnDrawerDeleteRow.addEventListener("click", async () => {
    const cur = state.entries.find(t => t.id === state.selectedTransactionId);
    if (await askConfirm(deleteEntryPrompt(cur, "Delete this entry permanently? This can't be undone."), { title: "Delete entry?", confirmLabel: "Delete", danger: true })) {
      deleteSelectedRecord();
      closeDrawer();
    }
  });
  
  el.btnDrAddTag.addEventListener("click", addTagFromDrawer);
  el.drTagNewInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") addTagFromDrawer();
  });

  bindPersonSheet();
  bindSpends();
  bindHome();
  registerBackButton();
  bindDialog();
  bindSplit();

  el.btnExportCsv.addEventListener("click", exportToCSV);
  el.btnImportCsv.addEventListener("click", () => el.csvFileInput.click());
  el.csvFileInput.addEventListener("change", importFromCSV);
  el.backupFileInput.addEventListener("change", restoreFromBackup);
}

// ==========================================================================
// 3. Central Application Orchestration Render
// ==========================================================================
// ==========================================================================
// Due-date notifications (native Android only; needs @capacitor/local-notifications)
// ==========================================================================
const NOTIFY_HOUR = 9; // local time

function notificationIdFor(key) {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 31) + key.charCodeAt(i)) | 0;
  return (Math.abs(h) % 2000000000) + 1; // positive int32, as Android requires
}

function notificationTime(isoDate) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(y, m - 1, d, NOTIFY_HOUR, 0, 0);
}

let notifyRunning = false, notifyAgain = false, notifyTimer = null;

// Cancels everything we scheduled before and schedules the current set. Safe to call often.
async function syncNotifications() {
  if (notifyRunning) { notifyAgain = true; return; }
  const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications;
  if (!isNativeApp() || !plugin) return;
  notifyRunning = true;
  try {
    const pending = await plugin.getPending();
    if (pending && pending.notifications && pending.notifications.length) {
      await plugin.cancel({ notifications: pending.notifications.map(n => ({ id: n.id })) });
    }
    const now = new Date();
    const items = Ledger.dueNotifications(state.entries, state.customReminders, todayLocalISO())
      .map(n => ({ n, at: notificationTime(n.date) }))
      .filter(x => x.at > now);
    if (items.length === 0) return;

    // Ask for permission only once there is something to notify about (Android 13+ needs it)
    let perm = await plugin.checkPermissions();
    if (perm.display !== "granted") perm = await plugin.requestPermissions();
    if (perm.display !== "granted") return;

    await plugin.schedule({
      notifications: items.map(({ n, at }) => ({
        id: notificationIdFor(n.key),
        title: n.title,
        body: n.body,
        schedule: { at, allowWhileIdle: true }
      }))
    });
  } catch (err) {
    console.warn("Notification sync failed:", err);
  } finally {
    notifyRunning = false;
    if (notifyAgain) { notifyAgain = false; scheduleNotificationSync(); }
  }
}

function scheduleNotificationSync() {
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(syncNotifications, 1500);
}

function renderApp() {
  renderHome();
  renderPeople();
  renderPersonSheet();
  renderSpends();
  renderTable();
  renderReminders();
}

function formatCurrency(val) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(val);
}

// ==========================================================================
// 4. COLUMNAR SPREADSHEET TABLE GRID ENGINE (The Key Layout Redesign)
// ==========================================================================
// Lending entries only: expenses live in the Spends tab.
function lendingEntries() {
  return state.entries.filter(Ledger.isLending);
}

const KIND_ARROWS = { lent: "↗", borrowed: "↘", received: "↙", repaid: "↗" };
const KIND_COLOR_CLASS = { lent: "text-emerald", received: "text-emerald", borrowed: "text-rose", repaid: "text-rose" };

function renderTable() {
  const thead = el.ledgerTableHead;
  const tbody = el.ledgerTableBody;

  thead.innerHTML = "";
  tbody.innerHTML = "";

  // 1. Static headers
  const trHead = document.createElement("tr");
  ["Person", "Type", "Amount", "Date", "Due", "Tags", "Note", "Actions"].forEach(h => {
    const th = document.createElement("th");
    th.textContent = h;
    trHead.appendChild(th);
  });
  thead.appendChild(trHead);

  // 2. Filter and sort
  const all = lendingEntries();
  const q = state.filters.search;
  const f = state.filters.type;

  const rows = all.filter(e => {
    if (q) {
      const hay = [e.person, e.note, (e.tags || []).join(" "), String(e.amount), Ledger.KIND_LABELS[e.kind]]
        .join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (f === "lent" || f === "borrowed") return e.kind === f;
    if (f === "repayments") return e.kind === "received" || e.kind === "repaid";
    return true;
  });

  rows.sort((a, b) => {
    const s = state.filters.sort;
    if (s === "date-desc") return Ledger.compareEntries(b, a);
    if (s === "date-asc") return Ledger.compareEntries(a, b);
    if (s === "amount-desc") return (Number(b.amount) || 0) - (Number(a.amount) || 0);
    if (s === "amount-asc") return (Number(a.amount) || 0) - (Number(b.amount) || 0);
    if (s === "name-asc") return String(a.person || "").localeCompare(String(b.person || ""));
    return 0;
  });

  el.visibleRowsCount.textContent = rows.length;
  el.totalRowsCount.textContent = all.length;

  if (rows.length === 0) {
    const trEmpty = document.createElement("tr");
    trEmpty.innerHTML = `<td colspan="8" class="text-center" style="color: var(--text-tertiary); padding: 40px; font-size: 0.85rem;">No matching entries yet. Use "Quick Entry" or open someone in People to add one.</td>`;
    tbody.appendChild(trEmpty);
    return;
  }

  // 3. Rows
  const textInput = (value, placeholder) => {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "cell-input-edit";
    input.value = value;
    input.placeholder = placeholder || "";
    return input;
  };
  const dateInput = (value) => {
    const input = document.createElement("input");
    input.type = "date";
    input.className = "cell-input-edit";
    input.value = value || "";
    return input;
  };
  const addCell = (tr, cls, html, field, entry, create, extract) => {
    const td = document.createElement("td");
    td.className = cls;
    td.innerHTML = html;
    makeCellEditable(td, entry, field, create, extract);
    tr.appendChild(td);
  };

  rows.forEach(e => {
    const tr = document.createElement("tr");
    tr.className = "spreadsheet-row";
    tr.dataset.id = e.id;

    const colorCls = KIND_COLOR_CLASS[e.kind] || "text-muted";

    // Person
    addCell(tr, "cell-name",
      `<span class="cell-text-bold">${escapeHTML(e.person || "-")}</span>`,
      "person", e,
      t => textInput(t.person || "", "Enter name..."),
      input => input.value.trim() || e.person);

    // Type
    addCell(tr, "cell-flow",
      `<span class="${colorCls}" style="font-weight: 600; font-size: 0.8rem;">${escapeHTML(Ledger.KIND_LABELS[e.kind] || e.kind)} ${KIND_ARROWS[e.kind] || ""}</span>`,
      "kind", e,
      t => {
        const select = document.createElement("select");
        select.className = "cell-select-edit form-select";
        Ledger.LENDING_KINDS.forEach(k => {
          const opt = document.createElement("option");
          opt.value = k;
          opt.textContent = Ledger.KIND_LABELS[k];
          if (k === t.kind) opt.selected = true;
          select.appendChild(opt);
        });
        return select;
      },
      select => select.value || e.kind);

    // Amount
    addCell(tr, "cell-amount",
      `<span class="cell-amount-text ${colorCls}">${formatCurrency(e.amount)}</span>`,
      "amount", e,
      t => {
        const input = document.createElement("input");
        input.type = "number";
        input.step = "0.01";
        input.min = "0.01";
        input.inputMode = "decimal";
        input.className = "cell-input-edit";
        input.value = t.amount;
        return input;
      },
      input => {
        const n = Number(input.value);
        return n > 0 ? n : e.amount;
      });

    // Date
    addCell(tr, "cell-date",
      `<span class="cell-date-text">${escapeHTML(e.date)}</span>`,
      "date", e,
      t => dateInput(t.date),
      input => input.value || e.date);

    // Due date
    addCell(tr, "cell-date",
      e.dueDate
        ? `<span class="cell-date-text">${escapeHTML(e.dueDate)}</span>`
        : `<span class="cell-date-text" style="color: var(--text-tertiary);">-</span>`,
      "dueDate", e,
      t => dateInput(t.dueDate),
      input => input.value || null);

    // Tags
    addCell(tr, "cell-tags",
      `<span class="cell-tags-text">${escapeHTML((e.tags || []).map(t => `#${t}`).join(" "))}</span>`,
      "tags", e,
      t => textInput((t.tags || []).join(", ")),
      input => input.value.split(",").map(t => t.trim()).filter(t => t.length > 0));

    // Note
    addCell(tr, "cell-desc",
      `<span class="cell-desc-text">${escapeHTML(e.note || "— No notes —")}</span>`,
      "note", e,
      t => {
        const textarea = document.createElement("textarea");
        textarea.className = "cell-textarea-edit form-input";
        textarea.value = t.note || "";
        textarea.placeholder = "Notes...";
        return textarea;
      },
      textarea => textarea.value.trim());

    // Actions
    const tdActions = document.createElement("td");
    tdActions.className = "cell-actions";
    tdActions.innerHTML = `
      <div class="row-actions-group">
        <button class="row-action-btn view-btn" aria-label="Open details">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
        </button>
        <button class="row-action-btn delete-btn" aria-label="Delete entry">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
        </button>
      </div>
    `;
    tdActions.querySelector(".view-btn").addEventListener("click", (ev) => {
      ev.stopPropagation();
      openDetailDrawer(e.id);
    });
    tdActions.querySelector(".delete-btn").addEventListener("click", async (ev) => {
      ev.stopPropagation();
      if (await askConfirm(deleteEntryPrompt(e, `Delete this entry for ${e.person}?`), { title: "Delete entry?", confirmLabel: "Delete", danger: true })) {
        state.selectedTransactionId = e.id;
        deleteSelectedRecord();
      }
    });
    tr.appendChild(tdActions);
    tbody.appendChild(tr);
  });
}

function makeCellEditable(tdElement, transaction, field, inputCreator, valueExtractor) {
  const startEdit = (e) => {
    e.stopPropagation();
    if (tdElement.classList.contains("cell-double-decker-editing")) return;
    
    tdElement.classList.add("cell-double-decker-editing");
    const originalHTML = tdElement.innerHTML;
    
    const input = inputCreator(transaction);
    tdElement.innerHTML = "";
    tdElement.appendChild(input);
    input.focus();
    
    // Select input content on focus for standard spreadsheet behavior
    if (input.select && input.tagName !== "SELECT") {
      input.select();
    }
    
    let committed = false;
    const commitInlineEdit = (save) => {
      if (committed) return;
      committed = true;
      tdElement.classList.remove("cell-double-decker-editing");
      
      if (save) {
        let newVal = valueExtractor(input);
        const oldVal = transaction[field] === undefined ? null : transaction[field];
        
        // Handle array comparison for tags
        let isChanged = false;
        if (Array.isArray(newVal) && Array.isArray(oldVal)) {
          isChanged = JSON.stringify(newVal) !== JSON.stringify(oldVal);
        } else {
          isChanged = newVal !== oldVal;
        }
        
        if (isChanged) {
          transaction[field] = newVal;
          
          if (!transaction.audit) transaction.audit = [];
          transaction.audit.unshift({
            time: new Date().toISOString(),
            text: `Inline sheet edit: Field "${field}" changed from "${oldVal}" to "${newVal}"`
          });
          
          state.logActivity(`Edited "${field}" for "${transaction.person}".`, "✏️");
          state.save();
          renderApp();
        } else {
          tdElement.innerHTML = originalHTML;
        }
      } else {
        tdElement.innerHTML = originalHTML;
      }
    };
    
    // Save on blur
    input.addEventListener("blur", () => {
      // Small timeout to allow click actions inside dropdowns to finish first
      setTimeout(() => commitInlineEdit(true), 150);
    });
    
    // Handle Enter and Escape keypresses
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.tagName !== "TEXTAREA") {
        e.preventDefault();
        commitInlineEdit(true);
      }
      if (e.key === "Escape") {
        commitInlineEdit(false);
      }
    });
  };

  // Desktop: double-click. Touch/pen: a single tap (dblclick is unreliable in the Android WebView).
  tdElement.addEventListener("dblclick", startEdit);
  let touchStart = null;
  tdElement.addEventListener("pointerdown", (e) => {
    touchStart = (e.pointerType === "touch" || e.pointerType === "pen")
      ? { x: e.clientX, y: e.clientY, target: e.target } : null;
  });
  tdElement.addEventListener("pointerup", (e) => {
    if (!touchStart) return;
    const moved = Math.hypot(e.clientX - touchStart.x, e.clientY - touchStart.y);
    touchStart = null;
    if (moved < 10) startEdit(e);
  });
}

// ==========================================================================
// 6. Recent Activity Feed
// ==========================================================================
function formatRelativeTime(date) {
  const diffMs = Date.now() - date.getTime();
  const diffSec = Math.round(diffMs / 1000);
  const diffMin = Math.round(diffSec / 60);
  const diffHour = Math.round(diffMin / 60);
  
  if (diffSec < 45) return "just now";
  if (diffMin < 45) return `${diffMin}m ago`;
  if (diffHour < 24) return `${diffHour}h ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// ==========================================================================
// 7. View 3: Reminders Notification Engine
// ==========================================================================
function renderReminders() {
  const container = el.remindersListContainer;
  if (!container) return;
  
  container.innerHTML = "";
  
  // Sidebar reminders count badge
  const totalRemindersCount = state.customReminders.filter(r => !r.completed).length +
    Ledger.lendingTotals(state.entries, todayLocalISO()).overdueCount;
  if (el.remindersCount) {
    if (totalRemindersCount > 0) {
      el.remindersCount.textContent = totalRemindersCount;
      el.remindersCount.style.display = "inline-flex";
    } else {
      el.remindersCount.style.display = "none";
    }
  }

  if (state.customReminders.length === 0) {
    container.innerHTML = `<div class="empty-state">No custom reminders yet. Create one to get started!</div>`;
    return;
  }
  
  // Sort reminders: high priority first, then medium, then low, and then by date
  const priorityWeight = { high: 3, medium: 2, low: 1 };
  const sortedReminders = [...state.customReminders].sort((a, b) => {
    const diff = (priorityWeight[b.priority] || 0) - (priorityWeight[a.priority] || 0);
    if (diff !== 0) return diff;
    return new Date(a.date) - new Date(b.date);
  });
  // Completed reminders sink to the bottom
  sortedReminders.sort((a, b) => (a.completed ? 1 : 0) - (b.completed ? 1 : 0));

  sortedReminders.forEach(r => {
    const card = document.createElement("div");
    card.className = `reminder-card priority-${r.priority}` + (r.completed ? " completed" : "");
    
    // Formatting date
    const d = new Date(r.date);
    const dateFormatted = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    
    // Check if overdue
    const isOverdue = !r.completed && new Date(r.date) < new Date() && new Date().toDateString() !== d.toDateString();
    const statusText = r.completed ? "Done" : (isOverdue ? "Overdue" : "Pending");
    const statusClass = r.completed ? "text-muted" : (isOverdue ? "text-rose" : "text-emerald");

    card.innerHTML = `
      <div class="reminder-details">
        <div class="reminder-title">${escapeHTML(r.description)}</div>
        <div class="reminder-desc" style="margin-top: 4px; display: flex; gap: 8px; font-size: 0.7rem;">
          <span style="text-transform: uppercase; font-weight: 700; color: var(--text-tertiary)">Priority:</span>
          <span style="font-weight: 600; color: var(--accent-purple)">${escapeHTML(r.priority)}</span>
          <span style="color: var(--text-tertiary)">|</span>
          <span style="text-transform: uppercase; font-weight: 700; color: var(--text-tertiary)">Status:</span>
          <span class="${statusClass}" style="font-weight: 600">${statusText}</span>
        </div>
      </div>
      <div class="reminder-meta" style="display: flex; align-items: center; gap: 16px;">
        <span class="reminder-days" style="color: var(--text-secondary); font-size: 0.75rem;">${dateFormatted}</span>
        <button class="reminder-done-btn" aria-label="Toggle done">${r.completed ? "Undo" : "Done"}</button>
        <button class="reminder-delete-btn" data-id="${escapeHTML(r.id)}" aria-label="Delete reminder">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
        </button>
      </div>
    `;
    card.querySelector(".reminder-done-btn").addEventListener("click", () => toggleReminderDone(r.id));
    card.querySelector(".reminder-delete-btn").addEventListener("click", () => deleteCustomReminder(r.id));
    container.appendChild(card);
  });
}

function addCustomReminder() {
  if (!el.reminderInputText || !el.reminderInputDate || !el.reminderSelectPriority) return;
  const desc = el.reminderInputText.value.trim();
  const date = el.reminderInputDate.value;
  const priority = el.reminderSelectPriority.value;
  
  if (!desc || !date) return;
  
  const reminder = {
    id: Ledger.newId("rem"),
    description: desc,
    date: date,
    priority: priority,
    completed: false
  };
  
  state.customReminders.push(reminder);
  state.logActivity(`Added custom reminder: "${desc}"`, "⏰");
  state.save();
  
  if (el.customReminderForm) {
    el.customReminderForm.reset();
  }
  
  renderApp();
}

function toggleReminderDone(id) {
  const r = state.customReminders.find(x => x.id === id);
  if (!r) return;
  r.completed = !r.completed;
  state.logActivity(`${r.completed ? "Completed" : "Reopened"} reminder: "${r.description}"`, "⏰");
  state.save();
  renderApp();
}

function deleteCustomReminder(id) {
  const idx = state.customReminders.findIndex(r => r.id === id);
  if (idx !== -1) {
    const removed = state.customReminders.splice(idx, 1)[0];
    state.logActivity(`Removed custom reminder: "${removed.description}"`, "🗑️");
    state.save();
    renderApp();
  }
}

// ==========================================================================
// 8. Expandable Side Detail Drawer Manager
// ==========================================================================
function openDetailDrawer(txId) {
  const tx = state.entries.find(t => t.id === txId);
  if (!tx) return;

  state.selectedTransactionId = txId;

  el.drName.value = tx.person || "";
  el.drType.value = tx.kind;
  el.drAmount.value = tx.amount || 0;
  el.drDate.value = tx.date || "";
  el.drDue.value = tx.dueDate || "";
  el.drDescription.value = tx.note || "";

  el.drawerNameTitle.textContent = tx.person || "Untitled";
  el.drawerTypeSubtitle.textContent = `${Ledger.KIND_LABELS[tx.kind] || tx.kind} entry`;

  renderDrawerTags(tx);
  renderDrawerAuditLogs(tx);

  el.drawerOverlay.classList.add("active");
  el.drawerOverlay.setAttribute("aria-hidden", "false");
}

function renderDrawerTags(tx) {
  const container = el.drTagsList;
  container.innerHTML = "";

  if (!tx.tags || tx.tags.length === 0) {
    container.innerHTML = `<span style="color: var(--text-tertiary); font-size: 0.75rem;">No category tags assigned.</span>`;
    return;
  }

  tx.tags.forEach((tag, idx) => {
    const pill = document.createElement("span");
    pill.className = "drawer-tag-pill";
    pill.appendChild(document.createTextNode("#" + tag + " "));
    const remove = document.createElement("span");
    remove.className = "drawer-tag-remove";
    remove.innerHTML = "&times;";
    remove.addEventListener("click", () => removeTagFromSelected(idx));
    pill.appendChild(remove);
    container.appendChild(pill);
  });
}

function removeTagFromSelected(index) {
  const tx = state.entries.find(t => t.id === state.selectedTransactionId);
  if (!tx) return;

  const removed = tx.tags.splice(index, 1);
  state.logActivity(`Removed tag #${removed[0]} from ${tx.person}.`, "🏷️");
  state.save();
  renderDrawerTags(tx);
  renderTable();
}

function addTagFromDrawer() {
  const tx = state.entries.find(t => t.id === state.selectedTransactionId);
  if (!tx) return;

  const tagVal = el.drTagNewInput.value.trim();
  if (tagVal) {
    if (!tx.tags) tx.tags = [];
    if (!tx.tags.includes(tagVal)) {
      tx.tags.push(tagVal);
      state.logActivity(`Added tag #${tagVal} to ${tx.person}.`, "🏷️");
      state.save();
      renderDrawerTags(tx);
      renderTable();
    }
    el.drTagNewInput.value = "";
  }
}

function renderDrawerAuditLogs(tx) {
  const container = el.drAuditLog;
  container.innerHTML = "";

  if (!tx.audit || tx.audit.length === 0) {
    tx.audit = [{ time: new Date().toISOString(), text: "Record initialized." }];
  }

  tx.audit.forEach(a => {
    const step = document.createElement("div");
    step.className = "timeline-step";

    const date = new Date(a.time).toLocaleString();
    step.innerHTML = `
      <div class="timeline-time">${escapeHTML(date)}</div>
      <div class="timeline-message">${escapeHTML(a.text)}</div>
    `;
    container.appendChild(step);
  });
}

function drawerIsDirty() {
  const tx = state.entries.find(t => t.id === state.selectedTransactionId);
  if (!tx) return false;
  return (
    el.drName.value.trim() !== (tx.person || "").trim() ||
    el.drType.value !== tx.kind ||
    (Number(el.drAmount.value) || 0) !== (Number(tx.amount) || 0) ||
    el.drDate.value !== tx.date ||
    (el.drDue.value || null) !== (tx.dueDate || null) ||
    el.drDescription.value !== (tx.note || "")
  );
}

// Returns false when the form is invalid (the drawer then stays open).
function saveDrawerChanges() {
  const tx = state.entries.find(t => t.id === state.selectedTransactionId);
  if (!tx) return true;

  const newPerson = el.drName.value.trim();
  const newAmount = Number(el.drAmount.value);
  if (!newPerson) { showToast("Please enter a name.", "over"); return false; }
  if (!(newAmount > 0)) { showToast("Amount must be more than zero.", "over"); return false; }

  const changes = [];

  if (tx.person !== newPerson) {
    changes.push(`Person changed from "${tx.person}" to "${newPerson}"`);
    tx.person = newPerson;
  }
  if (tx.kind !== el.drType.value) {
    changes.push(`Type changed from "${Ledger.KIND_LABELS[tx.kind]}" to "${Ledger.KIND_LABELS[el.drType.value]}"`);
    tx.kind = el.drType.value;
  }
  if (Number(tx.amount) !== newAmount) {
    changes.push(`Amount updated to ${formatCurrency(newAmount)}`);
    tx.amount = newAmount;
  }
  const newDate = el.drDate.value || tx.date;
  if (tx.date !== newDate) {
    changes.push(`Date adjusted to ${newDate}`);
    tx.date = newDate;
  }
  const newDue = el.drDue.value || null;
  if ((tx.dueDate || null) !== newDue) {
    changes.push(newDue ? `Due date set to ${newDue}` : "Due date cleared");
    tx.dueDate = newDue;
  }
  if ((tx.note || "") !== el.drDescription.value) {
    changes.push("Notes updated");
    tx.note = el.drDescription.value;
  }

  if (changes.length > 0) {
    if (!tx.audit) tx.audit = [];
    changes.forEach(c => {
      tx.audit.unshift({ time: new Date().toISOString(), text: c });
    });

    state.logActivity(`Edited an entry for "${tx.person}".`, "⚙️");
    state.save();
    renderApp();
  }
  return true;
}

// Confirm text for deleting a lending entry; warns when it is one share of a split bill
function deleteEntryPrompt(e, base) {
  const rec = e && splitRecord(e.splitId);
  if (!rec) return base;
  return `${base}\n\nThis is ${e.kind === "borrowed" ? "your" : e.person + "'s"} share of the split "${rec.description}". The split will then count it as paid at the table.`;
}

// A deleted share is treated as "paid at the table" in its split record, so editing the split later
// doesn't bring the debt back.
function detachFromSplit(removed) {
  const rec = splitRecord(removed && removed.splitId);
  if (!rec || removed.kind === "expense") return;
  const who = removed.kind === "borrowed" ? "me" : Ledger.personKey(removed.person);
  rec.participants.forEach(x => { if ((x.name === "me" ? "me" : Ledger.personKey(x.name)) === who) x.paidAtBill = true; });
  rec.updatedAt = new Date().toISOString();
}

function deleteSelectedRecord() {
  const idx = state.entries.findIndex(t => t.id === state.selectedTransactionId);
  if (idx !== -1) {
    const removed = state.entries.splice(idx, 1)[0];
    detachFromSplit(removed);
    state.logActivity(`Deleted an entry for "${removed.person}".`, "🗑️");
    state.save();
    renderApp();
  }
}

// ==========================================================================
// 9. Quick Add Form Modals Processor
// ==========================================================================
function createRecordFromForm() {
  const person = document.getElementById("form-name").value.trim();
  const kind = document.getElementById("form-type").value;
  const amount = Number(document.getElementById("form-amount").value) || 0;
  const date = document.getElementById("form-date").value || todayLocalISO();
  const dueDate = document.getElementById("form-due").value || null;
  const note = document.getElementById("form-description").value.trim();
  const tags = document.getElementById("form-tags").value
    .split(",")
    .map(t => t.trim())
    .filter(t => t.length > 0);

  if (!person || amount <= 0) return;

  const isLoan = kind === "lent" || kind === "borrowed";
  const entry = addEntry({
    kind, person, amount, date, note, tags,
    dueDate: isLoan ? dueDate : null,
    auditText: "Record created via Quick Add Panel."
  });

  state.logActivity(describeEntry(entry), isLoan ? "💰" : "🤝");
  state.save();
  renderApp();
}

// ==========================================================================
// 10. Backup Utility: Excel/Sheets CSV Importer & Exporter
// ==========================================================================
const CSV_HEADERS = ["ID", "Kind", "Person", "Category", "Amount", "Date", "DueDate", "Tags", "Note"];

// Quote a field for CSV; neutralise spreadsheet formula injection (=, +, -, @ at start of text)
function csvCell(val, isText = true) {
  let v = String(val === undefined || val === null ? "" : val);
  if (isText && /^[=+\-@]/.test(v)) v = "'" + v;
  return '"' + v.replace(/"/g, '""') + '"';
}

function buildCSV() {
  const rows = [CSV_HEADERS.map(h => csvCell(h, false)).join(",")];
  state.entries.forEach(e => {
    rows.push([
      csvCell(e.id, false),
      csvCell(e.kind, false),
      csvCell(e.person || ""),
      csvCell(e.category || ""),
      csvCell(Number(e.amount) || 0, false),
      csvCell(e.date, false),
      csvCell(e.dueDate || "", false),
      csvCell((e.tags || []).join(" | ")),
      csvCell(e.note || "")
    ].join(","));
  });
  return "\uFEFF" + rows.join("\r\n") + "\r\n";
}

function isNativeApp() {
  return !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === "function" && window.Capacitor.isNativePlatform());
}

async function exportToCSV() {
  if (state.entries.length === 0) {
    showToast("There are no entries to export yet.", "warn");
    return;
  }

  const csvText = buildCSV();
  const fileName = `LedgerFlow_Spreadsheet_${todayLocalISO()}.csv`;

  if (isNativeApp()) {
    // The Android WebView ignores <a download>; write to cache and open the share sheet instead
    try {
      const { Filesystem, Share } = window.Capacitor.Plugins;
      await Filesystem.writeFile({ path: fileName, data: csvText, directory: "CACHE", encoding: "utf8" });
      const { uri } = await Filesystem.getUri({ path: fileName, directory: "CACHE" });
      await Share.share({ title: "LedgerFlow export", text: fileName, url: uri, dialogTitle: "Save or share your ledger" });
      state.logActivity("Exported spreadsheet database to CSV file.", "📥");
    } catch (err) {
      console.error("Native export failed", err);
      if (!/cancel/i.test(String(err && err.message))) {
        showAlert("Could not export the CSV: " + (err && err.message ? err.message : err), "Export failed");
      }
    }
    return;
  }

  const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  state.logActivity("Exported spreadsheet database to CSV file.", "📥");
}

// ---- Full JSON backup & restore (entries, splits, reminders, budget) ----
async function backupEverything() {
  const doc = Ledger.buildBackup({
    entries: state.entries, splits: state.splits, reminders: state.customReminders, settings: state.settings
  }, new Date().toISOString());
  const text = JSON.stringify(doc, null, 2);
  const fileName = `LedgerFlow_Backup_${todayLocalISO()}.json`;
  const summary = `${state.entries.length} entries, ${state.customReminders.length} reminders`;

  if (isNativeApp()) {
    try {
      const { Filesystem, Share } = window.Capacitor.Plugins;
      await Filesystem.writeFile({ path: fileName, data: text, directory: "CACHE", encoding: "utf8" });
      const { uri } = await Filesystem.getUri({ path: fileName, directory: "CACHE" });
      await Share.share({ title: "LedgerFlow backup", text: fileName, url: uri, dialogTitle: "Save your backup somewhere safe" });
      state.logActivity(`Backed up everything (${summary}).`, "💾");
    } catch (err) {
      console.error("Native backup failed", err);
      if (!/cancel/i.test(String(err && err.message))) {
        showAlert("Could not create the backup: " + (err && err.message ? err.message : err), "Backup failed");
      }
    }
    return;
  }

  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  state.logActivity(`Backed up everything (${summary}).`, "💾");
}

async function restoreFromBackup(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async function (evt) {
    const res = Ledger.parseBackup(String(evt.target.result || ""), todayLocalISO());
    if (!res.ok) { showAlert(res.error, "Can't restore"); return; }
    const c = res.counts;
    const lines = [
      `Backup contains ${c.entries} entries, ${c.reminders} reminders and ${c.splits} split bills.`,
      res.skipped ? `${res.skipped} unreadable item${res.skipped === 1 ? "" : "s"} will be skipped.` : "",
      `This replaces everything currently in the app (${state.entries.length} entries, ${state.customReminders.length} reminders). Back up first if you're unsure.`
    ].filter(Boolean).join(String.fromCharCode(10, 10));
    if (!(await askConfirm(lines, { title: "Restore this backup?", confirmLabel: "Restore", danger: true }))) return;

    state.entries = res.data.entries;
    state.splits = res.data.splits;
    state.customReminders = res.data.reminders;
    state.settings = res.data.settings;
    state.selectedTransactionId = null;
    state.personSheetKey = null;
    state.logActivity(`Restored a backup (${c.entries} entries, ${c.reminders} reminders).`, "♻️");
    state.save();
    renderApp();
    showToast("Backup restored.", "ok");
  };
  reader.onerror = () => showAlert("The file couldn't be read.", "Can't restore");
  reader.readAsText(file);
  el.backupFileInput.value = "";
}

// RFC 4180 parser: quoted fields, "" escapes, commas and newlines inside quotes
function parseCSV(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field); field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some(f => f.trim() !== "")) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some(f => f.trim() !== "")) rows.push(row);
  return rows;
}

function isValidISODate(str) {
  // Compare local calendar parts (toISOString would be UTC and fail in timezones ahead of UTC, e.g. IST).
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str));
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

function uniqueTxId(i) {
  return Ledger.newId("tx-import");
}

// Ask the user how to apply an import: resolves "merge", "replace" or null (cancel)
function chooseImportMode(count, skipped) {
  return new Promise(resolve => {
    const modal = document.getElementById("import-choice-modal");
    document.getElementById("import-choice-summary").textContent =
      `Found ${count} valid record${count === 1 ? "" : "s"}` +
      (skipped ? ` (${skipped} row${skipped === 1 ? "" : "s"} skipped as invalid)` : "") +
      `. Your sheet currently has ${state.entries.length}.`;

    const done = (mode) => {
      modal.classList.remove("active");
      modal.setAttribute("aria-hidden", "true");
      btnMerge.removeEventListener("click", onMerge);
      btnReplace.removeEventListener("click", onReplace);
      btnCancel.removeEventListener("click", onCancel);
      modal.removeEventListener("click", onBackdrop);
      resolve(mode);
    };
    const btnMerge = document.getElementById("btn-import-merge");
    const btnReplace = document.getElementById("btn-import-replace");
    const btnCancel = document.getElementById("btn-import-cancel");
    const onMerge = () => done("merge");
    const onReplace = async () => {
      if (await askConfirm(`Replace all ${state.entries.length} current records with the imported ones? This cannot be undone.`, { title: "Replace everything?", confirmLabel: "Replace", danger: true })) done("replace");
    };
    const onCancel = () => done(null);
    const onBackdrop = (ev) => { if (ev.target === modal) done(null); }; // tap outside the box = Cancel
    btnMerge.addEventListener("click", onMerge);
    modal.addEventListener("click", onBackdrop);
    btnReplace.addEventListener("click", onReplace);
    btnCancel.addEventListener("click", onCancel);

    modal.classList.add("active");
    modal.setAttribute("aria-hidden", "false");
  });
}

function importFromCSV(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async function (evt) {
    const rows = parseCSV(String(evt.target.result || ""));
    if (rows.length < 2) {
      showAlert("Invalid CSV format. Please export a CSV from LedgerFlow first.", "Can't import");
      return;
    }

    // Map columns by header name. v2 files have a "Kind" column; older v1 files have
    // "Flow Type" + "Status" and are converted with Ledger.migrateV1.
    const header = rows[0].map(h => h.trim().toLowerCase());
    const col = (...names) => header.findIndex(h => names.includes(h));
    const idx = {
      id: col("id"),
      kind: col("kind"),
      person: col("person", "person name", "name", "borrower"),
      category: col("category"),
      flow: col("flow type", "flow", "type"),
      amount: col("amount"),
      status: col("status"),
      date: col("date"),
      due: col("duedate", "due date", "due"),
      tags: col("tags"),
      note: col("note", "notes/description", "description", "notes")
    };
    if (idx.amount === -1 || (idx.kind === -1 && idx.flow === -1)) {
      showAlert("This CSV doesn't look like a LedgerFlow export (needs Amount and Kind columns).", "Can't import");
      return;
    }

    const unquote = (v) => String(v === undefined ? "" : v).trim().replace(/^'(?=[=+\-@])/, "");
    const get = (r, i) => (i === -1 ? "" : unquote(r[i]));
    const nowIso = new Date().toISOString();

    const imported = [];
    let skipped = 0;

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const amount = Number(get(r, idx.amount));
      const date = get(r, idx.date) || todayLocalISO();
      const person = get(r, idx.person);
      const tags = get(r, idx.tags).split("|").map(t => t.trim()).filter(Boolean);
      const note = get(r, idx.note);
      const rawId = get(r, idx.id);
      const id = /^[\w-]{1,64}$/.test(rawId) ? rawId : uniqueTxId(i);

      if (!isFinite(amount) || amount <= 0 || !isValidISODate(date)) { skipped++; continue; }

      if (idx.kind !== -1) {
        // v2 row
        const kind = get(r, idx.kind).toLowerCase();
        if (!Ledger.ENTRY_KINDS.includes(kind) || (kind !== "expense" && !person)) { skipped++; continue; }
        const due = get(r, idx.due);
        const cat = get(r, idx.category);
        imported.push({
          id, kind,
          person: kind === "expense" ? null : person,
          category: kind === "expense" ? (Ledger.EXPENSE_CATEGORIES.includes(cat) ? cat : "Other") : null,
          amount, date,
          dueDate: isValidISODate(due) ? due : null,
          note, tags, splitId: null,
          createdAt: nowIso,
          audit: [{ time: nowIso, text: "Record imported from CSV backup." }]
        });
      } else {
        // v1 row: convert (a "paid" row also yields its settlement entry)
        const type = get(r, idx.flow).toLowerCase();
        const status = get(r, idx.status).toLowerCase() || "pending";
        if (!person || !Ledger.LENDING_KINDS.includes(type) || (type !== "lent" && type !== "borrowed")) { skipped++; continue; }
        imported.push(...Ledger.migrateV1([{ id, name: person, type, amount, date, status, description: note, tags }]));
      }
    }

    if (imported.length === 0) {
      showAlert("No valid entries could be parsed from the CSV file.", "Can't import");
      return;
    }

    const mode = await chooseImportMode(imported.length, skipped);
    if (!mode) return;

    let added = imported.length;
    if (mode === "merge") {
      const existing = new Set(state.entries.map(t => t.id));
      const fresh = imported.filter(t => !existing.has(t.id));
      added = fresh.length;
      state.entries = [...state.entries, ...fresh];
    } else {
      state.entries = imported;
    }

    state.logActivity(`Imported ${added} entries from CSV (${mode}).`, "📤");
    state.save();
    renderApp();
  };
  reader.readAsText(file);
  el.csvFileInput.value = "";
}

// ==========================================================================
// People tab, person sheet and entry helpers
// ==========================================================================
function formatDateShort(iso) {
  const d = new Date(iso + "T00:00:00");
  if (isNaN(d)) return String(iso || "");
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function describeEntry(e) {
  const amt = formatCurrency(e.amount);
  switch (e.kind) {
    case "lent": return `Lent ${amt} to ${e.person}.`;
    case "borrowed": return `Borrowed ${amt} from ${e.person}.`;
    case "received": return `${e.person} paid you back ${amt}.`;
    case "repaid": return `You paid ${e.person} back ${amt}.`;
    default: return `Spent ${amt}.`;
  }
}

// Builds a v2 entry and adds it to state. Callers log the activity, save and re-render.
function addEntry({ kind, person = null, amount, date, dueDate = null, note = "", tags = [], category = null, splitId = null, auditText = "Entry created." }) {
  const now = new Date().toISOString();
  const entry = {
    id: Ledger.newId("e"),
    kind,
    person: person ? String(person).trim() : null,
    category,
    amount: Number(amount) || 0,
    date: date || todayLocalISO(),
    dueDate: dueDate || null,
    note: note || "",
    tags,
    splitId,
    createdAt: now,
    audit: [{ time: now, text: auditText }]
  };
  state.entries.push(entry);
  return entry;
}

const fmtPaise = (paise) => formatCurrency(Ledger.fromPaise(Math.abs(paise)));

// ---- People list ----
function renderPeople() {
  const list = el.peopleList;
  if (!list) return;
  list.innerHTML = "";

  const people = Ledger.computeBalances(state.entries, todayLocalISO());
  if (people.length === 0) {
    list.innerHTML = `<div class="people-empty">No one yet. Tap <strong>Quick Entry</strong> to record your first loan.</div>`;
    return;
  }

  people.forEach(p => {
    const dir = p.balance > 0 ? "owes-you" : p.balance < 0 ? "you-owe" : "settled";
    const chip = p.balance > 0 ? `Owes you ${formatCurrency(p.balance)}`
      : p.balance < 0 ? `You owe ${formatCurrency(-p.balance)}`
      : "Settled";
    const card = document.createElement("button");
    card.type = "button";
    card.className = "person-card" + (p.balance === 0 ? " settled" : "");
    card.innerHTML = `
      <span class="person-avatar">${escapeHTML(p.name.charAt(0).toUpperCase())}</span>
      <span class="person-main">
        <span class="person-name">${escapeHTML(p.name)}</span>
        <span class="person-meta">${p.entryCount} ${p.entryCount === 1 ? "entry" : "entries"} · last ${escapeHTML(formatDateShort(p.lastDate))}${p.overdue ? ' · <b class="text-rose">Overdue</b>' : ""}</span>
      </span>
      <span class="person-chip ${dir}">${escapeHTML(chip)}</span>
    `;
    card.addEventListener("click", () => openPersonSheet(p.key));
    list.appendChild(card);
  });
}

// ---- Person sheet ----
let psKind = null; // which action form is open: received | repaid | lent | borrowed
const PS_TITLES = {
  received: "They paid me back",
  repaid: "I paid them back",
  lent: "Lent them more",
  borrowed: "Borrowed more from them"
};

function getSheetPerson() {
  if (!state.personSheetKey) return null;
  return Ledger.computeBalances(state.entries, todayLocalISO()).find(p => p.key === state.personSheetKey) || null;
}

function openPersonSheet(key) {
  state.personSheetKey = key;
  closePsForm();
  renderPersonSheet();
  el.psOverlay.classList.add("active");
  el.psOverlay.setAttribute("aria-hidden", "false");
}

function closePersonSheet() {
  state.personSheetKey = null;
  closePsForm();
  el.psOverlay.classList.remove("active");
  el.psOverlay.setAttribute("aria-hidden", "true");
}

function renderPersonSheet() {
  if (!state.personSheetKey) return;
  const p = getSheetPerson();
  if (!p) { closePersonSheet(); return; }

  el.psName.textContent = p.name;

  const dir = p.balance > 0 ? "owes-you" : p.balance < 0 ? "you-owe" : "settled";
  el.psBalance.className = "ps-balance " + dir;
  el.psBalance.textContent = p.balance > 0 ? `${p.name} owes you ${formatCurrency(p.balance)}`
    : p.balance < 0 ? `You owe ${p.name} ${formatCurrency(-p.balance)}`
    : "All settled";

  const bits = [];
  if (p.overdue) bits.push('<span class="text-rose">Overdue</span>');
  if (p.nextDue) bits.push(`Next due ${escapeHTML(formatDateShort(p.nextDue))}`);
  bits.push(`${p.entryCount} ${p.entryCount === 1 ? "entry" : "entries"}`);
  el.psSub.innerHTML = bits.join(" · ");

  el.btnPsSettle.style.display = p.balance === 0 ? "none" : "";
  el.btnPsSettle.textContent = p.balance > 0
    ? `Settle up · they paid ${formatCurrency(p.balance)}`
    : `Settle up · I paid ${formatCurrency(-p.balance)}`;

  // Timeline, newest first, with the running balance after each entry
  el.psTimeline.innerHTML = "";
  Ledger.personTimeline(state.entries, p.name).forEach(({ entry: e, balanceAfter }) => {
    const cls = KIND_COLOR_CLASS[e.kind] || "";
    const after = balanceAfter > 0 ? `owes you ${formatCurrency(balanceAfter)}`
      : balanceAfter < 0 ? `you owe ${formatCurrency(-balanceAfter)}`
      : "settled";
    const row = document.createElement("div");
    row.className = "ps-row";
    row.innerHTML = `
      <div class="ps-row-main">
        <span class="ps-row-kind ${cls}">${escapeHTML(Ledger.KIND_LABELS[e.kind])} ${KIND_ARROWS[e.kind] || ""}</span>
        ${e.note ? `<span class="ps-row-note">${escapeHTML(e.note)}</span>` : ""}
        <span class="ps-row-date">${escapeHTML(formatDateShort(e.date))}${e.dueDate ? " · due " + escapeHTML(formatDateShort(e.dueDate)) : ""}</span>
      </div>
      <div class="ps-row-amt">
        <span class="${cls}">${formatCurrency(e.amount)}</span>
        <span class="ps-row-bal">${escapeHTML(after)}</span>
      </div>
      <div class="ps-row-actions">
        <button type="button" class="ps-edit" aria-label="Edit entry"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></button>
        <button type="button" class="ps-del" aria-label="Delete entry"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>
      </div>
    `;
    row.querySelector(".ps-edit").addEventListener("click", () => openDetailDrawer(e.id));
    row.querySelector(".ps-del").addEventListener("click", async () => {
      if (await askConfirm(deleteEntryPrompt(e, `Delete this ${Ledger.KIND_LABELS[e.kind].toLowerCase()} entry of ${formatCurrency(e.amount)}?`), { title: "Delete entry?", confirmLabel: "Delete", danger: true })) {
        state.selectedTransactionId = e.id;
        deleteSelectedRecord();
      }
    });
    el.psTimeline.appendChild(row);
  });

  if (psKind) {
    updatePsPresets(p);
    updatePsHint();
  }
}

function openPsForm(kind) {
  const p = getSheetPerson();
  if (!p) return;
  psKind = kind;
  el.psForm.classList.add("open");
  el.psFormTitle.textContent = PS_TITLES[kind];
  const isLoan = kind === "lent" || kind === "borrowed";
  el.psDueGroup.style.display = isLoan ? "" : "none";
  el.psAmount.value = "";
  el.psDate.value = todayLocalISO();
  el.psDue.value = "";
  el.psNote.value = "";
  el.psActions.querySelectorAll("button").forEach(b => b.classList.toggle("active-kind", b.dataset.psKind === kind));
  updatePsPresets(p);
  updatePsHint();
  el.psAmount.focus();
}

function closePsForm() {
  psKind = null;
  if (el.psForm) el.psForm.classList.remove("open");
  if (el.psActions) el.psActions.querySelectorAll("button").forEach(b => b.classList.remove("active-kind"));
}

function updatePsPresets(p) {
  el.psPresets.innerHTML = "";
  if (!p || !psKind) return;
  let base = 0;
  if (psKind === "received" && p.balance > 0) base = p.balance;
  if (psKind === "repaid" && p.balance < 0) base = -p.balance;
  if (base <= 0) return;

  const half = Ledger.fromPaise(Math.floor(Ledger.toPaise(base) / 2));
  [[`Full ${formatCurrency(base)}`, base], [`Half ${formatCurrency(half)}`, half]].forEach(([label, value]) => {
    if (value <= 0) return;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ps-preset";
    b.textContent = label;
    b.addEventListener("click", () => {
      el.psAmount.value = value.toFixed(2);
      updatePsHint();
    });
    el.psPresets.appendChild(b);
  });
}

// Balance in paise (positive = they owe me) after applying this action.
function psAfterBalance(p, kind, amount) {
  const delta = Ledger.toPaise(amount) * ((kind === "lent" || kind === "repaid") ? 1 : -1);
  return Ledger.toPaise(p.balance) + delta;
}

function updatePsHint() {
  const p = getSheetPerson();
  const amount = Number(el.psAmount.value);
  if (!p || !psKind || !(amount > 0)) {
    el.psHint.textContent = "";
    el.psHint.className = "ps-hint";
    return;
  }
  const cur = Ledger.toPaise(p.balance);
  const after = psAfterBalance(p, psKind, amount);
  let text = after > 0 ? `After this: ${p.name} owes you ${fmtPaise(after)}`
    : after < 0 ? `After this: you owe ${p.name} ${fmtPaise(after)}`
    : "After this: all settled";
  const flips = (cur > 0 && after < 0) || (cur < 0 && after > 0);
  if (flips) {
    text = `That's more than ${cur > 0 ? p.name + " owes you" : "you owe " + p.name}. ` + text;
  }
  el.psHint.textContent = text;
  el.psHint.className = "ps-hint" + (flips ? " warn" : "");
}

function submitPsForm(ev) {
  ev.preventDefault();
  const p = getSheetPerson();
  const amount = Number(el.psAmount.value);
  if (!p || !psKind || !(amount > 0)) return;

  const kind = psKind;
  const isLoan = kind === "lent" || kind === "borrowed";
  const after = psAfterBalance(p, kind, amount);
  const entry = addEntry({
    kind, person: p.name, amount,
    date: el.psDate.value || todayLocalISO(),
    dueDate: isLoan ? (el.psDue.value || null) : null,
    note: el.psNote.value.trim(),
    auditText: "Recorded from the person sheet."
  });

  state.logActivity(describeEntry(entry), isLoan ? "💰" : "🤝");
  if (after === 0 && !isLoan) triggerConfetti();
  closePsForm();
  state.save();
  renderApp();
}

async function settleUpSelected() {
  const p = getSheetPerson();
  if (!p || p.balance === 0) return;
  const owedToMe = p.balance > 0;
  const amount = Math.abs(p.balance);
  const msg = owedToMe
    ? `Record that ${p.name} paid you ${formatCurrency(amount)}?`
    : `Record that you paid ${p.name} ${formatCurrency(amount)}?`;
  if (!(await askConfirm(msg, { title: "Settle up?", confirmLabel: owedToMe ? "They paid me" : "I paid" }))) return;

  const entry = addEntry({
    kind: owedToMe ? "received" : "repaid",
    person: p.name, amount, date: todayLocalISO(),
    note: "Settled up", auditText: "Settled up in one tap."
  });
  state.logActivity(describeEntry(entry), "🤝");
  triggerConfetti();
  closePsForm();
  state.save();
  renderApp();
}

function bindPersonSheet() {
  el.btnClosePersonSheet.addEventListener("click", closePersonSheet);
  el.psOverlay.addEventListener("click", (e) => {
    if (e.target === el.psOverlay) closePersonSheet();
  });
  el.psActions.querySelectorAll("button").forEach(b => {
    b.addEventListener("click", () => openPsForm(b.dataset.psKind));
  });
  el.btnPsSettle.addEventListener("click", settleUpSelected);
  el.btnPsCancel.addEventListener("click", closePsForm);
  el.psForm.addEventListener("submit", submitPsForm);
  el.psAmount.addEventListener("input", updatePsHint);
}

// ==========================================================================
// Spends tab (own expenses; fully separate from lending)
// ==========================================================================
const spendsView = { view: "overview", category: null, mode: "month", year: new Date().getFullYear(), month: new Date().getMonth(), highlight: null };
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
let exCategory = "Other";
let exEditingId = null;

function expenseEntries() {
  return state.entries.filter(Ledger.isExpense);
}

function spendsAtCurrentPeriod() {
  const now = new Date();
  return spendsView.mode === "year"
    ? spendsView.year >= now.getFullYear()
    : (spendsView.year > now.getFullYear() || (spendsView.year === now.getFullYear() && spendsView.month >= now.getMonth()));
}

function shiftSpendsPeriod(dir) {
  if (spendsView.mode === "year") {
    spendsView.year += dir;
  } else {
    let m = spendsView.month + dir, y = spendsView.year;
    if (m < 0) { m = 11; y--; }
    if (m > 11) { m = 0; y++; }
    spendsView.month = m;
    spendsView.year = y;
  }
  spendsView.highlight = null;
  renderSpends();
}

function setSpendsView(view) {
  spendsView.view = view;
  if (view === "overview") spendsView.category = null; // the category filter only exists in the Categories view
  spendsView.highlight = null;
  renderSpends();
}

function setSpendsMode(mode) {
  spendsView.mode = mode;
  spendsView.highlight = null;
  renderSpends();
}

function renderSpends() {
  if (!el.spBars) return;
  const all = expenseEntries();
  const isMonth = spendsView.mode === "month";
  const { year, month } = spendsView;

  el.spModeMonth.classList.toggle("active", isMonth);
  el.spModeYear.classList.toggle("active", !isMonth);
  el.spNext.disabled = spendsAtCurrentPeriod();
  el.spPeriod.textContent = isMonth ? `${MONTH_NAMES[month]} ${year}` : String(year);

  let data, prevTotal, prevLabel, barValues, barLabels, labelEvery, barTarget = 0, overIndex = [];
  if (isMonth) {
    data = Ledger.monthlySpend(all, year, month);
    const pm = month === 0 ? 11 : month - 1, py = month === 0 ? year - 1 : year;
    prevTotal = Ledger.monthlySpend(all, py, pm).total;
    prevLabel = "last month";
    const series = Ledger.monthSeries(all, year, month, state.settings.budget);
    barValues = series.byDay;
    barLabels = data.byDay.map((_, i) => String(i + 1));
    labelEvery = 5;
    barTarget = series.target;
    overIndex = series.overIndex;
    el.spBarsTitle.textContent = "Daily spending";
  } else {
    data = Ledger.yearlySpend(all, year);
    prevTotal = Ledger.yearlySpend(all, year - 1).total;
    prevLabel = "last year";
    barValues = data.byMonth;
    barLabels = MONTH_NAMES.map(m => m.charAt(0));
    labelEvery = 1;
    // an average month (daily × 30.4) is the reference; months above it are marked
    barTarget = Math.round((Number((state.settings.budget || {}).daily) || 0) * 30.4);
    overIndex = [];
    if (barTarget > 0) data.byMonth.forEach((v, i) => { if (v > barTarget) overIndex.push(i); });
    el.spBarsTitle.textContent = "Monthly spending";
  }

  el.spTotal.textContent = formatCurrency(data.total);
  if (prevTotal > 0) {
    const pct = Math.round(((data.total - prevTotal) / prevTotal) * 100);
    el.spCompare.textContent = pct === 0 ? `Same as ${prevLabel}` : `${Math.abs(pct)}% ${pct > 0 ? "more" : "less"} than ${prevLabel} (${formatCurrency(prevTotal)})`;
  } else {
    el.spCompare.textContent = data.total > 0 ? `Nothing recorded ${prevLabel}` : "No spends yet. Tap Add Spend to start.";
  }

  // Bars (tap a bar to read its value)
  const refLine = barTarget > 0 ? { value: barTarget, label: isMonth ? `₹${barTarget}/day` : `≈ ₹${barTarget}/month` } : null;
  el.spBars.innerHTML = Charts.barChart(barValues, barLabels, { labelEvery, highlight: spendsView.highlight, title: el.spBarsTitle.textContent, refLine, overIndex });
  const hi = spendsView.highlight;
  if (hi !== null && barValues[hi] !== undefined) {
    const name = isMonth ? `${hi + 1} ${MONTH_NAMES[month]}` : `${MONTH_NAMES[hi]} ${year}`;
    let txt = `${name}: ${formatCurrency(barValues[hi])}`;
    if (barTarget > 0) {
      const diff = Math.round((barValues[hi] - barTarget) * 100) / 100;
      txt += diff > 0 ? ` · ${formatCurrency(diff)} over target` : ` · ${formatCurrency(-diff)} under target`;
    }
    el.spReadout.textContent = txt;
  } else {
    el.spReadout.textContent = "Tap a bar to see its amount";
  }

  // View switch: Overview (bars + target line) | Categories (donut + ranked rows + drill-down)
  const catView = spendsView.view === "categories";
  el.spViewOverview.classList.toggle("active", !catView);
  el.spViewCategories.classList.toggle("active", catView);
  el.spViewOverview.setAttribute("aria-pressed", String(!catView));
  el.spViewCategories.setAttribute("aria-pressed", String(catView));
  el.spBarsPanel.style.display = catView ? "none" : "";
  el.spCatPanel.style.display = catView ? "" : "none";

  // Categories view: donut + ranked rows (amount, share, daily average); tap a row to drill down
  const rank = Ledger.categoryBreakdown(all, year, isMonth ? month : null, todayLocalISO());
  const activeIdx = rank.findIndex(c => c.category === spendsView.category);
  const d = Charts.donut(rank.map(c => ({ label: c.category, amount: c.amount })), { active: activeIdx >= 0 ? activeIdx : null });
  el.spDonut.innerHTML = d.svg;
  el.spCatRows.innerHTML = "";
  el.spCatHint.style.display = rank.length ? "" : "none";
  if (rank.length === 0) {
    el.spCatRows.innerHTML = `<div class="sp-empty">Nothing to show for this ${isMonth ? "month" : "year"}.</div>`;
  }
  rank.forEach((c, i) => {
    const row = document.createElement("button");
    row.type = "button";
    const on = c.category === spendsView.category;
    row.className = "cat-row" + (on ? " on" : "");
    row.setAttribute("data-cat", c.category);
    row.setAttribute("aria-pressed", String(on));
    row.innerHTML = `<span class="cat-top"><span class="sp-dot" style="background:${d.colors[i]}"></span>
      <span class="cat-name">${escapeHTML(c.category)}</span><span class="cat-amt">${formatCurrency(c.amount)}</span></span>
      <span class="cat-bar"><i style="width:${Math.max(2, c.share)}%;background:${d.colors[i]}"></i></span>
      <span class="cat-meta">${c.share}% of spend · ${formatCurrency(c.dailyAvg)}/day · ${c.count} ${c.count === 1 ? "spend" : "spends"}</span>`;
    el.spCatRows.appendChild(row);
  });

  renderBudget();

  // Expense list, grouped by day, newest first. Month view: all spends. Categories view with a
  // category picked: that category's spends for the month (or year).
  const filterCat = catView ? spendsView.category : null;
  el.spListPanel.style.display = (isMonth || filterCat) ? "" : "none";
  el.spListTitle.textContent = filterCat ? "Spends in" : "Expenses";
  el.spFilterChip.hidden = !filterCat;
  if (filterCat) el.spFilterChip.textContent = filterCat + " ×";
  el.spFilterChip.setAttribute("aria-label", filterCat ? `Clear filter: ${filterCat}` : "");
  el.spList.innerHTML = "";
  if (isMonth || filterCat) {
    const rows = Ledger.expensesFor(all, year, isMonth ? month : null, filterCat);
    if (rows.length === 0) {
      el.spList.innerHTML = `<div class="sp-empty">No spends ${filterCat ? "in " + escapeHTML(filterCat) + " " : ""}this ${isMonth ? "month" : "year"}.</div>`;
    }
    let lastDate = null;
    rows.forEach(e => {
      if (e.date !== lastDate) {
        const hd = document.createElement("div");
        hd.className = "sp-day";
        hd.textContent = formatDateShort(e.date);
        el.spList.appendChild(hd);
        lastDate = e.date;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sp-row";
      btn.innerHTML = `<span class="sp-row-main"><span class="sp-row-cat">${escapeHTML(e.category || "Other")}</span>${e.note ? `<span class="sp-row-note">${escapeHTML(e.note)}</span>` : ""}</span>
        <span class="sp-row-amt">${formatCurrency(e.amount)}</span>`;
      btn.addEventListener("click", () => openExpenseSheet(e.id));
      el.spList.appendChild(btn);
    });
  }
}

const leftOrOver = (n) => (n >= 0 ? `${formatCurrency(n)} left` : `${formatCurrency(-n)} over`);

// "Today" panel: always about the real today (independent of the month being viewed)
function renderBudget() {
  const b = Ledger.dailyBudgetStatus(state.entries, todayLocalISO(), state.settings.budget);
  el.btnBudgetEdit.textContent = b.limit > 0 ? "Edit" : "Set budget";
  el.spBudget.innerHTML = "";
  if (b.limit <= 0) {
    el.spBudget.innerHTML = `<div class="bd-note">No daily budget yet. Set one to see how much you can still spend today, per category.</div>`;
    return;
  }
  const head = document.createElement("div");
  head.className = "td-head td-" + b.level;
  head.innerHTML = `<div class="td-big">${b.remaining >= 0 ? formatCurrency(b.remaining) : formatCurrency(-b.remaining)}</div>
    <div class="td-sub">${b.remaining >= 0 ? "left today" : "over today"} · spent ${formatCurrency(b.spent)} of ${formatCurrency(b.limit)}</div>
    ${Charts.progressBar(b.pct)}`;
  el.spBudget.appendChild(head);
  const row = (label, spent, cap, pct, level) => {
    const div = document.createElement("div");
    div.className = "bd-item td-row td-" + level;
    div.innerHTML = `<div class="bd-item-head"><b>${escapeHTML(label)}</b>
      <span>${formatCurrency(spent)} of ${formatCurrency(cap)} · <em>${leftOrOver(cap - spent)}</em></span></div>${Charts.progressBar(pct)}`;
    el.spBudget.appendChild(div);
  };
  b.categories.forEach(c => row(c.category, c.spent, c.cap, c.pct, c.level));
  if (b.categories.length && (b.unallocatedCap > 0 || b.unallocatedSpent > 0)) {
    const pct = b.unallocatedCap > 0 ? Math.round((b.unallocatedSpent / b.unallocatedCap) * 1000) / 10 : 100;
    row("Everything else", b.unallocatedSpent, b.unallocatedCap, pct, pct >= 100 ? "over" : pct >= 80 ? "near" : "ok");
  }
}

// Live hint under the category chips: what this spend does to today's budget
function updateExpenseHint() {
  const hint = el.exBudgetHint;
  const bud = state.settings.budget || Ledger.emptyBudget();
  const date = el.exDate.value;
  if (!(bud.daily > 0) || date !== todayLocalISO()) { hint.hidden = true; return; }
  // when editing, leave this entry out so it isn't counted twice
  const others = exEditingId ? state.entries.filter(x => x.id !== exEditingId) : state.entries;
  const b = Ledger.dailyBudgetStatus(others, date, bud);
  const amt = Number(el.exAmount.value) > 0 ? Number(el.exAmount.value) : 0;
  const share = splitPreviewMyShare(amt);
  const cat = b.categories.find(c => c.category === exCategory);
  let text, cls = "ok";
  if (cat) {
    text = `${exCategory}: ${leftOrOver(cat.remaining)} today (of ${formatCurrency(cat.cap)})`;
    if (share > 0) {
      const after = Math.round((cat.remaining - share) * 100) / 100;
      text += ` → ${leftOrOver(after)} after this`;
      cls = after < 0 ? "over" : after < cat.cap * 0.2 ? "near" : "ok";
    } else cls = cat.level;
  } else {
    const after = Math.round((b.remaining - share) * 100) / 100;
    text = `Today: ${leftOrOver(b.remaining)}` + (share > 0 ? ` → ${leftOrOver(after)} after this` : "");
    cls = after < 0 ? "over" : after < b.limit * 0.2 ? "near" : "ok";
  }
  hint.textContent = text;
  hint.className = "ex-budget-hint " + cls;
  hint.hidden = false;
}

// ---- In-app dialogs (replace window.confirm / window.alert, which look foreign inside the APK) ----
// askConfirm(message, {title, confirmLabel, danger}) → Promise<boolean>; showAlert(message, title) → Promise<void>.
// Back, Escape and a tap outside the sheet all count as Cancel.
let dialogResolve = null;

function openDialog({ title, message, confirmLabel, cancelLabel, danger, alertOnly }) {
  if (dialogResolve) closeDialog(false);           // never stack two: the older one is cancelled
  el.dlgTitle.textContent = title;
  el.dlgMessage.textContent = message;             // textContent: user text can't inject markup
  el.dlgOk.textContent = confirmLabel;
  el.dlgCancel.textContent = cancelLabel || "Cancel";
  el.dlgCancel.style.display = alertOnly ? "none" : "";
  el.dlgOk.className = "btn btn-primary" + (danger ? " btn-danger-solid" : "");
  el.dlgOverlay.classList.add("active");
  el.dlgOverlay.setAttribute("aria-hidden", "false");
  // focus the safe choice: Cancel for destructive confirms, OK otherwise
  (danger && !alertOnly ? el.dlgCancel : el.dlgOk).focus();
  return new Promise(resolve => { dialogResolve = resolve; });
}

function closeDialog(result) {
  el.dlgOverlay.classList.remove("active");
  el.dlgOverlay.setAttribute("aria-hidden", "true");
  const resolve = dialogResolve;
  dialogResolve = null;
  if (resolve) resolve(result);
}

function askConfirm(message, opts = {}) {
  return openDialog({
    title: opts.title || "Are you sure?", message,
    confirmLabel: opts.confirmLabel || "Confirm", cancelLabel: opts.cancelLabel, danger: !!opts.danger
  });
}

function showAlert(message, title = "Heads up") {
  return openDialog({ title, message, confirmLabel: "OK", alertOnly: true }).then(() => undefined);
}

function bindDialog() {
  el.dlgOk.addEventListener("click", () => closeDialog(true));
  el.dlgCancel.addEventListener("click", () => closeDialog(false));
  el.dlgOverlay.addEventListener("click", (ev) => { if (ev.target === el.dlgOverlay) closeDialog(false); });
}

let toastTimer = null;
function showToast(msg, level, ms = 4000) {
  el.toast.textContent = msg;
  el.toast.className = "toast show" + (level ? " " + level : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.classList.remove("show"); }, ms);
}

// Highest threshold level reached: 0 = fine, 1 = 80%+, 2 = 100%+
const budgetLevel = (pct) => (pct >= 100 ? 2 : pct >= 80 ? 1 : 0);

// Snapshot of today's budget lines (overall + allocated categories), as {name: pct}.
// Spends dated on another day can't change today's budget, so they snapshot as empty.
function budgetSnapshot(date) {
  if (date !== todayLocalISO()) return {};
  const b = Ledger.dailyBudgetStatus(state.entries, date, state.settings.budget);
  const out = {};
  if (b.limit > 0) out.Today = b.pct;
  b.categories.forEach(c => { out[c.category] = c.pct; });
  return out;
}

// Highest level already toasted per budget line today, so 80% / 100% each show at most once a day
const budgetToasted = { day: null, levels: {} };

// Toast when a save pushes any budget line over 80% or 100% (only when the level goes up)
function notifyBudgetCrossing(before, after) {
  let worst = null;
  Object.keys(after).forEach(name => {
    const lv = budgetLevel(after[name]);
    if (lv > budgetLevel(before[name] || 0) && (!worst || lv > worst.lv)) worst = { name, lv, pct: after[name] };
  });
  if (!worst) return;
  const day = todayLocalISO();
  if (budgetToasted.day !== day) { budgetToasted.day = day; budgetToasted.levels = {}; }
  if ((budgetToasted.levels[worst.name] || 0) >= worst.lv) return;
  budgetToasted.levels[worst.name] = worst.lv;
  const label = worst.name === "Today" ? "today's budget" : `today's ${worst.name} budget`;
  showToast(worst.lv === 2 ? `Over ${label} (${Math.round(worst.pct)}%)` : `You have used ${Math.round(worst.pct)}% of ${label}`, worst.lv === 2 ? "over" : "warn");
}

// ---- Daily budget sheet: one daily total, optionally split across categories in ₹ or % ----
let bdMode = "amount";
const bdNum = (v) => { const n = Number(v); return isFinite(n) && n > 0 ? n : 0; };
const bdRound = (n, dp) => Math.round(n * 10 ** dp) / 10 ** dp;

let bdRows = []; // [{ cat, input, eq }] for the rows currently in the sheet

function bdInputs() {
  return bdRows.map(r => r.input);
}

// What the user typed, as {category: number} in the current mode
function bdTyped() {
  const out = {};
  bdInputs().forEach(i => { const v = bdNum(i.value); if (v > 0) out[i.dataset.cat] = v; });
  return out;
}

function bdResult() {
  return Ledger.normalizeAllocations(bdNum(el.bdDaily.value), bdTyped(), bdMode);
}

function renderBudgetCats(values) {
  el.bdCats.innerHTML = "";
  bdRows = [];
  Ledger.EXPENSE_CATEGORIES.forEach(c => {
    const row = document.createElement("label");
    row.className = "bd-cat-row";
    const name = document.createElement("span");
    name.className = "bd-cat-name";
    name.textContent = c;
    const wrap = document.createElement("span");
    wrap.className = "bd-input-wrap";
    const unit = document.createElement("span");
    unit.className = "bd-unit";
    unit.textContent = bdMode === "percent" ? "%" : "₹";
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.step = bdMode === "percent" ? "0.1" : "1";
    input.inputMode = "decimal";
    input.className = "form-input";
    input.placeholder = "—";
    input.dataset.cat = c;
    input.setAttribute("aria-label", `${c} ${bdMode === "percent" ? "percent" : "rupees"} per day`);
    input.value = values[c] > 0 ? values[c] : "";
    input.addEventListener("input", updateBudgetMeter);
    const eq = document.createElement("span");
    eq.className = "bd-eq";
    if (bdMode === "percent") { wrap.appendChild(input); wrap.appendChild(unit); }
    else { wrap.appendChild(unit); wrap.appendChild(input); }
    row.appendChild(name);
    row.appendChild(eq);
    row.appendChild(wrap);
    el.bdCats.appendChild(row);
    bdRows.push({ cat: c, input, eq });
  });
}

// Live check: allocated vs daily total. Save is blocked while categories add up to more than the day.
function updateBudgetMeter() {
  const daily = bdNum(el.bdDaily.value);
  const r = bdResult();
  const pct = daily > 0 ? Math.min(100, (r.allocated / daily) * 100) : (r.allocated > 0 ? 100 : 0);
  el.bdMeterFill.style.width = pct + "%";
  el.bdMeterFill.className = "bd-meter-fill" + (r.over > 0 || (daily === 0 && r.allocated > 0) ? " over" : "");
  let msg, cls = "bd-remaining";
  if (r.error) { msg = r.error; cls += " error"; }
  else if (daily === 0) msg = "No daily budget. Set one above to split it.";
  else if (r.allocated === 0) msg = `${formatCurrency(daily)} a day, shared by all categories.`;
  else if (r.unallocated > 0) msg = `${formatCurrency(r.allocated)} allocated · ${formatCurrency(r.unallocated)} unallocated (any category can use it)`;
  else msg = `All ${formatCurrency(daily)} allocated.`;
  el.bdRemaining.textContent = msg;
  el.bdRemaining.className = cls;
  el.btnBdSave.disabled = !!r.error;
  // in % mode show the rupee value next to each row
  bdRows.forEach(({ cat, eq }) => {
    eq.textContent = bdMode === "percent" && r.allocations[cat] ? "= " + formatCurrency(r.allocations[cat]) : "";
  });
}

function setBudgetMode(mode) {
  if (mode === bdMode) return;
  const daily = bdNum(el.bdDaily.value);
  const typed = bdTyped();
  const values = {};
  if (mode === "percent") {
    // ₹ → % of the daily total
    Object.entries(typed).forEach(([c, v]) => { values[c] = daily > 0 ? bdRound((v / daily) * 100, 1) : 0; });
  } else {
    Object.assign(values, Ledger.normalizeAllocations(daily, typed, "percent").allocations);
  }
  bdMode = mode;
  el.bdModeAmount.classList.toggle("active", mode === "amount");
  el.bdModePercent.classList.toggle("active", mode === "percent");
  el.bdModeAmount.setAttribute("aria-pressed", String(mode === "amount"));
  el.bdModePercent.setAttribute("aria-pressed", String(mode === "percent"));
  renderBudgetCats(values);
  updateBudgetMeter();
}

// Spread the daily total evenly over the categories that have a value (or over all of them)
function splitBudgetEvenly() {
  const daily = bdNum(el.bdDaily.value);
  if (daily <= 0) { el.bdDaily.focus(); updateBudgetMeter(); return; }
  const typed = Object.keys(bdTyped());
  const cats = typed.length ? typed : Ledger.EXPENSE_CATEGORIES.slice();
  const values = {};
  if (bdMode === "percent") {
    const each = Math.floor((1000 / cats.length)) / 10;           // one decimal, rounded down
    cats.forEach(c => { values[c] = each; });
    values[cats[0]] = bdRound(100 - each * (cats.length - 1), 1); // first takes the rounding rest
  } else {
    const each = Math.floor(daily / cats.length);
    cats.forEach(c => { values[c] = each; });
    values[cats[0]] = bdRound(daily - each * (cats.length - 1), 2);
  }
  renderBudgetCats(values);
  updateBudgetMeter();
}

function openBudgetSheet() {
  const bud = state.settings.budget || Ledger.emptyBudget();
  el.bdDaily.value = bud.daily > 0 ? bud.daily : "";
  bdMode = bud.allocMode === "percent" ? "percent" : "amount";
  el.bdModeAmount.classList.toggle("active", bdMode === "amount");
  el.bdModePercent.classList.toggle("active", bdMode === "percent");
  el.bdModeAmount.setAttribute("aria-pressed", String(bdMode === "amount"));
  el.bdModePercent.setAttribute("aria-pressed", String(bdMode === "percent"));
  const values = {};
  Object.entries(bud.allocations || {}).forEach(([c, v]) => {
    values[c] = bdMode === "percent" && bud.daily > 0 ? bdRound((v / bud.daily) * 100, 1) : v;
  });
  renderBudgetCats(values);
  updateBudgetMeter();
  el.bdOverlay.classList.add("active");
  el.bdOverlay.setAttribute("aria-hidden", "false");
}

function closeBudgetSheet() {
  el.bdOverlay.classList.remove("active");
  el.bdOverlay.setAttribute("aria-hidden", "true");
}

function submitBudgetForm(ev) {
  ev.preventDefault();
  const daily = bdNum(el.bdDaily.value);
  const r = bdResult();
  if (r.error && daily > 0) { updateBudgetMeter(); return; }
  state.settings.budget = {
    ...state.settings.budget,
    daily: bdRound(daily, 2),
    allocMode: bdMode,
    allocations: daily > 0 ? r.allocations : {}   // no daily budget → no category caps either
  };
  state.logActivity(daily > 0 ? `Daily budget set to ${formatCurrency(daily)}.` : "Daily budget removed.", "🎯");
  closeBudgetSheet();
  state.save();
  renderApp();
}

// ---- Split a bill (from the Add Spend sheet) ----
// paid: { personKey: true } = settled at the table, so no debt entry (key "me" = I paid the payer back)
// editingSplitId: set while an existing split is reopened for editing
const exSplit = { on: false, friends: [], payer: "me", mode: "equal", shares: {}, includeMe: true, paid: {}, editingSplitId: null };

function resetSplit() {
  exSplit.on = false;
  exSplit.friends = [];
  exSplit.payer = "me";
  exSplit.mode = "equal";
  exSplit.shares = {};
  exSplit.includeMe = true;
  exSplit.paid = {};
  exSplit.editingSplitId = null;
}

function splitRecord(id) {
  return id ? state.splits.find(s => s.id === id) || null : null;
}

// Options for Ledger.splitBill from the sheet's current state
function splitOpts(total, date, note) {
  const paid = {};
  Object.entries(exSplit.paid).forEach(([k, v]) => { if (v) paid[k] = true; });
  return {
    total, friends: exSplit.friends, includeMe: exSplit.includeMe, payer: exSplit.payer,
    mode: exSplit.mode, shares: exSplit.shares, description: note, category: exCategory, date, paid
  };
}

// Can this person's share be marked "paid at the table"? Only shares that would otherwise become a debt with me.
function splitCanMarkPaid(p) {
  if (exSplit.payer === "me") return p !== "me";
  return p === "me";
}

// Everyone who could be picked: people already in the ledger plus friends typed in here
// One-tap chips: the 6 people I dealt with most recently, plus anyone already picked
function splitCandidates() {
  const seen = new Set(), names = [];
  state.entries.filter(Ledger.isLending).slice().sort((a, b) => Ledger.compareEntries(b, a)).forEach(e => {
    const k = Ledger.personKey(e.person);
    if (k && !seen.has(k) && names.length < 6) { seen.add(k); names.push(e.person); }
  });
  exSplit.friends.forEach(f => { if (!seen.has(Ledger.personKey(f))) { seen.add(Ledger.personKey(f)); names.push(f); } });
  return names;
}

function splitPeople() {
  return (exSplit.includeMe ? ["me"] : []).concat(exSplit.friends);
}

// My share of the bill being split (what actually counts as my spending), or the full amount
function splitPreviewMyShare(total) {
  if (!exSplit.on) return total;
  if (!exSplit.includeMe) return 0;
  const res = Ledger.splitBill(splitOpts(total, el.exDate.value, ""));
  return res.error ? total : res.shares.me;
}

function updateSplitSummary() {
  updateExpenseHint();
  if (!exSplit.on) return;
  const total = Number(el.exAmount.value) || 0;
  const res = Ledger.splitBill(splitOpts(total, el.exDate.value, el.exNote.value));
  if (exSplit.mode === "custom") {
    const sum = splitPeople().reduce((a, p) => a + Ledger.toPaise(exSplit.shares[p]), 0);
    const rem = Ledger.toPaise(total) - sum;
    el.exSplitSummary.textContent = rem === 0 ? "Shares add up to the bill." : rem > 0 ? `${fmtPaise(rem)} still to assign` : `${fmtPaise(rem)} too much`;
    el.exSplitSummary.className = "ps-hint" + (rem === 0 ? "" : " warn");
  } else if (res.error) {
    el.exSplitSummary.textContent = exSplit.friends.length === 0 ? "Pick at least one friend." : "";
    el.exSplitSummary.className = "ps-hint";
  } else {
    el.exSplitSummary.textContent = splitSummaryText(res);
    el.exSplitSummary.className = "ps-hint";
  }
  if (exSplit.mode !== "custom") {
    splitRows.forEach(({ p, amountEl }) => {
      amountEl.textContent = res.error ? "—" : formatCurrency(res.shares[p] || 0);
    });
  }
}

// "You: ₹250 expense · Rahul, Asha owe you ₹250 each · Zoya paid"
function splitSummaryText(res) {
  const parts = [];
  if (res.shares.me > 0) parts.push(`You: ${formatCurrency(res.shares.me)} expense`);
  const debts = res.entries.filter(e => e.kind === "lent");
  if (debts.length) {
    const same = debts.every(d => d.amount === debts[0].amount);
    parts.push(same
      ? `${debts.map(d => d.person).join(", ")} ${debts.length > 1 ? "owe" : "owes"} you ${formatCurrency(debts[0].amount)}${debts.length > 1 ? " each" : ""}`
      : debts.map(d => `${d.person} owes you ${formatCurrency(d.amount)}`).join(" · "));
  }
  const borrowed = res.entries.find(e => e.kind === "borrowed");
  if (borrowed) parts.push(`you owe ${borrowed.person} ${formatCurrency(borrowed.amount)}`);
  const settled = res.record.participants.filter(x => x.paidAtBill).map(x => (x.name === "me" ? "You" : x.name));
  if (settled.length) parts.push(`${settled.join(", ")} paid`);
  return parts.join(" · ");
}

let splitRows = []; // [{ p, amountEl }] rows currently shown

function renderSplit() {
  el.exSplitBox.style.display = exSplit.on ? "" : "none";
  if (!exSplit.on) return;

  // Friend chips
  el.exSplitFriends.innerHTML = "";
  splitCandidates().forEach(name => {
    const picked = exSplit.friends.some(f => Ledger.personKey(f) === Ledger.personKey(name));
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip" + (picked ? " active" : "");
    b.textContent = name;
    b.addEventListener("click", () => {
      if (picked) {
        exSplit.friends = exSplit.friends.filter(f => Ledger.personKey(f) !== Ledger.personKey(name));
        if (Ledger.personKey(exSplit.payer) === Ledger.personKey(name)) exSplit.payer = "me";
        delete exSplit.shares[name];
      } else {
        exSplit.friends.push(name);
      }
      renderSplit();
    });
    el.exSplitFriends.appendChild(b);
  });

  // Who paid
  el.exSplitPayer.innerHTML = "";
  ["me"].concat(exSplit.friends).forEach(p => {
    const o = document.createElement("option");
    o.value = p;
    o.textContent = p === "me" ? "I paid" : `${p} paid`;
    if (Ledger.personKey(p) === Ledger.personKey(exSplit.payer)) o.selected = true;
    el.exSplitPayer.appendChild(o);
  });
  el.exSplitPayer.value = exSplit.payer;
  el.exSplitMe.checked = exSplit.includeMe;

  // Mode
  el.exSplitEqual.classList.toggle("active", exSplit.mode === "equal");
  el.exSplitCustom.classList.toggle("active", exSplit.mode === "custom");

  // One row per person: share (read-only when equal, editable when custom) + "Paid ✓" toggle
  el.exSplitShares.innerHTML = "";
  splitRows = [];
  const people = splitPeople();
  el.exSplitCount.textContent = people.length > 1 ? `÷ ${people.length}` : "";
  people.forEach(p => {
    const row = document.createElement("div");
    row.className = "split-row";
    const who = document.createElement("div");
    who.className = "split-who";
    const isPayer = Ledger.personKey(p) === Ledger.personKey(exSplit.payer);
    const nameEl = document.createElement("b");
    nameEl.textContent = p === "me" ? "You" : p;
    const role = document.createElement("span");
    role.className = "split-role";
    who.appendChild(nameEl);
    who.appendChild(role);
    let amountEl;
    if (exSplit.mode === "custom") {
      amountEl = document.createElement("input");
      amountEl.type = "number";
      amountEl.min = "0";
      amountEl.step = "0.01";
      amountEl.inputMode = "decimal";
      amountEl.className = "form-input split-amt";
      amountEl.placeholder = "0.00";
      amountEl.setAttribute("aria-label", `${p === "me" ? "Your" : p + "'s"} share`);
      amountEl.value = exSplit.shares[p] > 0 ? exSplit.shares[p] : "";
      amountEl.addEventListener("input", () => { exSplit.shares[p] = amountEl.value; updateSplitSummary(); });
    } else {
      amountEl = document.createElement("span");
      amountEl.className = "split-amt-text";
    }
    let toggle = null;
    const key = p === "me" ? "me" : Ledger.personKey(p);
    if (isPayer) {
      role.textContent = "paid the bill";
    } else if (splitCanMarkPaid(p)) {
      toggle = document.createElement("button");
      toggle.type = "button";
      const on = !!exSplit.paid[key];
      toggle.className = "split-paid" + (on ? " on" : "");
      toggle.setAttribute("aria-pressed", String(on));
      toggle.textContent = on ? "Paid ✓" : (p === "me" ? "I owe" : "Owes");
      toggle.title = on ? "Settled at the table: no debt" : "Tap if they already paid you";
      toggle.addEventListener("click", () => { exSplit.paid[key] = !exSplit.paid[key]; renderSplit(); });
      role.textContent = on ? "settled" : (p === "me" ? `owes ${exSplit.payer}` : "owes you");
    } else {
      role.textContent = `owes ${exSplit.payer}`; // between friends: not tracked here
    }
    row.appendChild(who);
    row.appendChild(amountEl);
    if (toggle) row.appendChild(toggle); else row.appendChild(document.createElement("span"));
    el.exSplitShares.appendChild(row);
    splitRows.push({ p, amountEl });
  });
  updateSplitSummary();
}

function addSplitFriendFromInput() {
  const name = el.exSplitNew.value.trim();
  if (!name || name.toLowerCase() === "me") return;
  if (!exSplit.friends.some(f => Ledger.personKey(f) === Ledger.personKey(name))) exSplit.friends.push(name);
  el.exSplitNew.value = "";
  renderSplit();
}

// Returns true when a split was recorded (the caller then closes the sheet).
function submitSplit(amount, date, note) {
  const opts = splitOpts(amount, date, note);
  const old = splitRecord(exSplit.editingSplitId);
  const res = old ? Ledger.rebuildSplit(state.entries, old, opts) : Ledger.splitBill(opts);
  if (res.error) {
    el.exSplitSummary.textContent = res.error;
    el.exSplitSummary.className = "ps-hint warn";
    return false;
  }
  const beforeSnap = budgetSnapshot(date);
  const desc = note || "Shared bill";
  if (old) {
    state.entries = res.entries;                       // swapped in place; repayments untouched
    state.splits = state.splits.map(s => (s.id === old.id ? res.record : s));
    state.logActivity(`Edited split "${desc}" (${formatCurrency(amount)}).`, "🍕");
  } else {
    state.entries.push(...res.entries);
    state.splits.push(res.record);
    state.logActivity(`Split "${desc}" (${formatCurrency(amount)}) with ${exSplit.friends.join(", ")}.`, "🍕");
  }
  spendsView.year = Number(date.slice(0, 4));
  spendsView.month = Number(date.slice(5, 7)) - 1;
  spendsView.highlight = null;
  closeExpenseSheet();
  state.save();
  renderApp();
  notifyBudgetCrossing(beforeSnap, budgetSnapshot(date));
  return true;
}

function bindSplit() {
  el.exSplitOn.addEventListener("change", () => { exSplit.on = el.exSplitOn.checked; renderSplit(); });
  el.exSplitAdd.addEventListener("click", addSplitFriendFromInput);
  el.exSplitNew.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); addSplitFriendFromInput(); } });
  el.exSplitPayer.addEventListener("change", () => {
    exSplit.payer = el.exSplitPayer.value;
    exSplit.paid = {}; // who can be "paid at the table" depends on who paid the bill
    renderSplit();
  });
  el.exSplitMe.addEventListener("change", () => { exSplit.includeMe = el.exSplitMe.checked; renderSplit(); });
  el.exSplitEqual.addEventListener("click", () => { exSplit.mode = "equal"; renderSplit(); });
  el.exSplitCustom.addEventListener("click", () => { exSplit.mode = "custom"; renderSplit(); });
  el.exAmount.addEventListener("input", updateSplitSummary);
  el.exAmount.addEventListener("input", updateExpenseHint);
  el.exDate.addEventListener("change", updateExpenseHint);
  el.exDate.addEventListener("input", updateExpenseHint);
}

function renderExpenseCats() {
  el.exCats.innerHTML = "";
  Ledger.EXPENSE_CATEGORIES.forEach(c => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip" + (c === exCategory ? " active" : "");
    b.textContent = c;
    b.addEventListener("click", () => { exCategory = c; renderExpenseCats(); updateExpenseHint(); });
    el.exCats.appendChild(b);
  });
}

function openExpenseSheet(id) {
  const e = id ? state.entries.find(x => x.id === id && Ledger.isExpense(x)) : null;
  exEditingId = e ? e.id : null;
  exCategory = e ? (e.category || "Other") : "Other";
  el.exTitle.textContent = e ? "Edit spend" : "New spend";
  el.exAmount.value = e ? e.amount : "";
  el.exDate.value = e ? e.date : todayLocalISO();
  el.exNote.value = e ? (e.note || "") : "";
  el.btnExDelete.style.display = e ? "" : "none";
  resetSplit();
  el.exSplitOn.checked = false;
  el.exSplitToggle.style.display = e ? "none" : "";
  // A spend that belongs to a recorded split reopens the whole split, prefilled
  const rec = e ? splitRecord(e.splitId) : null;
  if (rec) {
    exSplit.on = true;
    exSplit.editingSplitId = rec.id;
    exSplit.includeMe = rec.includeMe !== false;
    exSplit.payer = rec.payer || "me";
    exSplit.mode = rec.mode === "custom" ? "custom" : "equal";
    exSplit.friends = rec.participants.filter(x => x.name !== "me").map(x => x.name);
    rec.participants.forEach(x => {
      if (exSplit.mode === "custom") exSplit.shares[x.name] = x.share;
      if (x.paidAtBill) exSplit.paid[x.name === "me" ? "me" : Ledger.personKey(x.name)] = true;
    });
    el.exSplitOn.checked = true;
    el.exTitle.textContent = "Edit split";
    el.exAmount.value = rec.total;
    el.exNote.value = rec.description || "";
  }
  renderSplit();
  renderExpenseCats();
  updateExpenseHint();
  el.exOverlay.classList.add("active");
  el.exOverlay.setAttribute("aria-hidden", "false");
  el.exAmount.focus();
}

function closeExpenseSheet() {
  exEditingId = null;
  el.exOverlay.classList.remove("active");
  el.exOverlay.setAttribute("aria-hidden", "true");
}

function submitExpenseForm(ev) {
  ev.preventDefault();
  const amount = Number(el.exAmount.value);
  if (!(amount > 0)) return;
  const date = el.exDate.value || todayLocalISO();
  const note = el.exNote.value.trim();
  const existing = exEditingId ? state.entries.find(x => x.id === exEditingId) : null;
  if (exSplit.on && (!existing || exSplit.editingSplitId)) { submitSplit(amount, date, note); return; }
  const beforeSnap = budgetSnapshot(date);
  if (existing) {
    existing.amount = amount;
    existing.date = date;
    existing.note = note;
    existing.category = exCategory;
    (existing.audit = existing.audit || []).unshift({ time: new Date().toISOString(), text: "Spend edited." });
  } else {
    addEntry({ kind: "expense", person: null, category: exCategory, amount, date, note, auditText: "Spend added." });
  }
  // Jump the view to the month that now holds the entry so it is visible
  spendsView.year = Number(date.slice(0, 4));
  spendsView.month = Number(date.slice(5, 7)) - 1;
  spendsView.highlight = null;
  closeExpenseSheet();
  state.save();
  renderApp();
  notifyBudgetCrossing(beforeSnap, budgetSnapshot(date));
}

async function deleteExpense() {
  if (!exEditingId) return;
  const e = state.entries.find(x => x.id === exEditingId);
  const group = e && e.splitId ? Ledger.splitGroup(state.entries, e.splitId).filter(x => x.id !== e.id) : [];
  if (group.length) {
    const list = group.map(x => `• ${x.kind === "borrowed" ? "what you owe " + x.person : x.person + "'s share"} (${formatCurrency(x.amount)})`).join("\n");
    if (!(await askConfirm(`This also removes:\n${list}\n\nMoney already paid back stays recorded.`, { title: "Delete this split bill?", confirmLabel: "Delete", danger: true }))) return;
    state.entries = state.entries.filter(x => x.splitId !== e.splitId);
    state.splits = state.splits.filter(s => s.id !== e.splitId);
    state.logActivity(`Deleted split "${(splitRecord(e.splitId) || {}).description || e.note || "Shared bill"}" and its shares.`, "🗑️");
  } else {
    if (!(await askConfirm("Delete this spend?", { title: "Delete spend?", confirmLabel: "Delete", danger: true }))) return;
    const idx = state.entries.findIndex(x => x.id === exEditingId);
    if (idx !== -1) state.entries.splice(idx, 1);
    if (e && e.splitId) state.splits = state.splits.filter(s => s.id !== e.splitId);
  }
  closeExpenseSheet();
  state.save();
  renderApp();
}

function bindSpends() {
  el.spPrev.addEventListener("click", () => shiftSpendsPeriod(-1));
  el.spNext.addEventListener("click", () => shiftSpendsPeriod(1));
  el.spModeMonth.addEventListener("click", () => setSpendsMode("month"));
  el.spModeYear.addEventListener("click", () => setSpendsMode("year"));
  el.spViewOverview.addEventListener("click", () => setSpendsView("overview"));
  el.spViewCategories.addEventListener("click", () => setSpendsView("categories"));
  el.spCatRows.addEventListener("click", (ev) => {
    const t = ev.target;
    let row = t && t.closest ? t.closest("[data-cat]") : null;
    if (!row) row = t;
    const cat = row && row.getAttribute ? row.getAttribute("data-cat") : null;
    if (!cat) return;
    spendsView.category = spendsView.category === cat ? null : cat; // tap again to clear
    renderSpends();
  });
  el.spFilterChip.addEventListener("click", () => { spendsView.category = null; renderSpends(); });
  el.spBars.addEventListener("click", (ev) => {
    const t = ev.target;
    const i = t && t.getAttribute ? t.getAttribute("data-i") : null;
    if (i === null || i === undefined) return;
    spendsView.highlight = Number(i);
    renderSpends();
  });
  el.btnBudgetEdit.addEventListener("click", openBudgetSheet);
  el.btnCloseBudget.addEventListener("click", closeBudgetSheet);
  el.btnBdCancel.addEventListener("click", closeBudgetSheet);
  el.bdDaily.addEventListener("input", updateBudgetMeter);
  el.bdModeAmount.addEventListener("click", () => setBudgetMode("amount"));
  el.bdModePercent.addEventListener("click", () => setBudgetMode("percent"));
  el.bdEven.addEventListener("click", splitBudgetEvenly);
  el.bdClear.addEventListener("click", () => { renderBudgetCats({}); updateBudgetMeter(); });
  el.bdOverlay.addEventListener("click", (ev) => { if (ev.target === el.bdOverlay) closeBudgetSheet(); });
  el.bdForm.addEventListener("submit", submitBudgetForm);
  el.btnCloseExpense.addEventListener("click", closeExpenseSheet);
  el.btnExCancel.addEventListener("click", closeExpenseSheet);
  el.btnExDelete.addEventListener("click", deleteExpense);
  el.exOverlay.addEventListener("click", (ev) => { if (ev.target === el.exOverlay) closeExpenseSheet(); });
  el.exForm.addEventListener("submit", submitExpenseForm);
}

// ==========================================================================
// Home (dashboard): balance hero, quick actions, carousel, recent transactions
// ==========================================================================
let homeScope = "net"; // net | owed | owe
let quickAddOpener = null; // set in bindEventHandlers
let closeTopLayer = () => false; // set in bindEventHandlers: closes the top sheet/menu/dialog, true if it closed one

const HOME_SCOPES = {
  net: { label: "Net balance", short: "Net" },
  owed: { label: "Owed to me", short: "Owed" },
  owe: { label: "I owe", short: "I owe" }
};

// "₹ 74,348" style: no decimals unless the amount has paise
function hmMoney(n, sign = "") {
  const v = Math.abs(Number(n) || 0);
  const num = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(v);
  return `${sign ? sign + " " : ""}₹ ${num}`;
}

// Trend text + class for "this period vs the one before"
// Keep percentages short: one decimal below 100%, whole numbers above
const shortPct = (p) => { const a = Math.abs(p); return a >= 100 ? Math.round(a) : Math.round(a * 10) / 10; };

function trendFor(cur, prev, vs) {
  if (cur === 0 && prev === 0) return { text: "", cls: "", label: "" };
  if (prev === 0) return { text: "New", cls: "up", label: `New spending compared with ${vs}` };
  const pct = Math.round(((cur - prev) / prev) * 1000) / 10;
  if (pct === 0) return { text: "0%", cls: "flat", label: `Same as ${vs}` };
  const abs = shortPct(pct);
  return pct > 0
    ? { text: `+${abs}%`, cls: "up", label: `Up ${abs}% from ${vs}` }
    : { text: `-${abs}%`, cls: "", label: `Down ${abs}% from ${vs}` };
}

function setTrend(node, t) {
  node.textContent = t.text;
  node.className = "hm-trend" + (t.cls ? " " + t.cls : "");
  if (t.label) node.setAttribute("aria-label", t.label); else node.removeAttribute("aria-label");
}

function budgetRingSVG(pct, hasBudget) {
  const R = 40, C = 2 * Math.PI * R;
  const shown = hasBudget ? Math.min(100, Math.max(0, pct)) : 0;
  const color = !hasBudget ? "var(--hm-line)" : pct >= 100 ? "var(--hm-red)" : pct >= 80 ? "#f59e0b" : "var(--hm-text)";
  const text = hasBudget ? `${Math.round(pct)}%` : "–";
  return `<svg viewBox="0 0 100 100" width="104" height="104" role="img" aria-label="${hasBudget ? `${Math.round(pct)} percent of the monthly budget used` : "No monthly budget set"}">
    <circle cx="50" cy="50" r="${R}" fill="none" stroke="var(--hm-line)" stroke-width="8"/>
    <circle cx="50" cy="50" r="${R}" fill="none" stroke="${color}" stroke-width="8" stroke-linecap="round"
      stroke-dasharray="${(C * shown / 100).toFixed(2)} ${C.toFixed(2)}" transform="rotate(-90 50 50)"/>
    <text x="50" y="56" text-anchor="middle" class="hm-ring-text">${text}</text></svg>`;
}

const HM_ICON_OUT = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="8 7 17 7 17 16"/></svg>`;
const HM_ICON_IN = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="17" y1="7" x2="7" y2="17"/><polyline points="16 17 7 17 7 8"/></svg>`;
const HM_ICON_SPEND = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2h12v20l-3-2-3 2-3-2-3 2z"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="9" y1="12" x2="15" y2="12"/></svg>`;
const HM_OUTFLOW = { expense: true, lent: true, repaid: true };

function entryTimeLabel(e) {
  const d = formatDateShort(e.date);
  const created = new Date(e.createdAt);
  if (isNaN(created)) return d;
  const sameDay = created.getFullYear() + "-" + String(created.getMonth() + 1).padStart(2, "0") + "-" + String(created.getDate()).padStart(2, "0") === e.date;
  if (!sameDay) return d;
  return `${d} • ${created.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true }).toLowerCase()}`;
}

function renderHome() {
  if (!el.hmTotal) return;
  const today = todayLocalISO();
  const s = Ledger.dashboardStats(state.entries, today);

  // Hero
  const sc = HOME_SCOPES[homeScope];
  el.hmTotalLabel.textContent = sc.label;
  el.hmScopeLabel.textContent = sc.short;
  el.hmScopeMenu.querySelectorAll("button").forEach(b => b.setAttribute("aria-selected", String(b.dataset.scope === homeScope)));
  if (homeScope === "owed") el.hmTotal.textContent = hmMoney(s.owedToMe);
  else if (homeScope === "owe") el.hmTotal.textContent = hmMoney(s.iOwe);
  else el.hmTotal.textContent = hmMoney(s.net, s.net < 0 ? "-" : "");

  if (homeScope === "net" && s.netPct !== null) {
    const neg = s.netPct < 0;
    el.hmBadge.hidden = false;
    el.hmBadge.textContent = `${neg ? "-" : "+"}${shortPct(s.netPct)}%`;
    el.hmBadge.className = "hm-badge" + (neg ? " neg" : "");
    el.hmBadge.setAttribute("aria-label", `Net balance ${neg ? "down" : "up"} ${shortPct(s.netPct)} percent in 30 days`);
  } else {
    el.hmBadge.hidden = true;
  }

  el.hmToday.textContent = hmMoney(s.todaySpend, "-");
  el.hmWeek.textContent = hmMoney(s.weekSpend, "-");
  setTrend(el.hmTodayTrend, trendFor(s.todaySpend, s.yesterdaySpend, "yesterday"));
  setTrend(el.hmWeekTrend, trendFor(s.weekSpend, s.prevWeekSpend, "the week before"));

  el.hmBellDot.hidden = !(Ledger.lendingTotals(state.entries, today).overdueCount > 0);

  // Insight card (this calendar month)
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)) - 1;
  const cur = Ledger.monthlySpend(state.entries, y, m);
  const prev = Ledger.monthlySpend(state.entries, m === 0 ? y - 1 : y, m === 0 ? 11 : m - 1);
  if (cur.total === 0) {
    el.hmInsightText.textContent = "No spends yet this month. Add one to start tracking.";
  } else {
    let t = `You've spent ${hmMoney(cur.total)} so far this month`;
    if (prev.total > 0) {
      const pct = Math.round(Math.abs((cur.total - prev.total) / prev.total) * 100);
      t += pct === 0 ? ", the same as last month" : `, ${pct}% ${cur.total > prev.total ? "more" : "less"} than last month`;
    }
    t += ".";
    if (cur.byCategory[0]) t += ` Most of it went to ${cur.byCategory[0].category}.`;
    el.hmInsightText.textContent = t;
  }

  // Budget ring
  // Budget ring: today's daily budget (resets at local midnight)
  const b = Ledger.dailyBudgetStatus(state.entries, todayLocalISO(), state.settings.budget);
  el.hmRing.innerHTML = budgetRingSVG(b.pct, b.limit > 0);
  if (b.limit > 0) {
    el.hmGoalTitle.textContent = "Today's budget";
    el.hmGoalSub.textContent = b.remaining >= 0 ? `${hmMoney(b.remaining)} left today` : `${hmMoney(-b.remaining)} over today`;
  } else {
    el.hmGoalTitle.textContent = "Set a budget";
    el.hmGoalSub.textContent = "Tap to add a daily limit";
  }

  // Recent transactions: lending and spends together, newest first
  el.hmRecent.innerHTML = "";
  const recent = state.entries.slice().sort((a, b2) => Ledger.compareEntries(b2, a)).slice(0, 6);
  if (recent.length === 0) {
    el.hmRecent.innerHTML = `<div class="hm-empty">Nothing here yet. Tap Lend, Borrow or the receipt button to add your first entry.</div>`;
    return;
  }
  recent.forEach(e => {
    const out = !!HM_OUTFLOW[e.kind];
    const isSpend = e.kind === "expense";
    const title = isSpend ? (e.note || e.category || "Spend") : (e.person || "Unknown");
    const row = document.createElement("button");
    row.type = "button";
    row.className = "hm-row-item";
    row.innerHTML = `<span class="hm-badge-icon">${isSpend ? HM_ICON_SPEND : (out ? HM_ICON_OUT : HM_ICON_IN)}</span>
      <span class="hm-row-main"><span class="hm-row-title">${escapeHTML(title)}</span>
        <span class="hm-row-sub">${escapeHTML(Ledger.KIND_LABELS[e.kind] || e.kind)} • ${escapeHTML(entryTimeLabel(e))}</span></span>
      <span class="hm-row-amt${out ? "" : " in"}">${escapeHTML(hmMoney(e.amount, out ? "-" : "+"))}</span>`;
    row.addEventListener("click", () => {
      if (isSpend) openExpenseSheet(e.id);
      else openPersonSheet(Ledger.personKey(e.person));
    });
    el.hmRecent.appendChild(row);
  });
}

function closeHomePops() {
  [[el.hmMenu, el.hmMenuBtn], [el.hmScopeMenu, el.hmScopeBtn], [el.hdMenu, el.hdMore]].forEach(([menu, btn]) => {
    menu.hidden = true;
    btn.setAttribute("aria-expanded", "false");
  });
}

function toggleHomePop(menu, btn) {
  const open = menu.hidden;
  closeHomePops();
  menu.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
}

function updateHomePager() {
  const cards = Array.from(el.hmTrack.children);
  const left = el.hmTrack.scrollLeft;
  let best = 0, bestDist = Infinity;
  cards.forEach((c, i) => {
    const d = Math.abs(c.offsetLeft - el.hmTrack.offsetLeft - left - 20);
    if (d < bestDist) { bestDist = d; best = i; }
  });
  // Scrolled to the end: the last dot is active even when the last card cannot reach the start edge
  if (left + el.hmTrack.clientWidth >= el.hmTrack.scrollWidth - 2 && left > 0) best = cards.length - 1;
  Array.from(el.hmPager.children).forEach((dot, i) => dot.classList.toggle("on", i === best));
}

// Android Back button: close the top layer; else go Home; else leave the app.
// Returns what it did so it can be tested: "closed" | "home" | "exit".
function handleBackButton() {
  if (closeTopLayer(false)) return "closed";
  if (state.activeTab !== "dashboard") { switchTab("dashboard"); return "home"; }
  return "exit";
}

function registerBackButton() {
  const App = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (!isNativeApp() || !App || typeof App.addListener !== "function") return;
  App.addListener("backButton", () => {
    if (handleBackButton() === "exit") App.exitApp();
  });
}

function bindHome() {
  document.documentElement.classList.toggle("home-active", state.activeTab === "dashboard");

  el.hmBell.addEventListener("click", () => switchTab("reminders"));
  el.hmMenuBtn.addEventListener("click", (ev) => { ev.stopPropagation(); toggleHomePop(el.hmMenu, el.hmMenuBtn); });
  el.hmScopeBtn.addEventListener("click", (ev) => { ev.stopPropagation(); toggleHomePop(el.hmScopeMenu, el.hmScopeBtn); });
  el.hmScopeMenu.querySelectorAll("button").forEach(b => b.addEventListener("click", () => {
    homeScope = b.dataset.scope;
    closeHomePops();
    renderHome();
  }));
  el.hmMenuExport.addEventListener("click", () => { closeHomePops(); el.btnExportCsv.click(); });
  el.hmMenuImport.addEventListener("click", () => { closeHomePops(); el.btnImportCsv.click(); });
  el.hdMore.addEventListener("click", (ev) => { ev.stopPropagation(); toggleHomePop(el.hdMenu, el.hdMore); });
  el.hmMenuBackup.addEventListener("click", () => { closeHomePops(); backupEverything(); });
  el.hmMenuRestore.addEventListener("click", () => { closeHomePops(); el.backupFileInput.click(); });
  el.hdBackup.addEventListener("click", () => { closeHomePops(); backupEverything(); });
  el.hdRestore.addEventListener("click", () => { closeHomePops(); el.backupFileInput.click(); });
  el.hdExport.addEventListener("click", () => { closeHomePops(); el.btnExportCsv.click(); });
  el.hdTheme.addEventListener("click", () => { closeHomePops(); toggleTheme(); });
  el.hdImport.addEventListener("click", () => { closeHomePops(); el.btnImportCsv.click(); });
  el.hmMenuTheme.addEventListener("click", () => { closeHomePops(); toggleTheme(); });
  document.addEventListener("click", closeHomePops);

  el.hmLend.addEventListener("click", () => quickAddOpener && quickAddOpener("lent"));
  el.hmBorrow.addEventListener("click", () => quickAddOpener && quickAddOpener("borrowed"));
  el.hmAddSpend.addEventListener("click", () => openExpenseSheet(null));

  el.hmAddCard.addEventListener("click", () => {
    switchTab("reminders");
    const input = document.getElementById("reminder-input-text");
    if (input) input.focus();
  });
  const activate = (node, fn) => {
    node.addEventListener("click", fn);
    node.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); fn(); } });
  };
  activate(el.hmInsight, () => switchTab("spends"));
  el.hmGoal.addEventListener("click", (ev) => {
    if (ev.target && ev.target.closest && ev.target.closest("#hm-goal-menu")) return;
    const hasBudget = Number((state.settings.budget || {}).daily) > 0;
    if (hasBudget) switchTab("spends"); else openBudgetSheet();
  });
  el.hmGoalMenu.addEventListener("click", (ev) => { ev.stopPropagation(); openBudgetSheet(); });

  let raf = 0;
  el.hmTrack.addEventListener("scroll", () => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; updateHomePager(); });
  }, { passive: true });
}

// ==========================================================================
// 11. Custom Gravity Confetti Burst Canvas System
// ==========================================================================
function triggerConfetti() {
  const canvas = el.confettiCanvas;
  const ctx = canvas.getContext("2d");
  
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  
  const particles = [];
  const colors = ["#8b5cf6", "#ec4899", "#3b82f6", "#10b981", "#f59e0b", "#f43f5e"];
  
  for (let i = 0; i < 90; i++) {
    particles.push({
      x: canvas.width / 2 + (Math.random() - 0.5) * 50,
      y: canvas.height + 20,
      vx: (Math.random() - 0.5) * 15,
      vy: -Math.random() * 20 - 10,
      radius: Math.random() * 4 + 3,
      color: colors[Math.floor(Math.random() * colors.length)],
      alpha: 1,
      decay: Math.random() * 0.015 + 0.01
    });
  }
  
  let animationId = null;
  
  const updateAndDraw = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    
    let active = false;
    particles.forEach(p => {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.5;
      p.alpha -= p.decay;
      
      if (p.alpha > 0) {
        active = true;
        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fillStyle = p.color;
        ctx.fill();
        ctx.restore();
      }
    });
    
    if (active) {
      animationId = requestAnimationFrame(updateAndDraw);
    } else {
      cancelAnimationFrame(animationId);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };
  
  updateAndDraw();
}
