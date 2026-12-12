const assert = require("assert");
const S = require("../www/js/storage.js");

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("  ok  " + name); }
  catch (err) { console.error("FAIL  " + name + "\n      " + (err && err.stack || err)); process.exitCode = 1; }
}
const fakeLocal = (init = {}) => {
  const m = { ...init };
  return { m, getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } };
};
const fakePrefs = (init = {}) => {
  const m = { ...init };
  return { m, sets: [], get: async k => (k in m ? m[k] : null), set: async function (k, v) { m[k] = String(v); this.sets.push(k); } };
};
const data = (stamp, extra = {}) => ({ lf_entries: "[1]", lf_schema_version: "2", lf_settings: "{}", lf_saved_at: String(stamp), ...extra });

(async () => {
  await test("first native run: copies existing localStorage over (migration), stamp last", async () => {
    const local = fakeLocal(data(100, { lf_theme: "light", lf_clean_slate_reset_v1: "true" }));
    const prefs = fakePrefs();
    assert.strictEqual(await S.reconcile(local, prefs), "migrated");
    assert.strictEqual(prefs.m.lf_entries, "[1]");
    assert.strictEqual(prefs.m.lf_theme, "light");
    assert.strictEqual(prefs.m.lf_clean_slate_reset_v1, "true", "the flag travels with the data");
    assert.strictEqual(prefs.sets[prefs.sets.length - 1], "lf_saved_at");
    assert.strictEqual(local.m.lf_entries, "[1]", "localStorage untouched");
  });

  await test("an un-migrated v1 install (only lf_transactions) is protected too", async () => {
    const local = fakeLocal({ lf_transactions: "[{}]" });
    const prefs = fakePrefs();
    assert.strictEqual(await S.reconcile(local, prefs), "migrated");
    assert.strictEqual(prefs.m.lf_transactions, "[{}]");
  });

  await test("wiped WebView storage is restored from the native mirror", async () => {
    const local = fakeLocal();
    const prefs = fakePrefs(data(500, { lf_entries: "[1,2,3]", lf_custom_reminders: "[7]", lf_clean_slate_reset_v1: "true" }));
    assert.strictEqual(await S.reconcile(local, prefs), "restored");
    assert.strictEqual(local.m.lf_entries, "[1,2,3]");
    assert.strictEqual(local.m.lf_custom_reminders, "[7]");
    assert.strictEqual(local.m.lf_clean_slate_reset_v1, "true");
    assert.strictEqual(local.m.lf_saved_at, "500");
  });

  await test("both present: the newer copy wins in either direction; equal changes nothing", async () => {
    let local = fakeLocal(data(100, { lf_entries: "[\"old\"]" }));
    let prefs = fakePrefs(data(200, { lf_entries: "[\"new\"]" }));
    assert.strictEqual(await S.reconcile(local, prefs), "restored");
    assert.strictEqual(local.m.lf_entries, "[\"new\"]");
    local = fakeLocal(data(300, { lf_entries: "[\"newest\"]" }));
    prefs = fakePrefs(data(200, { lf_entries: "[\"new\"]" }));
    assert.strictEqual(await S.reconcile(local, prefs), "synced");
    assert.strictEqual(prefs.m.lf_entries, "[\"newest\"]");
    local = fakeLocal(data(300)); prefs = fakePrefs(data(300));
    assert.strictEqual(await S.reconcile(local, prefs), "in-sync");
    assert.strictEqual(prefs.sets.length, 0);
  });

  await test("nothing anywhere is just empty; plugin errors never throw", async () => {
    assert.strictEqual(await S.reconcile(fakeLocal(), fakePrefs()), "empty");
    const broken = { get: async () => { throw new Error("boom"); }, set: async () => { throw new Error("boom"); } };
    const local = fakeLocal(data(1));
    const origErr = console.error; console.error = () => {};
    assert.strictEqual(await S.reconcile(local, broken), "failed");
    console.error = origErr;
    assert.strictEqual(local.m.lf_entries, "[1]", "local data kept");
  });

  await test("restore never deletes: keys missing in the mirror stay in localStorage", async () => {
    const local = fakeLocal({ lf_theme: "dark" });
    const prefs = fakePrefs(data(9));
    await S.reconcile(local, prefs);
    assert.strictEqual(local.m.lf_theme, "dark");
  });

  await test("outside the native app the mirror is a harmless no-op", async () => {
    assert.strictEqual(S.isNative(), false);
    S.scheduleMirror();
    await S.flush();
    assert.strictEqual(await S.hydrate(), "empty");
  });

  console.log(passed + " passed");
})();
