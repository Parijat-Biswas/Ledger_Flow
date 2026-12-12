const assert = require("assert");
const L = require("../www/js/ledger.js");

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok  " + name); }
  catch (err) { console.error("FAIL  " + name + "\n      " + (err && err.stack || err)); process.exitCode = 1; }
}
const SAFE = /^[\w-]{1,64}$/; // what restore/CSV import accept as an id

test("newId: prefixed UUID, safe charset, never repeats (even in a tight loop)", () => {
  const seen = new Set();
  for (let i = 0; i < 20000; i++) {
    const id = L.newId("e");
    assert.ok(SAFE.test(id), id);
    assert.ok(id.startsWith("e-"));
    assert.ok(!seen.has(id), "duplicate " + id);
    seen.add(id);
  }
  assert.ok(/^rem-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(L.newId("rem")), "UUID v4 shape");
  assert.ok(SAFE.test(L.newId("tx-import")));
});

test("newId: falls back to getRandomValues, then to time+counter, when randomUUID is missing", () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const set = (v) => Object.defineProperty(globalThis, "crypto", { value: v, configurable: true, writable: true });
  try {
    set({ getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 17 + 3) & 255; return a; } });
    const a = L.newId("e");
    assert.ok(/^e-[0-9a-f]{32}$/.test(a), a);
    set(undefined);
    const ids = new Set();
    for (let i = 0; i < 5000; i++) { const id = L.newId("e"); assert.ok(SAFE.test(id), id); ids.add(id); }
    assert.strictEqual(ids.size, 5000, "counter keeps the no-crypto fallback unique");
  } finally {
    Object.defineProperty(globalThis, "crypto", real);
  }
});

test("ids made by splitBill and migrateV1 are all unique", () => {
  const rec = L.splitBill({ total: 900, friends: ["A", "B", "C"], payer: "me", description: "x", date: "2026-09-10" });
  const ids = rec.entries.map(e => e.id).concat(rec.record.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  const v1 = L.migrateV1([{ id: "", name: "Z", type: "lent", amount: 5, date: "2026-09-01", status: "paid" }, { name: "Y", type: "lent", amount: 5, date: "2026-09-01", status: "paid" }]);
  assert.strictEqual(new Set(v1.map(e => e.id)).size, v1.length);
});

console.log(passed + " passed");
