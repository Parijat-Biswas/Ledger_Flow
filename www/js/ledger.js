/**
 * LedgerFlow v2 — pure ledger logic (no DOM).
 *
 * Every movement of money is an "entry":
 *   { id, kind, person, category, amount, date, dueDate, note, tags, splitId, createdAt, audit }
 *   kind: "lent" | "borrowed" | "received" (they paid me back) | "repaid" (I paid them back) | "expense"
 *
 * A person's balance is derived, never stored: positive = they owe me.
 *   balance = Σlent − Σreceived − Σborrowed + Σrepaid
 *
 * Loaded as a plain <script> (globals on window) and as a CommonJS module under Node for tests.
 * All arithmetic is done in integer paise to avoid floating-point drift.
 */
(function (root) {
  "use strict";

  const SCHEMA_VERSION = 2;
  const ENTRY_KINDS = ["lent", "borrowed", "received", "repaid", "expense"];
  const LENDING_KINDS = ["lent", "borrowed", "received", "repaid"];
  const EXPENSE_CATEGORIES = [
    "Food & Mess", "Café & Snacks", "Travel", "Rent & Hostel", "Books & Supplies",
    "Recharge & Subscriptions", "Fun & Outings", "Shopping", "Other"
  ];
  const KIND_LABELS = {
    lent: "Lent", borrowed: "Borrowed", received: "Got paid back", repaid: "Paid back", expense: "Spent"
  };

  const toPaise = (amount) => Math.round((Number(amount) || 0) * 100);
  const fromPaise = (paise) => Math.round(paise) / 100;
  const personKey = (name) => String(name || "").trim().toLowerCase();
  const isLending = (e) => !!e && LENDING_KINDS.includes(e.kind);
  const isExpense = (e) => !!e && e.kind === "expense";

  // Unique ids: a real UUID (crypto.randomUUID, or 128 random bits from getRandomValues) with a short prefix.
  // Falls back to time + counter + Math.random only where no crypto exists. Always matches /^[w-]{1,64}$/.
  let idCounter = 0;
  function randomToken() {
    const c = root.crypto;
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
    if (c && typeof c.getRandomValues === "function") {
      const b = c.getRandomValues(new Uint8Array(16));
      return Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
    }
    idCounter = (idCounter + 1) % 1e6;
    return `${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  }
  function newId(prefix = "e") {
    return `${prefix}-${randomToken()}`;
  }

  /** Chronological order: date, then creation time, then id (stable). */
  function compareEntries(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    const ca = a.createdAt || "", cb = b.createdAt || "";
    if (ca !== cb) return ca < cb ? -1 : 1;
    return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
  }

  /** Signed effect on "they owe me", in paise. */
  function signedPaise(e) {
    const p = toPaise(e.amount);
    switch (e.kind) {
      case "lent": return p;
      case "repaid": return p;
      case "borrowed": return -p;
      case "received": return -p;
      default: return 0;
    }
  }

  /**
   * Walk one person's entries in order and keep FIFO queues of open debts, so we know
   * which loans (and their due dates) are still unpaid after chunked repayments.
   */
  function settlePerson(entries) {
    const owedToMe = []; // { paise, dueDate }
    const owedByMe = [];
    const consume = (queue, paise) => {
      while (paise > 0 && queue.length) {
        const head = queue[0];
        const take = Math.min(head.paise, paise);
        head.paise -= take;
        paise -= take;
        if (head.paise === 0) queue.shift();
      }
      return paise;
    };
    for (const e of [...entries].sort(compareEntries)) {
      const p = toPaise(e.amount);
      if (p <= 0) continue;
      if (e.kind === "lent" || e.kind === "repaid") {
        const rest = consume(owedByMe, p);
        if (rest > 0) owedToMe.push({ paise: rest, dueDate: e.kind === "lent" ? (e.dueDate || null) : null });
      } else if (e.kind === "borrowed" || e.kind === "received") {
        const rest = consume(owedToMe, p);
        if (rest > 0) owedByMe.push({ paise: rest, dueDate: e.kind === "borrowed" ? (e.dueDate || null) : null });
      }
    }
    return { owedToMe, owedByMe };
  }

  /**
   * One summary per person, sorted by largest outstanding amount.
   * @returns {Array<{key, name, balance, entryCount, lastDate, overdue, nextDue}>}
   */
  function computeBalances(entries, today) {
    const groups = new Map();
    for (const e of entries || []) {
      if (!isLending(e)) continue;
      const key = personKey(e.person);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    const result = [];
    for (const [key, list] of groups) {
      list.sort(compareEntries);
      const latest = list[list.length - 1];
      const { owedToMe, owedByMe } = settlePerson(list);
      const balancePaise = owedToMe.reduce((s, x) => s + x.paise, 0) - owedByMe.reduce((s, x) => s + x.paise, 0);
      const open = [...owedToMe, ...owedByMe].filter(x => x.dueDate);
      const overdue = !!today && open.some(x => x.dueDate < today);
      const upcoming = open.map(x => x.dueDate).filter(d => !today || d >= today).sort();
      result.push({
        key,
        name: String(latest.person).trim(),
        balance: fromPaise(balancePaise),
        entryCount: list.length,
        lastDate: latest.date,
        overdue,
        nextDue: upcoming[0] || null
      });
    }
    result.sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance) || a.name.localeCompare(b.name));
    return result;
  }

  /** Totals across everyone: what you're owed and what you owe (both positive numbers). */
  function lendingTotals(entries, today) {
    let owed = 0, owe = 0, overdueCount = 0;
    for (const p of computeBalances(entries, today)) {
      if (p.balance > 0) owed += toPaise(p.balance);
      else if (p.balance < 0) owe += toPaise(-p.balance);
      if (p.overdue) overdueCount++;
    }
    return { owedToMe: fromPaise(owed), iOwe: fromPaise(owe), overdueCount };
  }

  /** A person's entries, newest first, each with the running balance after it. */
  function personTimeline(entries, name) {
    const key = personKey(name);
    const list = (entries || []).filter(e => isLending(e) && personKey(e.person) === key).sort(compareEntries);
    let running = 0;
    const out = list.map(e => {
      running += signedPaise(e);
      return { entry: e, balanceAfter: fromPaise(running) };
    });
    return out.reverse();
  }

  /** Convert v1 transactions ({name, type, amount, status, ...}) into v2 entries. */
  function migrateV1(transactions) {
    const out = [];
    const now = new Date().toISOString();
    for (const t of transactions || []) {
      if (!t || (t.type !== "lent" && t.type !== "borrowed")) continue;
      const amount = Number(t.amount) || 0;
      if (amount <= 0 || !String(t.name || "").trim()) continue;
      const date = /^\d{4}-\d{2}-\d{2}$/.test(t.date) ? t.date : now.slice(0, 10);
      const notes = [t.description || ""];
      if (t.status === "partial") notes.push("(was marked partially paid in v1; amount paid unknown)");
      const audit = Array.isArray(t.audit) ? t.audit.slice() : [];
      audit.unshift({ time: now, text: "Migrated from LedgerFlow v1." });
      out.push({
        id: t.id || newId("e"),
        kind: t.type,
        person: String(t.name).trim(),
        category: null,
        amount,
        date,
        dueDate: t.status === "overdue" ? date : null,
        note: notes.filter(Boolean).join(" "),
        tags: Array.isArray(t.tags) ? t.tags.filter(x => x && x !== "General") : [],
        splitId: null,
        createdAt: now,
        audit
      });
      if (t.status === "paid") {
        out.push({
          id: (t.id || newId("e")) + "-settle",
          kind: t.type === "lent" ? "received" : "repaid",
          person: String(t.name).trim(),
          category: null,
          amount,
          date,
          dueDate: null,
          note: "Settled (migrated)",
          tags: [],
          splitId: null,
          createdAt: now + "~",
          audit: [{ time: now, text: "Created by v1 migration (record was marked paid)." }]
        });
      }
    }
    return out;
  }

  /**
   * Split a bill.
   * @param {object} opts
   *   total: number (₹), friends: string[], includeMe: boolean,
   *   payer: "me" | friend name, mode: "equal" | "custom",
   *   shares: { me?: number, [friend]: number } (custom mode, ₹),
   *   description, category, date
   * @returns {{ entries: object[], shares: Object<string, number>, error?: string }}
   */
  function splitBill(opts) {
    const total = toPaise(opts.total);
    const friends = [...new Set((opts.friends || []).map(f => String(f).trim()).filter(Boolean))];
    const includeMe = opts.includeMe !== false;
    const payer = opts.payer && opts.payer !== "me" ? String(opts.payer).trim() : "me";
    const people = (includeMe ? ["me"] : []).concat(friends);

    if (total <= 0) return { entries: [], shares: {}, error: "Enter the bill amount." };
    if (friends.length === 0) return { entries: [], shares: {}, error: "Pick at least one friend to split with." };
    if (payer !== "me" && !friends.some(f => personKey(f) === personKey(payer))) {
      return { entries: [], shares: {}, error: "Whoever paid must be part of the split." };
    }

    const sharesPaise = {};
    if (opts.mode === "custom") {
      let sum = 0;
      for (const p of people) {
        const v = toPaise((opts.shares || {})[p]);
        if (v < 0) return { entries: [], shares: {}, error: "Shares can't be negative." };
        sharesPaise[p] = v;
        sum += v;
      }
      if (sum !== total) {
        return { entries: [], shares: {}, error: `Shares add up to ₹${fromPaise(sum).toFixed(2)}, not ₹${fromPaise(total).toFixed(2)}.` };
      }
    } else {
      const base = Math.floor(total / people.length);
      let leftover = total - base * people.length;
      for (const p of people) sharesPaise[p] = base;
      // Leftover paise go to the payer when they're in the split, otherwise to the first person.
      const absorb = people.find(p => personKey(p) === personKey(payer)) || people[0];
      sharesPaise[absorb] += leftover;
    }

    const splitId = opts.id || newId("split");
    // Shares settled at the table create no debt entry. Keys: friend names, or "me" (I already paid the payer).
    const paidSet = new Set(Object.entries(opts.paid || {}).filter(([, v]) => v).map(([k]) => personKey(k)));
    const date = opts.date;
    const desc = String(opts.description || "").trim() || "Shared bill";
    const now = new Date().toISOString();
    const make = (kind, person, paise, extra = {}) => ({
      id: newId("e"), kind, person, category: null, amount: fromPaise(paise), date,
      dueDate: null, note: `Split: ${desc}`, tags: [], splitId, createdAt: now,
      audit: [{ time: now, text: `Created by bill split "${desc}" (₹${fromPaise(total).toFixed(2)}).` }],
      ...extra
    });

    const entries = [];
    const mine = includeMe ? sharesPaise.me : 0;
    if (mine > 0) {
      entries.push(make("expense", null, mine, { category: opts.category || "Other", note: desc }));
    }
    if (payer === "me") {
      for (const f of friends) {
        if (sharesPaise[f] > 0 && !paidSet.has(personKey(f))) entries.push(make("lent", f, sharesPaise[f]));
      }
    } else if (mine > 0 && !paidSet.has("me")) {
      entries.push(make("borrowed", payer, mine));
    }

    const shares = {};
    for (const p of people) shares[p] = fromPaise(sharesPaise[p]);
    const record = {
      id: splitId, description: desc, category: opts.category || "Other", date, total: fromPaise(total),
      payer, includeMe, mode: opts.mode === "custom" ? "custom" : "equal",
      participants: people.map(p => ({ name: p, share: shares[p], paidAtBill: paidSet.has(personKey(p)) })),
      createdAt: opts.createdAt || now, updatedAt: now
    };
    return { entries, shares, record };
  }

  const daysInMonth = (year, month) => new Date(year, month + 1, 0).getDate(); // month: 0-11

  function categoryTotalsFrom(map) {
    return Object.entries(map)
      .map(([category, paise]) => ({ category, amount: fromPaise(paise) }))
      .filter(x => x.amount > 0)
      .sort((a, b) => b.amount - a.amount);
  }

  /** Spending for one month (month 0-11). */
  function monthlySpend(entries, year, month) {
    const prefix = `${year}-${String(month + 1).padStart(2, "0")}-`;
    const byDay = new Array(daysInMonth(year, month)).fill(0);
    const byCat = {};
    let total = 0;
    for (const e of entries || []) {
      if (!isExpense(e) || !String(e.date).startsWith(prefix)) continue;
      const p = toPaise(e.amount);
      const day = Number(e.date.slice(8, 10));
      if (day >= 1 && day <= byDay.length) byDay[day - 1] += p;
      const cat = e.category || "Other";
      byCat[cat] = (byCat[cat] || 0) + p;
      total += p;
    }
    return { total: fromPaise(total), byDay: byDay.map(fromPaise), byCategory: categoryTotalsFrom(byCat) };
  }

  /** Spending for one calendar year. */
  function yearlySpend(entries, year) {
    const byMonth = new Array(12).fill(0);
    const byCat = {};
    let total = 0;
    for (const e of entries || []) {
      if (!isExpense(e) || !String(e.date).startsWith(`${year}-`)) continue;
      const p = toPaise(e.amount);
      const m = Number(e.date.slice(5, 7)) - 1;
      if (m >= 0 && m < 12) byMonth[m] += p;
      const cat = e.category || "Other";
      byCat[cat] = (byCat[cat] || 0) + p;
      total += p;
    }
    return { total: fromPaise(total), byMonth: byMonth.map(fromPaise), byCategory: categoryTotalsFrom(byCat) };
  }

  /** Category totals for any list of entries (expenses only). */
  function categoryTotals(entries) {
    const byCat = {};
    for (const e of entries || []) {
      if (!isExpense(e)) continue;
      const cat = e.category || "Other";
      byCat[cat] = (byCat[cat] || 0) + toPaise(e.amount);
    }
    return categoryTotalsFrom(byCat);
  }


  /**
   * Upcoming due-date alerts: one per person with an open loan (their next due date, today or later)
   * plus every unfinished custom reminder dated today or later. Sorted by date, capped at `limit`.
   * Pure data; the app turns each into a 9:00 local notification.
   */
  function dueNotifications(entries, reminders, today, limit = 60) {
    const out = [];
    for (const p of computeBalances(entries, today)) {
      if (!p.nextDue || p.balance === 0) continue;
      const amt = "₹" + Math.abs(p.balance).toFixed(2).replace(/.00$/, "");
      out.push({
        key: "due:" + p.key + ":" + p.nextDue,
        date: p.nextDue,
        title: p.balance > 0 ? `${p.name} should pay you back` : `Pay ${p.name} back`,
        body: p.balance > 0 ? `${p.name} owes you ${amt}. Due today.` : `You owe ${p.name} ${amt}. Due today.`
      });
    }
    for (const r of reminders || []) {
      if (!r || r.completed || !r.date || r.date < today) continue;
      out.push({ key: "rem:" + r.id, date: r.date, title: "Reminder", body: String(r.description || "") });
    }
    out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.key < b.key ? -1 : 1));
    return out.slice(0, limit);
  }

  /** ISO date shifted by whole days (local calendar, DST-safe). */
  function shiftISO(iso, days) {
    const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)), d = Number(iso.slice(8, 10));
    const dt = new Date(y, m - 1, d + days);
    return dt.getFullYear() + "-" + String(dt.getMonth() + 1).padStart(2, "0") + "-" + String(dt.getDate()).padStart(2, "0");
  }

  /** Expense total (rupees) for dates from..to inclusive. */
  function spendBetween(entries, from, to) {
    let p = 0;
    for (const e of entries || []) {
      if (isExpense(e) && e.date >= from && e.date <= to) p += toPaise(e.amount);
    }
    return fromPaise(p);
  }

  /**
   * Numbers for the Home screen. net = owed to me - I owe. netPct compares net with 30 days ago
   * (null when that was 0, so no made-up percentage). Weekly = the last 7 days including today.
   */
  function dashboardStats(entries, today) {
    const now = lendingTotals(entries, today);
    const past = shiftISO(today, -30);
    const before = lendingTotals((entries || []).filter(e => !isLending(e) || e.date <= past), past);
    const net = fromPaise(toPaise(now.owedToMe) - toPaise(now.iOwe));
    const netPrev = fromPaise(toPaise(before.owedToMe) - toPaise(before.iOwe));
    const netPct = netPrev !== 0 ? Math.round(((net - netPrev) / Math.abs(netPrev)) * 1000) / 10 : null;
    return {
      owedToMe: now.owedToMe, iOwe: now.iOwe, net, netPrev, netPct,
      todaySpend: spendBetween(entries, today, today),
      yesterdaySpend: spendBetween(entries, shiftISO(today, -1), shiftISO(today, -1)),
      weekSpend: spendBetween(entries, shiftISO(today, -6), today),
      prevWeekSpend: spendBetween(entries, shiftISO(today, -13), shiftISO(today, -7))
    };
  }

  // ------------------------------------------------------------------ v3: daily budget, splits, analytics

  const LEVEL_NEAR = 80;
  const levelFor = (pct) => (pct >= 100 ? "over" : pct >= LEVEL_NEAR ? "near" : "ok");

  /** Local-calendar YYYY-MM-DD (never UTC). */
  function localISO(date) {
    const d = date instanceof Date ? date : new Date(date);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  /** Milliseconds until the next local 00:00 (DST-safe: built from calendar parts). */
  function msUntilNextLocalMidnight(now) {
    const n = now instanceof Date ? now : new Date(now);
    return new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1).getTime() - n.getTime();
  }

  function emptyBudget() {
    return { daily: 0, allocMode: "amount", allocations: {} };
  }

  /**
   * Turn what the user typed into rupee allocations and validate them against the daily total.
   * mode "percent": values are % of daily; rounding leftovers (paise) go to the largest category so
   * 100% always equals the daily total exactly.
   */
  function normalizeAllocations(daily, input, mode) {
    const dailyP = Math.max(0, toPaise(daily));
    const out = {};
    let error = null;
    const items = Object.entries(input || {})
      .map(([cat, v]) => [cat, Number(v) || 0])
      .filter(([, v]) => v !== 0);
    if (items.some(([, v]) => v < 0)) error = "Amounts can't be negative.";
    if (mode === "percent") {
      const pctSum = items.reduce((a, [, v]) => a + v, 0);
      let sum = 0;
      for (const [cat, v] of items) { out[cat] = Math.floor((dailyP * v) / 100); sum += out[cat]; }
      if (Math.abs(pctSum - 100) < 1e-9 && items.length) {
        const top = items.slice().sort((a, b) => b[1] - a[1])[0][0];
        out[top] += dailyP - sum;
      }
    } else {
      for (const [cat, v] of items) out[cat] = toPaise(v);
    }
    const allocatedP = Object.values(out).reduce((a, b) => a + b, 0);
    const overP = Math.max(0, allocatedP - dailyP);
    if (!error && dailyP === 0 && allocatedP > 0) error = "Set the daily budget first.";
    else if (!error && overP > 0) error = `Allocations are ₹${fromPaise(overP).toFixed(2)} over the daily budget.`;
    const allocations = {};
    for (const [cat, p] of Object.entries(out)) if (p > 0) allocations[cat] = fromPaise(p);
    return {
      allocations, allocated: fromPaise(allocatedP),
      unallocated: fromPaise(Math.max(0, dailyP - allocatedP)), over: fromPaise(overP), error
    };
  }

  /**
   * Today's budget picture. Spend is counted only for expenses dated dayISO, so the budget
   * "resets" at local midnight simply because the date key changes. Spend in a category with no
   * allocation draws on the unallocated part. Everything counts against the daily total.
   */
  function dailyBudgetStatus(entries, dayISO, budget) {
    const b = budget || emptyBudget();
    const limitP = Math.max(0, toPaise(b.daily));
    const spentBy = {};
    let spentP = 0;
    for (const e of entries || []) {
      if (!isExpense(e) || e.date !== dayISO) continue;
      const p = toPaise(e.amount);
      const cat = e.category || "Other";
      spentBy[cat] = (spentBy[cat] || 0) + p;
      spentP += p;
    }
    const pctOf = (s, l) => (l > 0 ? Math.round((s / l) * 1000) / 10 : 0);
    const allocs = Object.entries(b.allocations || {}).filter(([, v]) => toPaise(v) > 0);
    const allocatedSet = new Set(allocs.map(([c]) => c));
    const categories = allocs.map(([category, v]) => {
      const cap = toPaise(v), s = spentBy[category] || 0, pct = pctOf(s, cap);
      return { category, cap: fromPaise(cap), spent: fromPaise(s), remaining: fromPaise(cap - s), pct, level: levelFor(pct) };
    });
    const allocatedP = allocs.reduce((a, [, v]) => a + toPaise(v), 0);
    const unallocatedCapP = Math.max(0, limitP - allocatedP);
    const unallocatedSpentP = Object.entries(spentBy).filter(([c]) => !allocatedSet.has(c)).reduce((a, [, p]) => a + p, 0);
    const pct = pctOf(spentP, limitP);
    return {
      day: dayISO, limit: fromPaise(limitP), spent: fromPaise(spentP), remaining: fromPaise(limitP - spentP),
      pct, level: limitP > 0 ? levelFor(pct) : "ok", categories,
      unallocatedCap: fromPaise(unallocatedCapP), unallocatedSpent: fromPaise(unallocatedSpentP)
    };
  }

  /**
   * v2 → v3 settings. A v2 monthly budget becomes a daily one (÷ days in the current month,
   * rounded down to whole rupees); the v2 object is kept untouched as budget.legacyMonthly.
   */
  function migrateSettings(raw, today) {
    const fresh = { settingsVersion: 3, budget: emptyBudget() };
    if (!raw || typeof raw !== "object") return fresh;
    if (raw.settingsVersion === 3 && raw.budget && typeof raw.budget === "object") {
      return { ...raw, budget: { ...emptyBudget(), ...raw.budget, allocations: { ...(raw.budget.allocations || {}) } } };
    }
    const old = raw.budget && typeof raw.budget === "object" ? raw.budget : {};
    const t = today || localISO(new Date());
    const dim = daysInMonth(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1);
    const daily = Math.floor((Number(old.monthly) || 0) / dim);
    let allocs = {};
    for (const [cat, lim] of Object.entries(old.categories || {})) {
      const v = Math.floor((Number(lim) || 0) / dim);
      if (v > 0) allocs[cat] = v;
    }
    const sum = Object.values(allocs).reduce((a, b) => a + b, 0);
    if (daily > 0 && sum > daily) {
      const scaled = {};
      for (const [cat, v] of Object.entries(allocs)) {
        const x = Math.floor((v * daily) / sum);
        if (x > 0) scaled[cat] = x;
      }
      allocs = scaled;
    } else if (daily === 0) {
      allocs = {};
    }
    const out = { ...raw, settingsVersion: 3, budget: { daily, allocMode: "amount", allocations: allocs } };
    if (raw.budget) out.budget.legacyMonthly = JSON.parse(JSON.stringify(raw.budget));
    return out;
  }

  /** Every entry that belongs to one split, oldest first. */
  function splitGroup(entries, splitId) {
    if (!splitId) return [];
    return (entries || []).filter(e => e.splitId === splitId).sort(compareEntries);
  }

  /**
   * Re-run a split with new options and swap its entries in place. Repayments (received/repaid)
   * never carry a splitId, so money already paid back stays and balances stay right.
   * Returns { entries, record, error } — entries is the full new list.
   */
  function rebuildSplit(entries, record, newOpts) {
    const res = splitBill({ ...newOpts, id: record.id, createdAt: record.createdAt });
    if (res.error) return { entries: entries, record, error: res.error };
    const kept = (entries || []).filter(e => e.splitId !== record.id);
    return { entries: kept.concat(res.entries), record: res.record, error: null };
  }

  /** Days of the month that count for averages: elapsed days for the current month, all days otherwise. */
  function daysCounted(year, month, today) {
    const dim = daysInMonth(year, month);
    if (!today) return dim;
    const ty = Number(today.slice(0, 4)), tm = Number(today.slice(5, 7)) - 1, td = Number(today.slice(8, 10));
    if (ty === year && tm === month) return Math.max(1, Math.min(dim, td));
    if (ty < year || (ty === year && tm < month)) return 0; // future month
    return dim;
  }

  /** Daily series for the overview chart, with the daily target and how many days went over it. */
  function monthSeries(entries, year, month, budget) {
    const m = monthlySpend(entries, year, month);
    const target = Math.max(0, Number((budget || {}).daily) || 0);
    const overIndex = [];
    if (target > 0) m.byDay.forEach((v, i) => { if (toPaise(v) > toPaise(target)) overIndex.push(i); });
    return { byDay: m.byDay, total: m.total, target, overIndex, daysOver: overIndex.length };
  }

  /** Ranked category breakdown for one month: amount, % share, daily average, count. */
  function daysCountedYear(year, today) {
    const total = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365;
    if (!today) return total;
    const ty = Number(today.slice(0, 4));
    if (ty < year) return 0;
    if (ty > year) return total;
    const t = new Date(ty, Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)));
    return Math.min(total, Math.round((t - new Date(ty, 0, 1)) / 86400000) + 1);
  }

  // month = null → the whole year
  function categoryBreakdown(entries, year, month, today) {
    const prefix = month === null || month === undefined ? `${year}-` : `${year}-${String(month + 1).padStart(2, "0")}-`;
    const by = {};
    let totalP = 0;
    for (const e of entries || []) {
      if (!isExpense(e) || !String(e.date).startsWith(prefix)) continue;
      const cat = e.category || "Other";
      const p = toPaise(e.amount);
      by[cat] = by[cat] || { p: 0, count: 0 };
      by[cat].p += p; by[cat].count++;
      totalP += p;
    }
    const wholeYear = month === null || month === undefined;
    const days = wholeYear
      ? (daysCountedYear(year, today) || daysCountedYear(year))
      : (daysCounted(year, month, today) || daysInMonth(year, month));
    return Object.entries(by)
      .map(([category, v]) => ({
        category, amount: fromPaise(v.p), count: v.count,
        share: totalP > 0 ? Math.round((v.p / totalP) * 1000) / 10 : 0,
        dailyAvg: fromPaise(Math.round(v.p / days))
      }))
      .sort((a, b) => b.amount - a.amount || (a.category < b.category ? -1 : 1));
  }

  /** Expenses of one month (optionally one category), newest first — the drill-down list. */
  function expensesFor(entries, year, month, category) {
    const prefix = month === null || month === undefined ? `${year}-` : `${year}-${String(month + 1).padStart(2, "0")}-`;
    return (entries || [])
      .filter(e => isExpense(e) && String(e.date).startsWith(prefix) && (!category || (e.category || "Other") === category))
      .sort((a, b) => -compareEntries(a, b));
  }

  // ---- Full backup / restore (JSON) ----
  const BACKUP_VERSION = 1;
  const REMINDER_PRIORITIES = ["high", "medium", "low"];

  function isISODate(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str));
    if (!m) return false;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const dt = new Date(y, mo - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
  }

  /** The JSON document written by "Back up". Everything the app stores except UI-only flags. */
  function buildBackup(data, nowISO) {
    const clone = (v, fallback) => JSON.parse(JSON.stringify(v === undefined ? fallback : v));
    return {
      app: "LedgerFlow",
      backupVersion: BACKUP_VERSION,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: nowISO,
      data: {
        entries: clone(data.entries, []),
        splits: clone(data.splits, []),
        reminders: clone(data.reminders, []),
        settings: clone(data.settings, {})
      }
    };
  }

  /**
   * Validates and cleans a backup file's text. Never throws; returns
   * { ok, error, data: {entries, splits, reminders, settings}, counts, skipped }.
   * Bad rows are dropped and counted rather than failing the whole restore.
   */
  function parseBackup(text, today) {
    const fail = (error) => ({ ok: false, error, data: null, counts: null, skipped: 0 });
    let doc;
    try { doc = JSON.parse(String(text).replace(/^\uFEFF/, "")); } catch (e) { return fail("That file isn't a valid backup (not readable as JSON)."); }
    if (!doc || typeof doc !== "object" || doc.app !== "LedgerFlow" || !doc.data || typeof doc.data !== "object") {
      return fail("That file isn't a LedgerFlow backup.");
    }
    if (!(Number(doc.backupVersion) >= 1) || Number(doc.backupVersion) > BACKUP_VERSION) {
      return fail("This backup was made by a newer version of LedgerFlow. Update the app first.");
    }
    if (!Array.isArray(doc.data.entries)) return fail("The backup has no entries list.");

    let skipped = 0;
    const nowIso = new Date().toISOString();
    const str = (v) => (v === undefined || v === null ? "" : String(v));
    const seen = new Set();
    const uniqueId = (raw, prefix) => {
      let id = /^[\w-]{1,64}$/.test(str(raw)) ? str(raw) : newId(prefix);
      while (seen.has(id)) id = newId(prefix);
      seen.add(id);
      return id;
    };

    const entries = [];
    for (const e of doc.data.entries) {
      const amount = e && Number(e.amount);
      if (!e || typeof e !== "object" || !ENTRY_KINDS.includes(e.kind) || !isFinite(amount) || amount <= 0 || !isISODate(e.date)) { skipped++; continue; }
      const person = str(e.person).trim();
      if (e.kind !== "expense" && !person) { skipped++; continue; }
      entries.push({
        id: uniqueId(e.id, "e"),
        kind: e.kind,
        person: e.kind === "expense" ? null : person,
        category: e.kind === "expense" ? (EXPENSE_CATEGORIES.includes(e.category) ? e.category : "Other") : null,
        amount: fromPaise(toPaise(amount)),
        date: e.date,
        dueDate: isISODate(e.dueDate) ? e.dueDate : null,
        note: str(e.note),
        tags: Array.isArray(e.tags) ? e.tags.map(str).filter(Boolean) : [],
        splitId: e.splitId ? str(e.splitId) : null,
        createdAt: str(e.createdAt) || nowIso,
        audit: Array.isArray(e.audit) ? e.audit.filter(a => a && typeof a === "object").map(a => ({ time: str(a.time) || nowIso, text: str(a.text) })) : []
      });
    }

    const splits = [];
    const splitIds = new Set();
    for (const s of Array.isArray(doc.data.splits) ? doc.data.splits : []) {
      if (!s || typeof s !== "object" || !/^[\w-]{1,64}$/.test(str(s.id)) || splitIds.has(s.id) || !Array.isArray(s.participants)) { skipped++; continue; }
      splitIds.add(s.id);
      splits.push({
        ...s,
        participants: s.participants
          .filter(p => p && typeof p === "object" && str(p.name).trim())
          .map(p => ({ name: str(p.name).trim(), share: Number(p.share) || 0, paidAtBill: !!p.paidAtBill }))
      });
    }
    // Entries pointing at a missing split record just become unlinked history (they still delete as a group)

    const reminders = [];
    const remSeen = new Set();
    for (const r of Array.isArray(doc.data.reminders) ? doc.data.reminders : []) {
      if (!r || typeof r !== "object" || !str(r.description).trim() || !isISODate(r.date)) { skipped++; continue; }
      let id = /^[\w-]{1,64}$/.test(str(r.id)) ? str(r.id) : newId("rem");
      while (remSeen.has(id)) id = newId("rem");
      remSeen.add(id);
      reminders.push({
        id,
        description: str(r.description).trim(),
        date: r.date,
        priority: REMINDER_PRIORITIES.includes(r.priority) ? r.priority : "medium",
        completed: !!r.completed
      });
    }

    const settings = migrateSettings(doc.data.settings, today);
    return {
      ok: true, error: null, skipped,
      data: { entries, splits, reminders, settings },
      counts: { entries: entries.length, splits: splits.length, reminders: reminders.length }
    };
  }

  const api = {
    SCHEMA_VERSION, ENTRY_KINDS, LENDING_KINDS, EXPENSE_CATEGORIES, KIND_LABELS,
    toPaise, fromPaise, personKey, isLending, isExpense, newId, compareEntries, signedPaise,
    computeBalances, lendingTotals, personTimeline, migrateV1, splitBill,
    monthlySpend, yearlySpend, categoryTotals, daysInMonth, dueNotifications, shiftISO, spendBetween, dashboardStats,
    localISO, msUntilNextLocalMidnight, emptyBudget, normalizeAllocations, dailyBudgetStatus, migrateSettings,
    splitGroup, rebuildSplit, monthSeries, categoryBreakdown, expensesFor,
    BACKUP_VERSION, buildBackup, parseBackup
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Ledger = api;
})(typeof window !== "undefined" ? window : globalThis);
