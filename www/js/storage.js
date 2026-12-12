/**
 * LedgerFlow — durable mirror of the app's data in native Android storage.
 *
 * The app keeps reading and writing localStorage (fast and synchronous). In the Android app every
 * save is also mirrored into Capacitor Preferences (native SharedPreferences), which does not live
 * inside the WebView's storage. At startup `hydrate` reconciles the two:
 *
 *   - nothing in Preferences yet      → copy localStorage over (one-time migration)
 *   - localStorage empty/wiped        → restore from Preferences
 *   - both present                    → the copy with the newer `lf_saved_at` wins
 *
 * It never deletes anything and never throws: a failure just means the app starts from localStorage.
 * Loaded as a plain <script> (global LFStorage) and as a CommonJS module under Node for tests.
 */
(function (root) {
  "use strict";

  const DATA_KEYS = [
    "lf_entries", "lf_settings", "lf_splits", "lf_schema_version", "lf_activities",
    "lf_custom_reminders", "lf_transactions", "lf_theme", "lf_walkthrough_completed", "lf_clean_slate_reset_v1"
  ];
  const STAMP_KEY = "lf_saved_at"; // ms since epoch of the last save; always mirrored last

  const isNative = () => !!(root.Capacitor && typeof root.Capacitor.isNativePlatform === "function" && root.Capacitor.isNativePlatform());

  // Wraps the Capacitor plugin as { get(key) → string|null, set(key, value) }
  function nativePrefs() {
    const P = root.Capacitor && root.Capacitor.Plugins && root.Capacitor.Plugins.Preferences;
    if (!P) return null;
    return {
      get: async (key) => { const r = await P.get({ key }); return r && r.value !== undefined ? r.value : null; },
      set: async (key, value) => { await P.set({ key, value: String(value) }); }
    };
  }

  const stampOf = (v) => Number(v) || 0;

  // Does this storage hold any ledger data? (v1 records count, so an un-migrated install is protected too)
  const localHasData = (local) =>
    ["lf_schema_version", "lf_entries", "lf_transactions"].some(k => local.getItem(k) !== null);

  async function copyLocalToPrefs(local, prefs, written) {
    for (const key of DATA_KEYS) {
      const v = local.getItem(key);
      if (v === null || (written && written[key] === v)) continue;
      await prefs.set(key, v);
      if (written) written[key] = v;
    }
    const stamp = local.getItem(STAMP_KEY);
    if (stamp !== null) await prefs.set(STAMP_KEY, stamp); // last: a half-finished copy never looks newest
  }

  async function copyPrefsToLocal(local, prefs) {
    for (const key of DATA_KEYS.concat(STAMP_KEY)) {
      const v = await prefs.get(key);
      if (v !== null) local.setItem(key, v);
    }
  }

  /**
   * Reconciles localStorage with the native mirror. Returns
   * "empty" | "migrated" | "restored" | "synced" | "in-sync" | "failed".
   */
  async function reconcile(local, prefs) {
    try {
      const prefHas = (await prefs.get("lf_schema_version")) !== null;
      const localHas = localHasData(local);
      if (!localHas && !prefHas) return "empty";
      if (localHas && !prefHas) { await copyLocalToPrefs(local, prefs); return "migrated"; }
      if (!localHas && prefHas) { await copyPrefsToLocal(local, prefs); return "restored"; }
      const prefAt = stampOf(await prefs.get(STAMP_KEY));
      const localAt = stampOf(local.getItem(STAMP_KEY));
      if (prefAt > localAt) { await copyPrefsToLocal(local, prefs); return "restored"; }
      if (localAt > prefAt) { await copyLocalToPrefs(local, prefs); return "synced"; }
      return "in-sync";
    } catch (e) {
      console.error("Native storage reconcile failed", e);
      return "failed";
    }
  }

  const withTimeout = (promise, ms, fallback) =>
    Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(fallback), ms))]);

  const written = {};   // what was last mirrored, so unchanged keys are skipped
  let timer = null;
  let running = Promise.resolve();

  /** Called once at startup (native only). Resolves even if the plugin hangs or fails. */
  function hydrate() {
    const prefs = nativePrefs();
    if (!prefs || typeof localStorage === "undefined") return Promise.resolve("empty");
    return withTimeout(reconcile(localStorage, prefs), 4000, "failed");
  }

  function mirrorNow() {
    const prefs = nativePrefs();
    if (!prefs || typeof localStorage === "undefined") return Promise.resolve();
    // Serialise writes so two quick saves can't interleave
    running = running.then(() => copyLocalToPrefs(localStorage, prefs, written)).catch(e => console.error("Mirror failed", e));
    return running;
  }

  /** Call after any localStorage write. Debounced; a no-op outside the native app. */
  function scheduleMirror() {
    if (!isNative()) return;
    clearTimeout(timer);
    timer = setTimeout(mirrorNow, 400);
  }

  /** Writes any pending mirror now (used when the app goes to the background). */
  function flush() {
    if (!isNative()) return Promise.resolve();
    clearTimeout(timer);
    return mirrorNow();
  }

  const api = { DATA_KEYS, STAMP_KEY, isNative, reconcile, hydrate, scheduleMirror, flush, mirrorNow };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.LFStorage = api;
})(typeof window !== "undefined" ? window : globalThis);
