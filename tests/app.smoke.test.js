// Smoke test: loads the real www/app.js against a stub DOM and exercises the main flows.
// Run with: node tests/app.smoke.test.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

// ---- minimal DOM / browser stubs ----
function makeEl(id) {
  const listeners = {};
  const classes = new Set();
  const el = {
    id, style: {}, dataset: {}, children: [], value: "", textContent: "", checked: false, _html: "",
    classList: {
      add: c => classes.add(c), remove: c => classes.delete(c),
      toggle(c, f) { const on = f === undefined ? !classes.has(c) : !!f; on ? classes.add(c) : classes.delete(c); return on; },
      contains: c => classes.has(c)
    },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener(t, fn) { listeners[t] = (listeners[t] || []).filter(f => f !== fn); },
    dispatch(t, ev = {}) { (listeners[t] || []).slice().forEach(fn => fn({ target: el, preventDefault() {}, stopPropagation() {}, ...ev })); },
    setAttribute(k, v) { el["_a_" + k] = v; }, removeAttribute(k) { delete el["_a_" + k]; }, getAttribute(k) { return el["_a_" + k] === undefined ? null : el["_a_" + k]; },
    appendChild(c) { el.children.push(c); return c; }, removeChild() {},
    querySelector() { return makeEl("q"); }, querySelectorAll() { return []; }, closest() { return null; },
    focus() {}, select() {}, click() {}, reset() {}, remove() {},
    getContext() { return new Proxy({}, { get: () => () => {}, set: () => true }); },
    get innerHTML() { return el._html; }, set innerHTML(v) { el._html = String(v); el.children = []; }
  };
  return el;
}
const els = {};
const docListeners = {};
global.document = {
  getElementById: id => els[id] || (els[id] = makeEl(id)),
  createElement: () => makeEl("new"), createTextNode: text => ({ text }),
  querySelector: () => null, querySelectorAll: () => [],
  addEventListener: (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); },
  documentElement: { setAttribute() {}, classList: { toggle() {}, add() {}, remove() {} } }, body: { appendChild() {}, removeChild() {} }
};
const winListeners = {};
global.window = {
  matchMedia: () => ({ matches: false }),
  addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
  dispatchEvent(ev) { (winListeners[ev.type] || []).slice().forEach(fn => fn(ev)); return true; },
  innerWidth: 360, innerHeight: 640
};
global.CustomEvent = class { constructor(t) { this.type = t; } };
const store = {};
global.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
global.confirm = () => true;
global.alert = (m) => { console.log("  [alert] " + m); };
global.requestAnimationFrame = () => 0;
global.cancelAnimationFrame = () => {};
global.FileReader = class { readAsText(f) { this.onload({ target: { result: f.text } }); } };
global.Ledger = require("../www/js/ledger.js");
global.LFStorage = require("../www/js/storage.js");
global.Charts = require("../www/js/charts.js");

// ---- load the app ----
process.on("unhandledRejection", e => { console.error("UNHANDLED:", e && e.stack || e); process.exitCode = 1; });
const run = code => vm.runInThisContext(code);
const appSrc = fs.readFileSync(path.join(__dirname, "../www/app.js"), "utf8");

// Pre-existing v1 data, as left by the old build (schema flag set, no lf_entries yet)
store.lf_clean_slate_reset_v1 = "true";
store.lf_walkthrough_completed = "true";
store.lf_schema_version = "2";
const v1 = [
  { id: "tx-1", name: "Rahul", type: "lent", amount: 1000, date: "2026-10-01", status: "pending", tags: ["Food"], audit: [] },
  { id: "tx-2", name: "Rahul", type: "lent", amount: 200, date: "2026-10-05", status: "paid", tags: [], audit: [] },
  { id: "tx-3", name: "Asha", type: "borrowed", amount: 300, date: "2026-11-01", status: "overdue", tags: [], audit: [] }
];
store.lf_transactions = JSON.stringify(v1);

run(appSrc);
(docListeners.DOMContentLoaded || []).forEach(fn => fn());

const state = run("state");
const today = run("todayLocalISO()");
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("  ok  " + name); }
  catch (err) { console.error("FAIL  " + name + "\n      " + (err && err.stack || err)); process.exitCode = 1; }
}
const tick = () => new Promise(r => setTimeout(r, 0));
// Answer the in-app dialog: it must be open; ok=true presses the confirm button, false presses Cancel
async function answerDialog(ok) {
  assert.ok(els["dialog-overlay"].classList.contains("active"), "dialog should be open");
  els[ok ? "dlg-ok" : "dlg-cancel"].dispatch("click");
  await tick();
}
const balance = name => Ledger.computeBalances(state.entries, today).find(p => p.key === Ledger.personKey(name));

(async () => {
  console.log("app.js smoke");

  await test("v1 data migrates once and the backup stays untouched", () => {
    assert.strictEqual(state.entries.length, 4); // 3 records + 1 settlement for the paid one
    assert.strictEqual(JSON.parse(store.lf_transactions).length, 3);
    assert.ok(store.lf_entries, "entries persisted");
    assert.strictEqual(balance("Rahul").balance, 1000);
    assert.strictEqual(balance("Asha").balance, -300);
    assert.strictEqual(balance("Asha").overdue, true);
  });

  await test("home totals and people list render", () => {
    assert.strictEqual(els["hm-total"].textContent, "₹ 700"); // 1,000 owed to me - 300 I owe
    assert.strictEqual(els["people-list"].children.length, 2);
  });

  await test("chunked repayments through the person sheet", () => {
    run('openPersonSheet("rahul")');
    assert.ok(els["person-sheet-overlay"].classList.contains("active"));
    assert.ok(/owes you/.test(els["ps-balance"].textContent));

    for (const amt of ["300", "200"]) {
      run('openPsForm("received")');
      els["ps-amount"].value = amt;
      els["ps-amount"].dispatch("input");
      els["ps-form"].dispatch("submit");
    }
    assert.strictEqual(balance("Rahul").balance, 500);
    assert.strictEqual(state.entries.filter(e => e.kind === "received" && e.person === "Rahul").length, 3); // 1 migrated settlement + 2 chunks
  });

  await test("overpaying shows a warning and flips the direction", () => {
    run('openPsForm("received")');
    els["ps-amount"].value = "700";
    els["ps-amount"].dispatch("input");
    assert.ok(/more than/.test(els["ps-hint"].textContent), els["ps-hint"].textContent);
    assert.ok(/ps-hint warn/.test(els["ps-hint"].className));
    els["ps-form"].dispatch("submit");
    assert.strictEqual(balance("Rahul").balance, -200);
  });

  await test("settle up zeroes the balance (after confirming)", async () => {
    els["btn-ps-settle"].dispatch("click");
    await tick();
    assert.ok(/Settle up/.test(els["dlg-title"].textContent) && /paid/.test(els["dlg-message"].textContent), els["dlg-message"].textContent);
    await answerDialog(false);
    assert.strictEqual(balance("Rahul").balance, -200, "cancel changes nothing");
    els["btn-ps-settle"].dispatch("click");
    await tick();
    await answerDialog(true);
    assert.strictEqual(balance("Rahul").balance, 0);
    assert.ok(/All settled/.test(els["ps-balance"].textContent));
  });

  await test("history table lists lending entries only", () => {
    state.entries.push({ id: "x1", kind: "expense", person: null, category: "Travel", amount: 50, date: today, createdAt: "z", note: "", tags: [], audit: [] });
    run("renderTable()");
    const lending = state.entries.filter(Ledger.isLending).length;
    assert.strictEqual(els["ledger-table-body"].children.length, lending);
    assert.strictEqual(els["total-rows-count"].textContent, lending);
  });

  await test("drawer edit and delete", () => {
    const id = state.entries.find(e => e.kind === "lent").id;
    run(`openDetailDrawer(${JSON.stringify(id)})`);
    assert.strictEqual(run("drawerIsDirty()"), false);
    els["drawer-input-amount"].value = "1250";
    assert.strictEqual(run("drawerIsDirty()"), true);
    assert.strictEqual(run("saveDrawerChanges()"), true);
    assert.strictEqual(state.entries.find(e => e.id === id).amount, 1250);
    els["drawer-input-amount"].value = "-5";
    assert.strictEqual(run("saveDrawerChanges()"), false);
    const before = state.entries.length;
    run("deleteSelectedRecord()");
    assert.strictEqual(state.entries.length, before - 1);
  });

  await test("quick add creates a repayment entry", () => {
    const set = (id, v) => { document.getElementById(id).value = v; };
    set("form-name", "Meera"); set("form-type", "borrowed"); set("form-amount", "120");
    set("form-date", "2026-12-01"); set("form-due", "2026-12-25"); set("form-tags", "Food, Trip"); set("form-description", "dinner");
    run("createRecordFromForm()");
    const e = state.entries.find(x => x.person === "Meera");
    assert.strictEqual(e.kind, "borrowed");
    assert.strictEqual(e.dueDate, "2026-12-25");
    assert.deepStrictEqual(e.tags, ["Food", "Trip"]);
  });

  await test("script-like names are escaped in the People list", () => {
    state.entries.push({ id: "xss", kind: "lent", person: "<img src=x onerror=alert(1)>", amount: 5, date: today, createdAt: "zz", note: "", tags: [], audit: [] });
    run("renderPeople()");
    const html = els["people-list"].children.map(c => c.innerHTML).join("");
    assert.ok(!/<img/.test(html), "raw tag leaked");
    assert.ok(/&lt;img/.test(html));
  });

  await test("CSV v2 round trip (merge skips existing ids, replace restores)", async () => {
    state.entries = state.entries.filter(e => e.id !== "xss");
    const csv = run("buildCSV()");
    assert.ok(csv.startsWith("﻿\"ID\",\"Kind\",\"Person\""));
    const original = state.entries.length;
    // Merge into the same data: nothing new to add
    run("importFromCSV")({ target: { files: [{ text: csv }] } });
    els["btn-import-merge"].dispatch("click");
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(state.entries.length, original);
    // Replace after wiping
    state.entries = [];
    run("importFromCSV")({ target: { files: [{ text: csv }] } });
    els["btn-import-replace"].dispatch("click");
    await tick();
    assert.ok(/cannot be undone/.test(els["dlg-message"].textContent), "replace asks first");
    await answerDialog(true);
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(state.entries.length, original);
    assert.ok(state.entries.some(e => e.kind === "expense"));
  });

  await test("v1 CSV import converts paid rows to settlement entries", async () => {
    const csv = [
      "ID,Person Name,Flow Type,Amount,Date,Status,Tags,Priority,Color,Notes/Description",
      'tx-a,"Kabir, Jr.",lent,500,2026-09-01,paid,Food,medium,none,"lunch, ""big"""',
      "tx-b,Zoya,borrowed,80,2026-09-02,pending,,medium,none,",
      "tx-c,Bad,sideways,80,2026-09-02,pending,,medium,none,"
    ].join("\r\n");
    state.entries = [];
    run("importFromCSV")({ target: { files: [{ text: csv }] } });
    els["btn-import-merge"].dispatch("click");
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(state.entries.length, 3); // lent + settlement + borrowed
    assert.strictEqual(balance("Kabir, Jr.").balance, 0);
    assert.strictEqual(balance("Zoya").balance, -80);
    assert.strictEqual(state.entries.find(e => e.id === "tx-a").note, 'lunch, "big"');
  });

  await test("spends: add, chart render, edit, delete; lending views stay clean", async () => {
    const lendingBefore = Ledger.lendingTotals(state.entries, today);
    const ym = today.slice(0, 7);
    const exp = (amt, cat, day) => {
      run("openExpenseSheet(null)");
      els["ex-amount"].value = String(amt);
      els["ex-date"].value = ym + "-" + day;
      run("exCategory = " + JSON.stringify(cat));
      els["expense-form"].dispatch("submit");
    };
    exp(120, "Food & Mess", "02");
    exp(80, "Travel", "02");
    exp(50, "Food & Mess", "05");
    assert.strictEqual(Ledger.monthlySpend(state.entries, Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1).total, 250);
    assert.ok(/250/.test(els["sp-total"].textContent), els["sp-total"].textContent);
    assert.ok(els["sp-bars"].innerHTML.includes("<svg"));
    assert.ok(els["sp-donut"].innerHTML.includes("<svg"));
    assert.strictEqual(els["sp-list"].children.length, 5); // 2 day headers + 3 rows
    // tapping a bar shows its value
    els["sp-bars"].dispatch("click", { target: { getAttribute: () => "1" } });
    assert.ok(/200/.test(els["sp-readout"].textContent), els["sp-readout"].textContent);
    // year mode
    els["sp-mode-year"].dispatch("click");
    assert.ok(/250/.test(els["sp-total"].textContent));
    els["sp-mode-month"].dispatch("click");
    // edit then delete
    const e = state.entries.find(x => x.kind === "expense" && x.amount === 50);
    run("openExpenseSheet(" + JSON.stringify(e.id) + ")");
    els["ex-amount"].value = "60";
    els["expense-form"].dispatch("submit");
    assert.strictEqual(state.entries.find(x => x.id === e.id).amount, 60);
    run("openExpenseSheet(" + JSON.stringify(e.id) + ")");
    els["btn-ex-delete"].dispatch("click");
    await tick();
    await answerDialog(true);
    assert.ok(!state.entries.some(x => x.id === e.id));
    // lending untouched, expenses hidden from People and History
    assert.deepStrictEqual(Ledger.lendingTotals(state.entries, today), lendingBefore);
    run("renderTable()");
    assert.ok(!state.entries.filter(Ledger.isLending).some(x => x.kind === "expense"));
    assert.ok(!els["people-list"].children.some(c => /Food|Travel/.test(c.innerHTML)));
  });

  await test("budget: save limits, progress renders, toast on crossing 80% and 100%", () => {
    state.entries = state.entries.filter(x => x.kind !== "expense");
    els["toast"].className = "toast"; // earlier tests may have left a toast showing
    const ym = today.slice(0, 7);
    // daily budget ₹1000 with Food & Mess ₹300 (the sheet itself is reworked in batch 3)
    state.settings.budget = { daily: 1000, allocMode: "amount", allocations: { "Food & Mess": 300 } };
    run("state.save(true)");
    assert.strictEqual(JSON.parse(store.lf_settings).budget.daily, 1000, "persisted");
    assert.strictEqual(JSON.parse(store.lf_settings).settingsVersion, 3);
    const spend = (amt, cat) => {
      run("openExpenseSheet(null)");
      els["ex-amount"].value = String(amt);
      els["ex-date"].value = today; // only today's spends move today's budget
      run("exCategory = " + JSON.stringify(cat));
      els["expense-form"].dispatch("submit");
    };
    spend(100, "Travel");
    assert.ok(!/show/.test(els["toast"].className), "no toast below 80%");
    spend(750, "Travel"); // 850 of 1000 = 85%
    assert.ok(/show warn/.test(els["toast"].className), els["toast"].className);
    assert.ok(/85%/.test(els["toast"].textContent), els["toast"].textContent);
    spend(200, "Travel"); // 1050 = over
    assert.ok(/over/.test(els["toast"].className));
    assert.ok(/today's budget/.test(els["toast"].textContent), els["toast"].textContent);
    // the same level is not toasted twice in one day
    els["toast"].className = "toast"; els["toast"].textContent = "";
    spend(10, "Travel");
    assert.ok(!/show/.test(els["toast"].className), "no repeat toast");
    // a backdated spend never toasts about today
    run("openExpenseSheet(null)"); els["ex-amount"].value = "5000"; els["ex-date"].value = run('Ledger.shiftISO("' + today + '", -1)');
    els["expense-form"].dispatch("submit");
    assert.ok(!/show/.test(els["toast"].className), "no toast for yesterday");
    assert.ok(els["sp-budget"].children.length === 1 + 1 || els["sp-budget"].children.length >= 1);
    assert.ok(/over today/.test(els["sp-budget"].children[0].innerHTML), "Today panel shows over");
  });

  await test("daily budget sheet: ₹ and % allocation, live validation, save", () => {
    const row = (cat) => run("bdRows").find(r => r.cat === cat);
    const type = (cat, v) => { row(cat).input.value = String(v); row(cat).input.dispatch("input"); };
    run("openBudgetSheet()");
    els["bd-daily"].value = "500"; els["bd-daily"].dispatch("input");
    type("Food & Mess", 250); type("Travel", 150);
    assert.ok(/₹100.00 unallocated/.test(els["bd-remaining"].textContent), els["bd-remaining"].textContent);
    assert.strictEqual(els["btn-bd-save"].disabled, false);
    type("Other", 130); // 530 > 500
    assert.ok(/₹30.00 over/.test(els["bd-remaining"].textContent), els["bd-remaining"].textContent);
    assert.strictEqual(els["btn-bd-save"].disabled, true, "save blocked when over");
    els["budget-form"].dispatch("submit");
    assert.notStrictEqual(state.settings.budget.allocations.Other, 130, "over-allocation not saved");
    type("Other", 100);
    // switch to % keeps the same money: 250/500 = 50%
    els["bd-mode-percent"].dispatch("click");
    assert.strictEqual(Number(row("Food & Mess").input.value), 50);
    assert.ok(/= ₹250/.test(row("Food & Mess").eq.textContent));
    els["bd-even"].dispatch("click"); // 3 categories with values → 33.4 / 33.3 / 33.3
    const pcts = ["Food & Mess", "Travel", "Other"].map(c => Number(row(c).input.value));
    assert.strictEqual(Math.round(pcts.reduce((a, b) => a + b, 0) * 10) / 10, 100);
    els["budget-form"].dispatch("submit");
    const b = state.settings.budget;
    assert.strictEqual(b.daily, 500);
    assert.strictEqual(b.allocMode, "percent");
    assert.strictEqual(Object.values(b.allocations).reduce((a, x) => a + x, 0), 500, "rupees add up exactly");
    assert.ok(!run("el.bdOverlay").classList.contains("active"), "sheet closed");
    // reopening in % shows percentages again; clearing the daily total removes the caps
    run("openBudgetSheet()");
    assert.ok(Math.abs(Number(row("Travel").input.value) - 33.3) < 0.11);
    els["bd-daily"].value = ""; els["bd-daily"].dispatch("input");
    els["budget-form"].dispatch("submit");
    assert.deepStrictEqual([state.settings.budget.daily, state.settings.budget.allocations], [0, {}]);
    // leave a simple budget for later tests
    state.settings.budget = { daily: 1000, allocMode: "amount", allocations: { "Food & Mess": 300 } };
  });

  await test("Today panel and Add Spend hint follow today's budget", () => {
    const keep = state.entries;
    state.entries = [
      { id: "t1", kind: "expense", category: "Food & Mess", amount: 200, date: today, createdAt: "x", note: "", tags: [], audit: [] },
      { id: "t2", kind: "expense", category: "Shopping", amount: 40, date: today, createdAt: "x", note: "", tags: [], audit: [] },
      { id: "t3", kind: "expense", category: "Food & Mess", amount: 900, date: run('Ledger.shiftISO("' + today + '", -1)'), createdAt: "x", note: "", tags: [], audit: [] }
    ];
    state.settings.budget = { daily: 500, allocMode: "amount", allocations: { "Food & Mess": 250, Travel: 150 } };
    run("renderBudget()");
    const html = els["sp-budget"].children.map(c => c.innerHTML);
    assert.ok(/₹260.00/.test(html[0]) && /left today/.test(html[0]), html[0]);
    assert.strictEqual(els["btn-budget-edit"].textContent, "Edit");
    const food = html.find(h => /Food &amp; Mess|Food & Mess/.test(h));
    assert.ok(/₹200.00 of ₹250.00/.test(food) && /₹50.00 left/.test(food), food);
    assert.ok(/td-near/.test(els["sp-budget"].children.find(c => /Food/.test(c.innerHTML)).className), "80% → near");
    assert.ok(html.some(h => /Everything else/.test(h) && /₹40.00 of ₹100.00/.test(h)), "unallocated row");
    // hint in Add Spend
    run("openExpenseSheet(null)");
    run('exCategory = "Food & Mess"');
    els["ex-amount"].value = "80"; els["ex-amount"].dispatch("input");
    assert.strictEqual(els["ex-budget-hint"].hidden, false);
    assert.ok(/Food & Mess: ₹50.00 left today/.test(els["ex-budget-hint"].textContent) && /₹30.00 over after this/.test(els["ex-budget-hint"].textContent), els["ex-budget-hint"].textContent);
    assert.ok(/over/.test(els["ex-budget-hint"].className));
    // split: only my share counts (₹80 with one friend → ₹40 mine → ₹10 left)
    els["ex-split-on"].checked = true; els["ex-split-on"].dispatch("change");
    els["ex-split-new"].value = "Rahul"; els["ex-split-add"].dispatch("click");
    els["ex-amount"].dispatch("input");
    assert.ok(/₹10.00 left after this/.test(els["ex-budget-hint"].textContent), els["ex-budget-hint"].textContent);
    // other day → no hint; no budget → no hint
    els["ex-date"].value = run('Ledger.shiftISO("' + today + '", -1)'); els["ex-date"].dispatch("change");
    assert.strictEqual(els["ex-budget-hint"].hidden, true);
    run("closeExpenseSheet()");
    state.settings.budget = run("Ledger.emptyBudget()");
    run("renderBudget()");
    assert.strictEqual(els["btn-budget-edit"].textContent, "Set budget");
    assert.ok(/No daily budget yet/.test(els["sp-budget"].innerHTML));
    state.entries = keep;
    state.settings.budget = { daily: 1000, allocMode: "amount", allocations: { "Food & Mess": 300 } };
  });

  await test("split a bill: equal (I paid), friend paid, custom mismatch blocked", () => {
    const ym = today.slice(0, 7);
    const open = (amt, note) => {
      run("openExpenseSheet(null)");
      els["ex-amount"].value = String(amt);
      els["ex-date"].value = ym + "-04";
      els["ex-note"].value = note;
      els["ex-split-on"].checked = true;
      els["ex-split-on"].dispatch("change");
    };
    const addFriend = (n) => { els["ex-split-new"].value = n; els["ex-split-add"].dispatch("click"); };
    const before = state.entries.length;

    open(100, "Pizza");
    addFriend("Rahul"); addFriend("Zoya");
    els["expense-form"].dispatch("submit");
    const pizza = state.entries.filter(e => e.splitId && /Pizza/.test(e.note));
    assert.strictEqual(pizza.length, 3);
    const exp = pizza.find(e => e.kind === "expense");
    assert.strictEqual(exp.amount, 33.34); // leftover paisa goes to the payer (me)
    assert.strictEqual(pizza.filter(e => e.kind === "lent").reduce((a, e) => a + e.amount, 0), 66.66);
    assert.strictEqual(new Set(pizza.map(e => e.splitId)).size, 1);
    assert.strictEqual(balance("Zoya").balance, -46.67); // -80 from the earlier CSV import + 33.33 lent now

    open(300, "Cab");
    addFriend("Meera");
    els["ex-split-payer"].value = "Meera";
    els["ex-split-payer"].dispatch("change");
    els["expense-form"].dispatch("submit");
    const cab = state.entries.filter(e => e.splitId && /Cab/.test(e.note));
    assert.deepStrictEqual(cab.map(e => e.kind).sort(), ["borrowed", "expense"]);
    assert.strictEqual(cab.find(e => e.kind === "borrowed").person, "Meera");
    assert.strictEqual(cab.find(e => e.kind === "borrowed").amount, 150);

    const count = state.entries.length;
    open(100, "Movie");
    addFriend("Kabir");
    els["ex-split-custom"].dispatch("click");
    els["expense-form"].dispatch("submit"); // custom shares all empty: sum 0 != 100
    assert.strictEqual(state.entries.length, count, "nothing saved on mismatch");
    assert.ok(/warn/.test(els["ex-split-summary"].className));
    assert.ok(/Shares add up/.test(els["ex-split-summary"].textContent), els["ex-split-summary"].textContent);
    assert.ok(els["expense-sheet-overlay"].classList.contains("active"), "sheet stays open");
    run("closeExpenseSheet()");
    assert.ok(state.entries.length > before);
  });

  await test("notifications: native sync cancels old, asks permission once, schedules future dues", async () => {
    const calls = { cancel: 0, schedule: [], perm: 0 };
    let granted = false;
    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: { LocalNotifications: {
        getPending: async () => ({ notifications: [{ id: 7 }] }),
        cancel: async () => { calls.cancel++; },
        checkPermissions: async () => ({ display: granted ? "granted" : "prompt" }),
        requestPermissions: async () => { calls.perm++; granted = true; return { display: "granted" }; },
        schedule: async (o) => { calls.schedule.push(...o.notifications); }
      } }
    };
    const future = new Date(Date.now() + 5 * 864e5);
    const iso = future.getFullYear() + "-" + String(future.getMonth() + 1).padStart(2, "0") + "-" + String(future.getDate()).padStart(2, "0");
    state.entries = [{ id: "n1", kind: "lent", person: "Tara", amount: 400, date: today, dueDate: iso, note: "", tags: [], createdAt: "a", audit: [] }];
    await run("syncNotifications()");
    assert.strictEqual(calls.cancel, 1);
    assert.strictEqual(calls.perm, 1);
    assert.strictEqual(calls.schedule.length, 1);
    assert.ok(/Tara should pay you back/.test(calls.schedule[0].title));
    assert.ok(calls.schedule[0].id > 0 && calls.schedule[0].id < 2147483647);
    assert.strictEqual(calls.schedule[0].schedule.at.getHours(), 9);
    await run("syncNotifications()"); // second run: permission already granted, no re-prompt
    assert.strictEqual(calls.perm, 1);
    // nothing to notify: cancels only
    state.entries = [];
    calls.schedule.length = 0;
    await run("syncNotifications()");
    assert.strictEqual(calls.schedule.length, 0);
    delete window.Capacitor;
    // browser: no plugin, no crash
    await run("syncNotifications()");
  });

  await test("home: scopes, spend trends, budget ring, recent list, quick actions", () => {
    const keep = state.entries;
    const y = today.slice(0, 4);
    state.entries = [
      { id: "h1", kind: "lent", person: "Isha", amount: 2500, date: today, createdAt: new Date().toISOString(), note: "", tags: [], audit: [] },
      { id: "h2", kind: "borrowed", person: "Neel", amount: 500, date: today, createdAt: "2020-01-01T00:00:00Z", note: "", tags: [], audit: [] },
      { id: "h3", kind: "expense", person: null, category: "Food & Mess", amount: 120, date: today, createdAt: new Date().toISOString(), note: "Mess", tags: [], audit: [] },
      { id: "h4", kind: "expense", person: null, category: "Travel", amount: 80, date: run('Ledger.shiftISO("' + today + '", -1)'), createdAt: "2020-01-01T00:00:00Z", note: "", tags: [], audit: [] }
    ];
    state.settings.budget = { daily: 600, allocMode: "amount", allocations: {} };
    run("renderApp()");
    assert.strictEqual(els["hm-total"].textContent, "₹ 2,000");
    assert.strictEqual(els["hm-today"].textContent, "- ₹ 120");
    assert.strictEqual(els["hm-week"].textContent, "- ₹ 200");
    assert.strictEqual(els["hm-today-trend"].textContent, "+50%"); // 120 vs 80 yesterday, rose: flagged "up"
    assert.ok(/up/.test(els["hm-today-trend"].className));
    assert.ok(/stroke-dasharray/.test(els["hm-ring"].innerHTML) && /20%/.test(els["hm-ring"].innerHTML), "ring shows 20%"); // 120 of 600 today
    assert.ok(/₹ 480 left today/.test(els["hm-goal-sub"].textContent), els["hm-goal-sub"].textContent);
    assert.strictEqual(els["hm-recent"].children.length, 4);
    assert.ok(/Mess/.test(els["hm-recent"].children.map(c => c.innerHTML).join("")));
    assert.ok(/- ₹ 2,500/.test(els["hm-recent"].children.map(c => c.innerHTML).join("")), "lent shows as outflow");
    // account/scope dropdown buttons exist in markup; switch scope programmatically
    run('homeScope = "owed"; renderHome()');
    assert.strictEqual(els["hm-total"].textContent, "₹ 2,500");
    assert.ok(els["hm-badge"].hidden, "badge only on net scope");
    run('homeScope = "owe"; renderHome()');
    assert.strictEqual(els["hm-total"].textContent, "₹ 500");
    run('homeScope = "net"; renderHome()');
    // quick actions
    els["hm-lend"].dispatch("click");
    assert.strictEqual(els["form-type"].value, "lent");
    els["hm-borrow"].dispatch("click");
    assert.strictEqual(els["form-type"].value, "borrowed");
    els["hm-add-spend"].dispatch("click");
    assert.ok(els["expense-sheet-overlay"].classList.contains("active"));
    run("closeExpenseSheet()");
    // empty state
    state.entries = [];
    state.settings.budget = { monthly: 0, categories: {} };
    run("renderApp()");
    assert.strictEqual(els["hm-total"].textContent, "₹ 0");
    assert.ok(/Nothing here yet/.test(els["hm-recent"].innerHTML));
    assert.strictEqual(els["hm-goal-title"].textContent, "Set a budget");
    state.entries = keep;
    run("renderApp()");
  });

  await test("header overflow menu (non-Home tabs) opens, closes and exposes export/import", () => {
    els["hd-menu"].hidden = true; // as in the markup (stub elements start without the attribute)
    els["hd-more"].dispatch("click");
    assert.strictEqual(els["hd-menu"].hidden, false);
    assert.strictEqual(els["hd-more"].getAttribute("aria-expanded"), "true");
    els["hd-export"].dispatch("click");
    assert.strictEqual(els["hd-menu"].hidden, true);
    els["hd-more"].dispatch("click");
    els["hd-import"].dispatch("click");
    assert.strictEqual(els["hd-menu"].hidden, true);
    assert.strictEqual(els["hd-more"].getAttribute("aria-expanded"), "false");
  });

  await test("JSON backup: native share writes everything; restore replaces data after confirming", async () => {
    for (let i = 0; i < 10 && run("closeTopLayer(false)"); i++);
    const keep = { e: state.entries, sp: state.splits, rem: state.customReminders, set: state.settings };
    state.entries = [
      { id: "b1", kind: "lent", person: "Rahul", amount: 300, date: today, dueDate: null, note: "", tags: [], splitId: null, createdAt: "a", audit: [] },
      { id: "b2", kind: "expense", category: "Travel", amount: 80, date: today, dueDate: null, note: "", tags: [], splitId: null, createdAt: "a", audit: [] }
    ];
    state.splits = [];
    state.customReminders = [{ id: "rem-b", description: "Pay rent", date: today, priority: "high", completed: false }];
    state.settings = { settingsVersion: 3, budget: { daily: 700, allocMode: "amount", allocations: {} } };
    // native: file is written to cache and shared
    let written = null, shared = null;
    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        Filesystem: { writeFile: async (o) => { written = o; }, getUri: async (o) => ({ uri: "file:///cache/" + o.path }) },
        Share: { share: async (o) => { shared = o; } }
      }
    };
    await run("backupEverything()");
    delete window.Capacitor;
    assert.ok(written.path.startsWith("LedgerFlow_Backup_") && written.path.endsWith(".json") && written.path.length === 33, written.path);
    assert.strictEqual(written.directory, "CACHE");
    assert.ok(shared.url.endsWith(written.path));
    const doc = JSON.parse(written.data);
    assert.strictEqual(doc.app, "LedgerFlow");
    assert.strictEqual(doc.data.entries.length, 2);
    assert.strictEqual(doc.data.reminders.length, 1);
    assert.strictEqual(doc.data.settings.budget.daily, 700);
    // wipe, then restore: cancel keeps the current data, confirm replaces it
    state.entries = []; state.customReminders = []; state.settings = { settingsVersion: 3, budget: Ledger.emptyBudget() };
    run("restoreFromBackup")({ target: { files: [{ text: written.data }] } });
    await tick();
    assert.ok(/2 entries, 1 reminders/.test(els["dlg-message"].textContent), els["dlg-message"].textContent);
    await answerDialog(false);
    assert.strictEqual(state.entries.length, 0, "cancel restores nothing");
    run("restoreFromBackup")({ target: { files: [{ text: written.data }] } });
    await tick();
    await answerDialog(true);
    assert.strictEqual(state.entries.length, 2);
    assert.strictEqual(state.customReminders[0].description, "Pay rent");
    assert.strictEqual(state.settings.budget.daily, 700);
    assert.strictEqual(JSON.parse(store.lf_custom_reminders)[0].id, "rem-b", "persisted");
    assert.strictEqual(JSON.parse(store.lf_entries).length, 2, "persisted");
    // a wrong file is refused with a message and changes nothing
    run("restoreFromBackup")({ target: { files: [{ text: "{\"hello\": 1}" }] } });
    await tick();
    assert.ok(els["dialog-overlay"].classList.contains("active"));
    assert.ok(/isn't a LedgerFlow backup/.test(els["dlg-message"].textContent));
    await answerDialog(true);
    assert.strictEqual(state.entries.length, 2);
    state.entries = keep.e; state.splits = keep.sp; state.customReminders = keep.rem; state.settings = keep.set;
  });

  await test("native storage: saves are mirrored to Preferences; a lost clean-slate flag never wipes v2 data", async () => {
    const prefsStore = {};
    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: { Preferences: {
        get: async ({ key }) => ({ value: key in prefsStore ? prefsStore[key] : null }),
        set: async ({ key, value }) => { prefsStore[key] = value; }
      } }
    };
    const keep = state.entries;
    state.entries = [{ id: "m1", kind: "lent", person: "Rahul", amount: 10, date: today, dueDate: null, note: "", tags: [], splitId: null, createdAt: "a", audit: [] }];
    run("state.save(true)");
    await LFStorage.flush();
    delete window.Capacitor;
    assert.strictEqual(JSON.parse(prefsStore.lf_entries)[0].id, "m1", "entries mirrored");
    assert.ok(Number(prefsStore.lf_saved_at) > 0, "stamp mirrored");
    assert.strictEqual(prefsStore.lf_schema_version, "2");
    // the one-time clean-slate wipe must not touch migrated data, even if its flag is missing
    store.lf_custom_reminders = JSON.stringify([{ id: "keep", description: "Keep me", date: today, priority: "low", completed: false }]);
    delete store.lf_clean_slate_reset_v1;
    const n = run("(() => { const s = new LedgerState(); s.load(); return s.customReminders.length; })()");
    assert.strictEqual(n, 1, "reminders survive");
    assert.strictEqual(store.lf_clean_slate_reset_v1, "true", "flag re-set");
    state.entries = keep;
    run("state.save(true)");
  });

  await test("import dialog: a tap outside the box cancels it and leaves data alone", async () => {
    for (let i = 0; i < 10 && run("closeTopLayer(false)"); i++);
    const keep = state.entries;
    state.entries = [{ id: "im1", kind: "lent", person: "Rahul", amount: 10, date: today, dueDate: null, note: "", tags: [], splitId: null, createdAt: "a", audit: [] }];
    const before = state.entries.length;
    const csv = run("buildCSV()");
    run("importFromCSV")({ target: { files: [{ text: csv }] } });
    await tick();
    assert.ok(els["import-choice-modal"].classList.contains("active"), "dialog open");
    els["import-choice-modal"].dispatch("click", { target: {} }); // a tap inside the box: stays open
    assert.ok(els["import-choice-modal"].classList.contains("active"));
    els["import-choice-modal"].dispatch("click", { target: els["import-choice-modal"] });
    await tick();
    assert.ok(!els["import-choice-modal"].classList.contains("active"), "backdrop closes it");
    assert.strictEqual(state.entries.length, before);
    state.entries = keep;
  });

  await test("native chrome: status bar follows the theme, splash hides; both are no-ops outside the app", async () => {
    const calls = [];
    const rec = (name) => async (o) => { calls.push([name, o]); };
    // browser: nothing to call, nothing throws
    run("applyNativeChrome()"); run("hideSplash()");
    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        StatusBar: { setOverlaysWebView: rec("overlay"), setBackgroundColor: rec("bg"), setStyle: rec("style") },
        SplashScreen: { hide: rec("hide") }
      }
    };
    const keepTheme = state.theme;
    state.theme = "dark";
    run("applyNativeChrome()");
    assert.deepStrictEqual(calls.find(c => c[0] === "bg")[1], { color: "#0d0d0d" });
    assert.deepStrictEqual(calls.find(c => c[0] === "style")[1], { style: "DARK" });
    assert.deepStrictEqual(calls.find(c => c[0] === "overlay")[1], { overlay: false });
    calls.length = 0;
    run("toggleTheme()"); // dark -> light
    assert.strictEqual(state.theme, "light");
    assert.deepStrictEqual(calls.find(c => c[0] === "bg")[1], { color: "#f4f4f5" });
    assert.deepStrictEqual(calls.find(c => c[0] === "style")[1], { style: "LIGHT" });
    run("hideSplash()");
    assert.strictEqual(calls.filter(c => c[0] === "hide").length, 1);
    // a plugin that throws or rejects never breaks the app
    window.Capacitor.Plugins.StatusBar.setStyle = () => { throw new Error("nope"); };
    window.Capacitor.Plugins.SplashScreen.hide = () => Promise.reject(new Error("nope"));
    const origErr = console.error; console.error = () => {};
    run("applyNativeChrome()"); run("hideSplash()");
    console.error = origErr;
    await tick();
    delete window.Capacitor;
    state.theme = keepTheme;
    document.documentElement.setAttribute("data-theme", keepTheme);
  });

  await test("in-app dialog: confirm, alert, Back/backdrop cancel, no stacking, text is not HTML", async () => {
    for (let i = 0; i < 10 && run("closeTopLayer(false)"); i++); // drain layers earlier tests left open
    // confirm resolves true / false
    let p = run("askConfirm('Delete it?', { title: 'Delete?', confirmLabel: 'Delete', danger: true })");
    assert.ok(els["dialog-overlay"].classList.contains("active"));
    assert.strictEqual(els["dlg-title"].textContent, "Delete?");
    assert.strictEqual(els["dlg-ok"].textContent, "Delete");
    assert.strictEqual(els["dlg-cancel"].style.display, "");
    els["dlg-ok"].dispatch("click");
    assert.strictEqual(await p, true);
    assert.ok(!els["dialog-overlay"].classList.contains("active"));
    p = run("askConfirm('x')");
    els["dlg-cancel"].dispatch("click");
    assert.strictEqual(await p, false);
    // Back button and backdrop tap both cancel
    p = run("askConfirm('x')");
    assert.strictEqual(run("handleBackButton()"), "closed");
    assert.strictEqual(await p, false);
    p = run("askConfirm('x')");
    els["dialog-overlay"].dispatch("click", { target: els["dialog-overlay"] });
    assert.strictEqual(await p, false);
    // alert: single OK button, resolves when dismissed
    let done = false;
    p = run("showAlert('Bad file', 'Cannot import')").then(() => { done = true; });
    assert.strictEqual(els["dlg-cancel"].style.display, "none");
    assert.strictEqual(els["dlg-title"].textContent, "Cannot import");
    assert.strictEqual(done, false);
    els["dlg-ok"].dispatch("click");
    await p;
    assert.strictEqual(done, true);
    // a second dialog replaces (cancels) the first; markup in the message stays text
    const first = run("askConfirm('first')");
    const second = run("askConfirm('<img src=x onerror=alert(1)>')");
    assert.strictEqual(await first, false);
    assert.strictEqual(els["dlg-message"].textContent, "<img src=x onerror=alert(1)>");
    assert.strictEqual(els["dlg-message"].innerHTML, "", "never set via innerHTML");
    els["dlg-ok"].dispatch("click");
    assert.strictEqual(await second, true);
    // a dialog opened over another layer is closed first by Back, leaving the layer open
    run("openBudgetSheet()");
    const over = run("askConfirm('over the sheet')");
    run("handleBackButton()");
    assert.strictEqual(await over, false);
    assert.ok(els["budget-sheet-overlay"].classList.contains("active"), "sheet still open");
    run("handleBackButton()");
    assert.ok(!els["budget-sheet-overlay"].classList.contains("active"));
    for (let i = 0; i < 10 && run("closeTopLayer(false)"); i++);
  });

  await test("Back button: closes layers top-down, then goes Home, then exits", () => {
    const cls = (id) => els[id].classList.contains("active");
    ["hm-menu", "hm-scope-menu", "hd-menu"].forEach(id => { els[id].hidden = true; }); // as in the markup
    els["detail-drawer-overlay"].classList.remove("active"); // an earlier test left the drawer open
    els["quick-add-modal"].classList.remove("active"); // ...and Quick Add
    state.entries = [{ id: "bk1", kind: "lent", person: "Rahul", amount: 300, date: today, createdAt: "z", note: "", tags: [], audit: [] }];
    run("renderApp()");
    run("switchTab(\"people\")");
    run("openPersonSheet(\"rahul\")");
    run("openPsForm(\"received\")");
    assert.strictEqual(run("handleBackButton()"), "closed");  // closes the amount form first
    assert.ok(cls("person-sheet-overlay"));
    assert.strictEqual(run("handleBackButton()"), "closed");  // then the sheet
    assert.ok(!cls("person-sheet-overlay"));
    // the entry drawer opens over the person sheet: Back closes the drawer first, then the sheet
    run("openPersonSheet(\"rahul\")");
    run("openDetailDrawer(\"bk1\")");
    assert.ok(cls("detail-drawer-overlay") && cls("person-sheet-overlay"));
    assert.strictEqual(run("handleBackButton()"), "closed");
    assert.ok(!cls("detail-drawer-overlay") && cls("person-sheet-overlay"));
    assert.strictEqual(run("handleBackButton()"), "closed");
    assert.ok(!cls("person-sheet-overlay"));
    // single sheets
    run("openBudgetSheet()");
    assert.strictEqual(run("handleBackButton()"), "closed");
    assert.ok(!cls("budget-sheet-overlay"));
    run("openExpenseSheet(null)");
    assert.strictEqual(run("handleBackButton()"), "closed");
    assert.ok(!cls("expense-sheet-overlay"));
    // import dialog
    els["import-choice-modal"].classList.add("active");
    let cancelled = 0;
    els["btn-import-cancel"].click = () => { cancelled++; els["import-choice-modal"].classList.remove("active"); };
    assert.strictEqual(run("handleBackButton()"), "closed");
    assert.strictEqual(cancelled, 1);
    // no layers: leave the current tab for Home, then exit
    assert.strictEqual(run("handleBackButton()"), "home");
    assert.strictEqual(state.activeTab, "dashboard");
    assert.strictEqual(run("handleBackButton()"), "exit");
  });

  await test("Back button registers only in the native app and exits via the plugin", () => {
    const handlers = [];
    let exited = 0;
    window.Capacitor = { isNativePlatform: () => true, Plugins: { App: { addListener: (n, fn) => handlers.push([n, fn]), exitApp: () => { exited++; } } } };
    run("registerBackButton()");
    assert.strictEqual(handlers.length, 1);
    assert.strictEqual(handlers[0][0], "backButton");
    handlers[0][1]({ canGoBack: false });
    assert.strictEqual(exited, 1); // on Home with nothing open
    delete window.Capacitor;
    run("registerBackButton()"); // browser: no plugin, no throw
    assert.strictEqual(handlers.length, 1);
  });

  await test("phone menus: theme switch works and save status / failure is visible", () => {
    // theme from the header menu and the Home menu
    const start = state.theme;
    els["hd-theme"].dispatch("click");
    assert.notStrictEqual(state.theme, start);
    assert.strictEqual(store.lf_theme, state.theme);
    els["hm-menu-theme"].dispatch("click");
    assert.strictEqual(state.theme, start);

    // save status nodes in both menus
    const nodes = [makeEl("s1"), makeEl("s2")];
    const realQSA = document.querySelectorAll;
    document.querySelectorAll = (sel) => (sel === ".js-save-status" ? nodes : []);
    try {
      run('setSaveStatus("saving")');
      assert.ok(nodes.every(n => n.textContent === "Saving..." && /saving/.test(n.className)));
      run('setSaveStatus("saved")');
      assert.ok(nodes.every(n => n.textContent === "Saved" && !/error|saving/.test(n.className)));
      // a failed save: status text, red dot on both menu buttons, and a long toast
      localStorage.setItem = () => { throw new Error("quota"); };
      run("state.save()");
      assert.ok(nodes.every(n => n.textContent === "Save failed" && /error/.test(n.className)));
      assert.ok(els["hm-menu-btn"].classList.contains("has-error") && els["hd-more"].classList.contains("has-error"));
      assert.ok(/show over/.test(els["toast"].className) && /Could not save/.test(els["toast"].textContent));
    } finally {
      localStorage.setItem = (k, v) => { store[k] = String(v); };
      document.querySelectorAll = realQSA;
    }
    // recovery clears the error state
    run('setSaveStatus("saved")');
    assert.ok(!els["hm-menu-btn"].classList.contains("has-error"));
  });

  await test("split v3: paid-at-table, edit rebuilds, delete cascades, share delete detaches", async () => {
    const keep = state.entries, keepSplits = state.splits;
    state.entries = [{ id: "old1", kind: "lent", person: "Asha", amount: 10, date: today, createdAt: "a", note: "", tags: [], audit: [] }];
    state.splits = [];
    const bal = (n) => (run("Ledger.computeBalances(state.entries, todayLocalISO())").find(p => p.key === n.toLowerCase()) || { balance: 0 }).balance;
    // create: ₹1000 ÷ 4, Zoya paid at the table
    run("openExpenseSheet(null)");
    els["ex-amount"].value = "1000"; els["ex-date"].value = today; els["ex-note"].value = "Dinner";
    els["ex-split-on"].checked = true; els["ex-split-on"].dispatch("change");
    assert.ok(run("splitCandidates()").includes("Asha"), "recent friend offered as a chip");
    ["Rahul", "Asha", "Zoya"].forEach(n => { els["ex-split-new"].value = n; els["ex-split-add"].dispatch("click"); });
    assert.strictEqual(els["ex-split-count"].textContent, "÷ 4");
    const zoyaRow = () => run("splitRows").find(r => r.p === "Zoya");
    assert.strictEqual(zoyaRow().amountEl.textContent, "₹250.00");
    run('exSplit.paid.zoya = true; renderSplit()');
    assert.ok(/Rahul, Asha owe you ₹250.00 each/.test(els["ex-split-summary"].textContent), els["ex-split-summary"].textContent);
    assert.ok(/Zoya paid/.test(els["ex-split-summary"].textContent));
    els["expense-form"].dispatch("submit");
    const rec = state.splits[0];
    assert.ok(rec && rec.participants.find(x => x.name === "Zoya").paidAtBill);
    assert.deepStrictEqual(state.entries.filter(e => e.splitId === rec.id).map(e => e.kind + ":" + (e.person || "me")).sort(),
      ["expense:me", "lent:Asha", "lent:Rahul"]);
    assert.strictEqual(bal("Zoya"), 0, "no debt for Zoya");
    // Rahul pays back ₹100
    state.entries.push({ id: "rp1", kind: "received", person: "Rahul", amount: 100, date: today, createdAt: "z", note: "", tags: [], audit: [] });
    // edit: reopen prefilled, bill becomes ₹1200
    const myExp = state.entries.find(e => e.splitId === rec.id && e.kind === "expense");
    run("openExpenseSheet(" + JSON.stringify(myExp.id) + ")");
    assert.strictEqual(els["ex-title"].textContent, "Edit split");
    assert.strictEqual(Number(els["ex-amount"].value), 1000);
    assert.strictEqual(run("exSplit.friends.length"), 3);
    assert.strictEqual(run("exSplit.paid.zoya"), true, "paid flag restored");
    els["ex-amount"].value = "1200";
    els["expense-form"].dispatch("submit");
    assert.strictEqual(state.splits.length, 1);
    assert.strictEqual(state.splits[0].total, 1200);
    assert.strictEqual(bal("Rahul"), 200, "300 share − 100 already paid");
    assert.strictEqual(bal("Asha"), 310, "300 share + unrelated 10");
    assert.strictEqual(state.entries.filter(e => e.splitId === rec.id && e.kind === "expense")[0].amount, 300);
    // deleting Asha's share alone marks her as paid at the table
    const ashaShare = state.entries.find(e => e.splitId === rec.id && e.person === "Asha");
    assert.ok(/share of the split "Dinner"/.test(run("deleteEntryPrompt")(ashaShare, "Delete?")));
    state.selectedTransactionId = ashaShare.id;
    run("deleteSelectedRecord()");
    assert.strictEqual(state.splits[0].participants.find(x => x.name === "Asha").paidAtBill, true);
    assert.strictEqual(bal("Asha"), 10);
    // deleting my spend removes the whole split, keeps the repayment
    run("openExpenseSheet(" + JSON.stringify(state.entries.find(e => e.splitId === rec.id && e.kind === "expense").id) + ")");
    els["btn-ex-delete"].dispatch("click");
    await tick();
    const asked = els["dlg-message"].textContent;
    assert.ok(/Rahul's share/.test(asked) && /paid back stays/.test(asked), asked);
    assert.ok(/danger|solid/.test(els["dlg-ok"].className), "destructive button styled red");
    await answerDialog(false);
    assert.ok(state.entries.some(e => e.splitId === rec.id), "cancel keeps the split");
    els["btn-ex-delete"].dispatch("click");
    await tick();
    await answerDialog(true);
    assert.strictEqual(state.entries.filter(e => e.splitId === rec.id).length, 0);
    assert.strictEqual(state.splits.length, 0);
    assert.ok(state.entries.some(e => e.id === "rp1"), "repayment kept");
    // legacy split (entries with a splitId but no record): delete still cascades
    state.entries.push(
      { id: "lg1", kind: "expense", category: "Other", amount: 50, date: today, splitId: "split-legacy", createdAt: "a", note: "Old", tags: [], audit: [] },
      { id: "lg2", kind: "lent", person: "Kabir", amount: 50, date: today, splitId: "split-legacy", createdAt: "a", note: "Split: Old", tags: [], audit: [] });
    run('openExpenseSheet("lg1")');
    assert.strictEqual(els["ex-title"].textContent, "Edit spend", "no record → plain edit");
    els["btn-ex-delete"].dispatch("click");
    await tick();
    await answerDialog(true);
    assert.ok(!state.entries.some(e => e.splitId === "split-legacy"));
    state.entries = keep; state.splits = keepSplits;
  });

  await test("Spends analytics: target line + over-target bars, Categories view and drill-down", () => {
    const keep = state.entries, keepB = state.settings.budget;
    const ym = today.slice(0, 7);
    const mk = (id, cat, amt, d) => ({ id, kind: "expense", category: cat, amount: amt, date: ym + "-" + d, createdAt: "x" + id, note: id, tags: [], audit: [] });
    state.entries = [mk("a1", "Food & Mess", 300, "01"), mk("a2", "Travel", 100, "01"), mk("a3", "Food & Mess", 100, "02")];
    state.settings.budget = { daily: 250, allocMode: "amount", allocations: {} };
    run("spendsView.view = 'overview'; spendsView.category = null; spendsView.mode = 'month'; spendsView.year = " + Number(today.slice(0, 4)) + "; spendsView.month = " + (Number(today.slice(5, 7)) - 1) + "; renderSpends()");
    assert.ok(/ref-line/.test(els["sp-bars"].innerHTML) && els["sp-bars"].innerHTML.includes("₹250/day"), "target line");
    assert.strictEqual((els["sp-bars"].innerHTML.split("var(--hm-red").length - 1), 1, "day 1 (₹400) is over ₹250");
    els["sp-bars"].dispatch("click", { target: { getAttribute: () => "0" } });
    assert.ok(/₹150[.]00 over target/.test(els["sp-readout"].textContent), els["sp-readout"].textContent);
    els["sp-bars"].dispatch("click", { target: { getAttribute: () => "1" } });
    assert.ok(/₹150[.]00 under target/.test(els["sp-readout"].textContent), els["sp-readout"].textContent);
    assert.strictEqual(els["sp-cat-panel"].style.display, "none");
    els["sp-view-categories"].dispatch("click");
    assert.strictEqual(els["sp-bars-panel"].style.display, "none");
    assert.strictEqual(els["sp-cat-panel"].style.display, "");
    assert.ok(els["sp-view-categories"].classList.contains("active"));
    const rows = els["sp-cat-rows"].children;
    assert.strictEqual(rows.length, 2);
    assert.ok(/Food &amp; Mess/.test(rows[0].innerHTML) && /80% of spend/.test(rows[0].innerHTML) && rows[0].innerHTML.includes("₹400.00"), rows[0].innerHTML);
    assert.ok(rows[0].innerHTML.includes("/day · 2 spends"));
    els["sp-cat-rows"].dispatch("click", { target: { getAttribute: () => "Travel" } });
    assert.strictEqual(run("spendsView.category"), "Travel");
    assert.strictEqual(els["sp-filter-chip"].hidden, false);
    assert.ok(/Travel/.test(els["sp-filter-chip"].textContent));
    assert.strictEqual(els["sp-list"].children.filter(c => c.className === "sp-row").length, 1, "only Travel spends listed");
    assert.ok(els["sp-donut"].innerHTML.includes('stroke-opacity=".28"'), "other slices dimmed");
    els["sp-cat-rows"].dispatch("click", { target: { getAttribute: () => "Travel" } });
    assert.strictEqual(run("spendsView.category"), null, "tap again clears");
    els["sp-cat-rows"].dispatch("click", { target: { getAttribute: () => "Travel" } });
    els["sp-filter-chip"].dispatch("click");
    assert.strictEqual(els["sp-filter-chip"].hidden, true, "chip clears");
    els["sp-cat-rows"].dispatch("click", { target: { getAttribute: () => "Travel" } });
    els["sp-view-overview"].dispatch("click");
    assert.strictEqual(run("spendsView.category"), null, "leaving Categories clears the filter");
    assert.strictEqual(els["sp-bars-panel"].style.display, "");
    els["sp-mode-year"].dispatch("click");
    assert.ok(els["sp-bars"].innerHTML.includes("≈ ₹7600/month"), "year view: average-month line");
    els["sp-mode-month"].dispatch("click");
    state.entries = keep; state.settings.budget = keepB;
    run("renderSpends()");
  });

  await test("v3 storage: v2 monthly budget migrates on load; split records persist", () => {
    const keepSettings = store.lf_settings;
    store.lf_settings = JSON.stringify({ budget: { monthly: 31000, categories: { "Food & Mess": 15500 } } });
    run("state.load()");
    const dim = run("Ledger.daysInMonth(new Date().getFullYear(), new Date().getMonth())");
    assert.strictEqual(state.settings.settingsVersion, 3);
    assert.strictEqual(state.settings.budget.daily, Math.floor(31000 / dim));
    assert.strictEqual(state.settings.budget.legacyMonthly.monthly, 31000, "v2 values kept as backup");
    assert.strictEqual(JSON.parse(store.lf_settings).settingsVersion, 3, "converted settings written once");
    // split records saved alongside entries
    assert.ok(Array.isArray(state.splits));
    state.splits.push({ id: "split-x", participants: [] });
    run("state.save(true)");
    assert.strictEqual(JSON.parse(store.lf_splits).slice(-1)[0].id, "split-x");
    run("state.load()");
    assert.ok(state.splits.some(x => x.id === "split-x"));
    store.lf_settings = keepSettings;
    run("state.load()");
  });

  await test("day rollover: re-renders when the local date changes (midnight / resume)", () => {
    const RealDate = Date;
    globalThis.__realRender = run("renderApp");
    try {
      run("renderApp = function () { globalThis.__renders = (globalThis.__renders || 0) + 1; }");
      globalThis.__renders = 0;
      run("refreshIfNewDay()");
      assert.strictEqual(globalThis.__renders, 0, "same day: nothing to do");
      // jump the clock to tomorrow 00:00:05 local
      const t = new RealDate(); const next = new RealDate(t.getFullYear(), t.getMonth(), t.getDate() + 1, 0, 0, 5).getTime();
      global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(next); } static now() { return next; } };
      run("refreshIfNewDay()");
      assert.strictEqual(globalThis.__renders, 1, "new day: re-rendered");
      run("refreshIfNewDay()");
      assert.strictEqual(globalThis.__renders, 1, "only once per new day");
      assert.ok(run("Ledger.msUntilNextLocalMidnight(new Date())") > 23 * 3600 * 1000);
    } finally {
      global.Date = RealDate;
      run("renderApp = globalThis.__realRender");
      run("renderedDay = todayLocalISO()");
    }
  });

  await test("reload from storage keeps entries", () => {
    run("state.save(true)");
    const saved = JSON.parse(store.lf_entries);
    assert.strictEqual(saved.length, state.entries.length);
  });

  console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
  setTimeout(() => process.exit(process.exitCode || 0), 600);
})();
