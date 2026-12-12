// Run with: node tests/ledger.test.js
const assert = require("assert");
const L = require("../www/js/ledger.js");

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok  " + name); }
  catch (err) { console.error("FAIL  " + name + "\n      " + err.message); process.exitCode = 1; }
}

let seq = 0;
const e = (kind, person, amount, date, extra = {}) =>
  ({ id: "t" + (++seq), kind, person, amount, date, createdAt: `2026-01-01T00:00:${String(seq).padStart(2, "0")}Z`, ...extra });

const balanceOf = (entries, name, today) =>
  L.computeBalances(entries, today).find(p => p.key === L.personKey(name));

console.log("ledger.js");

test("chunked repayments net into one balance", () => {
  const list = [
    e("lent", "Rahul", 1000, "2026-10-01"),
    e("received", "Rahul", 300, "2026-10-15"),
    e("received", "rahul ", 200, "2026-11-02"),
    e("lent", "Rahul", 150, "2026-11-20")
  ];
  assert.strictEqual(balanceOf(list, "Rahul").balance, 650);
});

test("overpayment flips the direction", () => {
  const list = [e("lent", "Asha", 500, "2026-10-01"), e("received", "Asha", 700, "2026-10-05")];
  assert.strictEqual(balanceOf(list, "Asha").balance, -200);
});

test("borrowing and repaying in chunks", () => {
  const list = [e("borrowed", "Dev", 900, "2026-09-01"), e("repaid", "Dev", 450, "2026-09-10"), e("repaid", "Dev", 450.5, "2026-09-20")];
  assert.strictEqual(balanceOf(list, "Dev").balance, 0.5);
});

test("paise arithmetic has no float drift", () => {
  const list = [];
  for (let i = 0; i < 10; i++) list.push(e("lent", "Zoe", 0.1, "2026-01-0" + (i % 9 + 1)));
  assert.strictEqual(balanceOf(list, "Zoe").balance, 1);
});

test("overdue only while the due loan is still unpaid (FIFO)", () => {
  const today = "2026-12-10";
  const list = [
    e("lent", "Kiran", 400, "2026-10-01", { dueDate: "2026-11-01" }),
    e("lent", "Kiran", 300, "2026-11-15", { dueDate: "2027-01-01" })
  ];
  assert.strictEqual(balanceOf(list, "Kiran", today).overdue, true);
  list.push(e("received", "Kiran", 400, "2026-12-01")); // pays off the oldest (overdue) loan
  const k = balanceOf(list, "Kiran", today);
  assert.strictEqual(k.balance, 300);
  assert.strictEqual(k.overdue, false);
  assert.strictEqual(k.nextDue, "2027-01-01");
});

test("expenses never affect people", () => {
  const list = [e("expense", null, 250, "2026-12-01", { category: "Food & Mess" }), e("lent", "Ana", 100, "2026-12-01")];
  const all = L.computeBalances(list);
  assert.strictEqual(all.length, 1);
  assert.strictEqual(all[0].balance, 100);
});

test("lendingTotals sums both directions", () => {
  const list = [e("lent", "A", 300, "2026-12-01"), e("borrowed", "B", 120, "2026-12-01"), e("lent", "C", 50, "2026-12-01"), e("received", "C", 50, "2026-12-02")];
  assert.deepStrictEqual(L.lendingTotals(list, "2026-12-10"), { owedToMe: 300, iOwe: 120, overdueCount: 0 });
});

test("personTimeline gives newest first with running balance", () => {
  const list = [e("lent", "Meera", 1000, "2026-10-01"), e("received", "Meera", 300, "2026-10-15"), e("received", "Meera", 200, "2026-11-02")];
  const t = L.personTimeline(list, "meera");
  assert.deepStrictEqual(t.map(x => x.balanceAfter), [500, 700, 1000]);
  assert.strictEqual(t[0].entry.amount, 200);
});

test("migrateV1 converts paid, overdue and partial records", () => {
  const v1 = [
    { id: "tx-1", name: "Sam", type: "lent", amount: 500, date: "2026-08-01", status: "paid", description: "lunch", tags: ["General"] },
    { id: "tx-2", name: "Sam", type: "lent", amount: 200, date: "2026-09-01", status: "overdue", tags: ["Food"] },
    { id: "tx-3", name: "Lee", type: "borrowed", amount: 300, date: "2026-09-05", status: "partial" },
    { id: "tx-4", name: "", type: "lent", amount: 50, date: "2026-09-05", status: "pending" },
    { id: "tx-5", name: "Bad", type: "", amount: 50, date: "2026-09-05", status: "pending" }
  ];
  const out = L.migrateV1(v1);
  assert.strictEqual(out.length, 4);
  const settle = out.find(x => x.id === "tx-1-settle");
  assert.strictEqual(settle.kind, "received");
  assert.strictEqual(out.find(x => x.id === "tx-2").dueDate, "2026-09-01");
  assert.deepStrictEqual(out.find(x => x.id === "tx-1").tags, []);
  assert.ok(/partially paid/.test(out.find(x => x.id === "tx-3").note));
  const today = "2026-12-10";
  assert.strictEqual(balanceOf(out, "Sam", today).balance, 200);
  assert.strictEqual(balanceOf(out, "Sam", today).overdue, true);
  assert.strictEqual(balanceOf(out, "Lee", today).balance, -300);
});

test("equal split: I paid, leftover paise go to me", () => {
  const r = L.splitBill({ total: 100, friends: ["A", "B"], payer: "me", mode: "equal", description: "Pizza", category: "Food & Mess", date: "2026-12-01" });
  assert.ifError(r.error);
  assert.deepStrictEqual(r.shares, { me: 33.34, A: 33.33, B: 33.33 });
  const exp = r.entries.filter(x => x.kind === "expense");
  const lent = r.entries.filter(x => x.kind === "lent");
  assert.strictEqual(exp.length, 1);
  assert.strictEqual(exp[0].amount, 33.34);
  assert.strictEqual(exp[0].category, "Food & Mess");
  assert.strictEqual(lent.length, 2);
  assert.ok(r.entries.every(x => x.splitId === r.entries[0].splitId));
  const sum = Object.values(r.shares).reduce((s, v) => s + L.toPaise(v), 0);
  assert.strictEqual(sum, 10000);
});

test("equal split: a friend paid, I owe them my share", () => {
  const r = L.splitBill({ total: 900, friends: ["Riya", "Om"], payer: "Riya", mode: "equal", description: "Cab", category: "Travel", date: "2026-12-02" });
  assert.ifError(r.error);
  const kinds = r.entries.map(x => x.kind).sort();
  assert.deepStrictEqual(kinds, ["borrowed", "expense"]);
  const b = r.entries.find(x => x.kind === "borrowed");
  assert.strictEqual(b.person, "Riya");
  assert.strictEqual(b.amount, 300);
});

test("custom split must add up exactly", () => {
  const bad = L.splitBill({ total: 500, friends: ["A"], payer: "me", mode: "custom", shares: { me: 200, A: 250 }, date: "2026-12-03" });
  assert.ok(bad.error);
  const ok = L.splitBill({ total: 500, friends: ["A"], payer: "me", mode: "custom", shares: { me: 200, A: 300 }, date: "2026-12-03" });
  assert.ifError(ok.error);
  assert.strictEqual(ok.entries.find(x => x.kind === "lent").amount, 300);
});

test("split without me: I paid for friends only", () => {
  const r = L.splitBill({ total: 200, friends: ["A", "B"], includeMe: false, payer: "me", mode: "equal", date: "2026-12-04" });
  assert.ifError(r.error);
  assert.strictEqual(r.entries.filter(x => x.kind === "expense").length, 0);
  assert.strictEqual(r.entries.filter(x => x.kind === "lent").length, 2);
});

test("split rejects a payer outside the split", () => {
  const r = L.splitBill({ total: 200, friends: ["A"], payer: "Z", mode: "equal", date: "2026-12-04" });
  assert.ok(r.error);
});

test("monthly and yearly spending", () => {
  const list = [
    e("expense", null, 120.5, "2026-12-01", { category: "Food & Mess" }),
    e("expense", null, 80, "2026-12-01", { category: "Travel" }),
    e("expense", null, 40, "2026-12-31", { category: "Food & Mess" }),
    e("expense", null, 999, "2026-11-30", { category: "Shopping" }),
    e("lent", "X", 5000, "2026-12-05")
  ];
  const m = L.monthlySpend(list, 2026, 11);
  assert.strictEqual(m.total, 240.5);
  assert.strictEqual(m.byDay.length, 31);
  assert.strictEqual(m.byDay[0], 200.5);
  assert.strictEqual(m.byDay[30], 40);
  assert.deepStrictEqual(m.byCategory[0], { category: "Food & Mess", amount: 160.5 });
  const y = L.yearlySpend(list, 2026);
  assert.strictEqual(y.total, 1239.5);
  assert.strictEqual(y.byMonth[10], 999);
  assert.strictEqual(y.byMonth[11], 240.5);
  assert.strictEqual(L.categoryTotals(list).length, 3);
});


test("dueNotifications: next open due dates + reminders, sorted and capped", () => {
  const list = [
    e("lent", "Asha", 500, "2026-12-01", { dueDate: "2026-12-20" }),
    e("borrowed", "Dev", 200, "2026-12-02", { dueDate: "2026-12-15" }),
    e("lent", "Old", 100, "2026-11-01", { dueDate: "2026-11-10" }),            // overdue: no future due date
    e("lent", "Done", 100, "2026-12-01", { dueDate: "2026-12-18" }), e("received", "Done", 100, "2026-12-05")
  ];
  const rems = [{ id: "r1", description: "Pay rent", date: "2026-12-12", completed: false }, { id: "r2", description: "x", date: "2026-12-30", completed: true }, { id: "r3", description: "past", date: "2026-12-01" }];
  const n = L.dueNotifications(list, rems, "2026-12-10");
  assert.deepStrictEqual(n.map(x => x.date), ["2026-12-12", "2026-12-15", "2026-12-20"]);
  assert.ok(/Pay Dev back/.test(n[1].title) && /You owe Dev ₹200/.test(n[1].body));
  assert.ok(/Asha should pay/.test(n[2].title) && /₹500/.test(n[2].body));
  assert.strictEqual(L.dueNotifications(list, rems, "2026-12-10", 2).length, 2);
});



test("dashboardStats: net, 30-day change, today and weekly spend with trends", () => {
  const today = "2026-12-10";
  const list = [
    e("lent", "A", 1000, "2026-10-01"), e("received", "A", 200, "2026-11-01"),   // net 800 thirty days ago (Nov 10)
    e("lent", "B", 400, "2026-12-01"), e("borrowed", "C", 100, "2026-12-02"),   // now: 800+400-100 = 1100
    e("expense", null, 50, "2026-12-10", { category: "Food & Mess" }),
    e("expense", null, 30, "2026-12-09", { category: "Travel" }),
    e("expense", null, 70, "2026-12-04"), e("expense", null, 20, "2026-12-03"),  // 4 Dec is inside the 7-day window, 3 Dec is previous week
    e("expense", null, 900, "2026-11-20")
  ];
  const s = L.dashboardStats(list, today);
  assert.strictEqual(s.net, 1100);
  assert.strictEqual(s.netPrev, 800);
  assert.strictEqual(s.netPct, 37.5);
  assert.strictEqual(s.todaySpend, 50);
  assert.strictEqual(s.yesterdaySpend, 30);
  assert.strictEqual(s.weekSpend, 150);       // Dec 4..10
  assert.strictEqual(s.prevWeekSpend, 20);    // Nov 27..Dec 3
  assert.strictEqual(L.dashboardStats([], today).netPct, null);
  assert.strictEqual(L.shiftISO("2026-03-01", -1), "2026-02-28");
  assert.strictEqual(L.shiftISO("2026-12-31", 1), "2027-01-01");
});

// ---------------------------------------------------------------- v3: daily budget, splits, analytics
const x = (amount, date, category, extra = {}) => e("expense", null, amount, date, { category, ...extra });

test("localISO and midnight use the local calendar", () => {
  const late = new Date(2026, 11, 13, 23, 59, 30); // 13 Dec, 23:59:30 local
  assert.strictEqual(L.localISO(late), "2026-12-13");
  assert.strictEqual(L.msUntilNextLocalMidnight(late), 30 * 1000);
  assert.strictEqual(L.localISO(new Date(late.getTime() + L.msUntilNextLocalMidnight(late))), "2026-12-14");
  assert.strictEqual(L.msUntilNextLocalMidnight(new Date(2026, 11, 31, 12, 0, 0)), 12 * 3600 * 1000);
});

test("allocations: amounts, percent with exact rounding, over-limit error", () => {
  let r = L.normalizeAllocations(500, { "Food & Mess": 250, Travel: 150 }, "amount");
  assert.deepStrictEqual(r.allocations, { "Food & Mess": 250, Travel: 150 });
  assert.strictEqual(r.unallocated, 100);
  assert.strictEqual(r.error, null);
  r = L.normalizeAllocations(100, { A: 33.3333, B: 33.3333, C: 33.3334 }, "percent");
  assert.strictEqual(Object.values(r.allocations).reduce((a, b) => a + b, 0).toFixed(2), "100.00");
  assert.strictEqual(r.unallocated, 0);
  r = L.normalizeAllocations(500, { A: 400, B: 130 }, "amount");
  assert.strictEqual(r.over, 30);
  assert.ok(/over the daily budget/.test(r.error));
  assert.ok(L.normalizeAllocations(0, { A: 10 }, "amount").error);
  assert.ok(L.normalizeAllocations(500, { A: -5 }, "amount").error);
});

test("daily budget: only today's spend counts, caps and levels per category", () => {
  const budget = { daily: 500, allocations: { "Food & Mess": 250, Travel: 150 } };
  const list = [
    x(200, "2026-12-13", "Food & Mess"),
    x(60, "2026-12-13", "Food & Mess"),     // food 260 of 250 → over
    x(125, "2026-12-13", "Travel"),         // 125 of 150 → near (83.3%)
    x(40, "2026-12-13", "Shopping"),        // unallocated
    x(999, "2026-12-12", "Food & Mess"),    // yesterday: ignored
    e("lent", "Rahul", 300, "2026-12-13")   // lending is not spending
  ];
  const s = L.dailyBudgetStatus(list, "2026-12-13", budget);
  assert.strictEqual(s.spent, 425);
  assert.strictEqual(s.remaining, 75);
  assert.strictEqual(s.level, "near");
  const food = s.categories.find(c => c.category === "Food & Mess");
  assert.deepStrictEqual([food.spent, food.remaining, food.level], [260, -10, "over"]);
  assert.strictEqual(s.categories.find(c => c.category === "Travel").level, "near");
  assert.deepStrictEqual([s.unallocatedCap, s.unallocatedSpent], [100, 40]);
  // next day starts from zero: no rollover
  const next = L.dailyBudgetStatus(list, "2026-12-14", budget);
  assert.deepStrictEqual([next.spent, next.remaining, next.level], [0, 500, "ok"]);
  // no budget set
  assert.strictEqual(L.dailyBudgetStatus(list, "2026-12-13", null).level, "ok");
});

test("settings migration: monthly → daily, keeps a backup, idempotent", () => {
  const v2 = { budget: { monthly: 15500, categories: { "Food & Mess": 9300, Travel: 9300 } } };
  const m = L.migrateSettings(v2, "2026-12-13"); // 31 days
  assert.strictEqual(m.settingsVersion, 3);
  assert.strictEqual(m.budget.daily, 500);
  const sum = Object.values(m.budget.allocations).reduce((a, b) => a + b, 0);
  assert.ok(sum <= 500 && sum >= 498, "scaled to fit: " + sum);
  assert.deepStrictEqual(m.budget.legacyMonthly, v2.budget);
  assert.deepStrictEqual(L.migrateSettings(m, "2027-02-01"), m);
  assert.deepStrictEqual(L.migrateSettings(null).budget, L.emptyBudget());
  assert.deepStrictEqual(L.migrateSettings({ budget: { monthly: 0, categories: { A: 50 } } }, "2026-12-13").budget.allocations, {});
});

test("split: only my share is spending; paid-at-bill shares create no debt", () => {
  const r = L.splitBill({ total: 1000, friends: ["Rahul", "Asha", "Zoya"], payer: "me", date: "2026-12-13",
    description: "Pizza", category: "Food & Mess", paid: { Zoya: true } });
  const kinds = r.entries.map(x => x.kind + ":" + (x.person || "me") + ":" + x.amount).sort();
  assert.deepStrictEqual(kinds, ["expense:me:250", "lent:Asha:250", "lent:Rahul:250"]);
  assert.ok(r.entries.every(x => x.splitId === r.record.id));
  assert.strictEqual(r.record.participants.find(p => p.name === "Zoya").paidAtBill, true);
  assert.strictEqual(L.monthlySpend(r.entries, 2026, 11).total, 250);
  // friend paid, and I already paid them back at the table → just my expense
  const r2 = L.splitBill({ total: 600, friends: ["Rahul", "Asha"], payer: "Rahul", date: "2026-12-13", paid: { me: true } });
  assert.deepStrictEqual(r2.entries.map(x => x.kind), ["expense"]);
});

test("rebuilding a split swaps its entries but keeps real repayments", () => {
  const first = L.splitBill({ total: 900, friends: ["Rahul", "Asha"], payer: "me", date: "2026-12-10", description: "Cab" });
  let list = first.entries.concat([
    e("received", "Rahul", 100, "2026-12-11"),
    e("lent", "Asha", 50, "2026-12-01")
  ]);
  assert.strictEqual(balanceOf(list, "Rahul").balance, 200);
  const rb = L.rebuildSplit(list, first.record, { total: 1200, friends: ["Rahul", "Asha"], payer: "me", date: "2026-12-10", description: "Cab" });
  assert.strictEqual(rb.error, null);
  assert.strictEqual(rb.record.id, first.record.id);
  assert.strictEqual(rb.record.createdAt, first.record.createdAt);
  assert.strictEqual(L.splitGroup(rb.entries, first.record.id).length, 3);
  assert.strictEqual(balanceOf(rb.entries, "Rahul").balance, 300);  // 400 share − 100 already received
  assert.strictEqual(balanceOf(rb.entries, "Asha").balance, 450);   // 400 + unrelated 50
  const bad = L.rebuildSplit(list, first.record, { total: 0, friends: ["Rahul"], date: "2026-12-10" });
  assert.ok(bad.error && bad.entries === list);
});

test("month series marks days over the daily target", () => {
  const list = [x(600, "2026-12-01", "Travel"), x(500, "2026-12-02", "Travel"), x(100, "2026-12-02", "Other")];
  const s = L.monthSeries(list, 2026, 11, { daily: 500 });
  assert.strictEqual(s.byDay.length, 31);
  assert.deepStrictEqual(s.overIndex, [0, 1]);
  assert.strictEqual(s.total, 1200);
  assert.deepStrictEqual(L.monthSeries(list, 2026, 11, { daily: 0 }).overIndex, []);
});

test("category breakdown: share, daily average over elapsed days, drill-down list", () => {
  const list = [x(300, "2026-12-01", "Food & Mess"), x(100, "2026-12-05", "Food & Mess"), x(100, "2026-12-09", "Travel"), x(50, "2026-11-30", "Travel")];
  const cb = L.categoryBreakdown(list, 2026, 11, "2026-12-10");
  assert.deepStrictEqual(cb.map(c => [c.category, c.amount, c.share, c.dailyAvg, c.count]),
    [["Food & Mess", 400, 80, 40, 2], ["Travel", 100, 20, 10, 1]]);
  assert.strictEqual(L.categoryBreakdown(list, 2026, 10, "2026-12-10")[0].dailyAvg, 1.67); // past month: ÷30
  const food = L.expensesFor(list, 2026, 11, "Food & Mess");
  assert.deepStrictEqual(food.map(z => z.date), ["2026-12-05", "2026-12-01"]);
  assert.strictEqual(L.expensesFor(list, 2026, 11).length, 3);
});

test("year category breakdown and drill-down (month = null)", () => {
  const list = [x(366, "2026-01-01", "Travel"), x(100, "2026-12-05", "Food & Mess"), x(50, "2025-12-31", "Travel")];
  const cb = L.categoryBreakdown(list, 2026, null, "2026-01-10"); // 10 days elapsed
  assert.deepStrictEqual(cb.map(c => [c.category, c.amount, c.dailyAvg]), [["Travel", 366, 36.6], ["Food & Mess", 100, 10]]);
  assert.strictEqual(L.categoryBreakdown(list, 2026, null, "2027-03-01")[0].dailyAvg, 1.00); // past year: ÷365
  assert.strictEqual(L.expensesFor(list, 2026, null, "Travel").length, 1);
  assert.strictEqual(L.expensesFor(list, 2026, null).length, 2);
});

test("backup: build then parse round-trips entries, splits, reminders and settings", () => {
  const rec = L.splitBill({ total: 300, friends: ["Asha"], payer: "me", description: "Dinner", date: "2026-09-10", id: "sp1" });
  const data = {
    entries: rec.entries,
    splits: [rec.record],
    reminders: [{ id: "rem-1", description: "Pay rent", date: "2026-09-30", priority: "high", completed: false }],
    settings: { settingsVersion: 3, budget: { daily: 500, allocMode: "amount", allocations: { Travel: 100 } } }
  };
  const text = JSON.stringify(L.buildBackup(data, "2026-09-11T00:00:00.000Z"));
  const out = L.parseBackup(text, "2026-09-11");
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.skipped, 0);
  assert.deepStrictEqual(out.counts, { entries: rec.entries.length, splits: 1, reminders: 1 });
  assert.strictEqual(out.data.settings.budget.daily, 500);
  assert.strictEqual(out.data.reminders[0].priority, "high");
  assert.deepStrictEqual(out.data.entries.map(e => [e.id, e.kind, e.amount, e.splitId]), rec.entries.map(e => [e.id, e.kind, e.amount, e.splitId]));
  assert.strictEqual(out.data.splits[0].id, "sp1");
  // balances identical after the round trip
  assert.deepStrictEqual(L.computeBalances(out.data.entries, "2026-09-11"), L.computeBalances(rec.entries, "2026-09-11"));
});

test("backup: rejects non-backups, bad JSON and newer versions; keeps a BOM-prefixed file", () => {
  assert.strictEqual(L.parseBackup("not json", "2026-09-11").ok, false);
  assert.strictEqual(L.parseBackup("[]", "2026-09-11").ok, false);
  assert.strictEqual(L.parseBackup(JSON.stringify({ app: "Other", backupVersion: 1, data: { entries: [] } }), "2026-09-11").ok, false);
  const newer = L.parseBackup(JSON.stringify({ app: "LedgerFlow", backupVersion: 99, data: { entries: [] } }), "2026-09-11");
  assert.strictEqual(newer.ok, false);
  assert.ok(/newer/.test(newer.error));
  assert.strictEqual(L.parseBackup(JSON.stringify({ app: "LedgerFlow", backupVersion: 1, data: {} }), "2026-09-11").ok, false);
  const bom = "\uFEFF" + JSON.stringify(L.buildBackup({ entries: [] }, "x"));
  assert.strictEqual(L.parseBackup(bom, "2026-09-11").ok, true);
});

test("backup: bad rows are dropped and counted, ids are made unique, text is coerced", () => {
  const doc = L.buildBackup({
    entries: [
      { id: "a", kind: "lent", person: "Rahul", amount: 100, date: "2026-09-01" },
      { id: "a", kind: "expense", amount: 50, date: "2026-09-02", category: "Nonsense", tags: "x" },
      { id: "c", kind: "sideways", person: "X", amount: 5, date: "2026-09-01" },
      { id: "d", kind: "lent", person: "", amount: 5, date: "2026-09-01" },
      { id: "e", kind: "lent", person: "Y", amount: -5, date: "2026-09-01" },
      { id: "f", kind: "lent", person: "Y", amount: 5, date: "2026-02-31" },
      null, "junk"
    ],
    splits: [{ id: "ok1", participants: [{ name: " Asha ", share: "25.5" }] }, { id: "bad id!", participants: [] }, { id: "ok1", participants: [] }],
    reminders: [{ description: "", date: "2026-09-01" }, { id: "r", description: "Call", date: "2026-09-05", priority: "urgent" }]
  }, "x");
  const out = L.parseBackup(JSON.stringify(doc), "2026-09-11");
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.data.entries.length, 2);
  assert.strictEqual(new Set(out.data.entries.map(e => e.id)).size, 2, "duplicate id regenerated");
  const exp = out.data.entries.find(e => e.kind === "expense");
  assert.strictEqual(exp.category, "Other");
  assert.strictEqual(exp.person, null);
  assert.deepStrictEqual(exp.tags, []);
  assert.strictEqual(out.data.splits.length, 1);
  assert.deepStrictEqual(out.data.splits[0].participants, [{ name: "Asha", share: 25.5, paidAtBill: false }]);
  assert.strictEqual(out.data.reminders.length, 1);
  assert.strictEqual(out.data.reminders[0].priority, "medium");
  assert.strictEqual(out.skipped, 6 + 2 + 1, "6 entries (4 invalid kinds/values + 2 non-objects), 2 splits, 1 reminder");
});

test("backup: a v2 monthly budget inside a backup is migrated to a daily one", () => {
  const doc = L.buildBackup({ entries: [], settings: { budget: { monthly: 3000, categories: {} } } }, "x");
  const out = L.parseBackup(JSON.stringify(doc), "2026-09-11"); // September has 30 days
  assert.strictEqual(out.data.settings.budget.daily, 100);
  assert.strictEqual(out.data.settings.settingsVersion, 3);
});

console.log(`
${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
