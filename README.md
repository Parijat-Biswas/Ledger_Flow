# LedgerFlow

A personal money tracker for people who lend, borrow and spend small amounts all day (students especially). It keeps **one running balance per person**, tracks your **daily spending against a daily budget**, and turns **split bills** into debts automatically. Amounts are in Indian rupees (₹, `en-IN`).

It is a vanilla HTML/CSS/JS app (no framework, no bundler, no backend, no network calls) that runs in a browser and is packaged as an **Android app with Capacitor 5** (`com.ledgerflow.app`). Everything is stored on the device and works fully offline.

> For how the app is built and why, see `CLAUDE.md` (developer notes). `ABOUT.md`, when present, tells the product story.

---

## Features

- **People**: lend, borrow, and record repayments in chunks. One balance per person (positive = they owe you). Due dates, overdue tracking, one-tap "Settle up".
- **Spends**: add expenses by category; month and year views with an Overview (daily bars, daily-target line, over-target days in red) and a Categories view (donut, ranked share and per-day average, tap to filter).
- **Daily budget**: one master amount for the day, allocated across categories in ₹ or %, validated so allocations never exceed the total. Progress shows on Home and in the Spends "Today" panel, resets at **local** midnight, and warns at 80% and 100%.
- **Split a bill**: only your share counts as spending; friends' shares become debts in People. Mark someone "Paid ✓" if they settled at the table. Reopening a split rebuilds it cleanly; deleting it removes its shares.
- **Reminders and notifications**: custom reminders plus 9:00 alerts for due dates (Android).
- **Logs**: a full history of lending entries, with inline editing and an audit trail per entry.
- **Backup**: *Back up everything (JSON)* and *Restore a backup* from the "⋯" menu (includes reminders, splits and budget), plus CSV export/import. In the Android app your data is also mirrored to native storage and recovered automatically if the WebView's storage is wiped.
- **Native feel**: bottom tab bar, Back-button handling, light/dark themes with a matching status bar, in-app dialogs instead of browser pop-ups.

## Project layout

```
zelt/
├── www/                    # the whole web app (this is what Capacitor packages)
│   ├── index.html
│   ├── index.css
│   ├── app.js              # UI, state, persistence
│   ├── dummyData.js        # intentionally empty: the app starts clean
│   └── js/
│       ├── ledger.js       # pure logic: balances, splits, budget, analytics, backup (no DOM)
│       ├── charts.js       # inline-SVG bar / donut / progress charts
│       └── storage.js      # durable native mirror of localStorage
├── tests/                  # plain Node tests (no test framework)
├── android/                # Capacitor Android project (generated, then customised)
├── capacitor.config.json
└── CLAUDE.md               # developer guide
```

## Run it in a browser

There is nothing to build. Serve `www/` with any static server and open it:

```bash
npx live-server www
# or
python -m http.server 5173 --directory www
```

Opening `www/index.html` directly also works, but a local server is closer to how the app runs on the phone.

## Tests

```bash
npm test
```

runs every suite. They are plain Node scripts, so you can also run one on its own:

```bash
node tests/ledger.test.js      # pure ledger logic
node tests/charts.test.js      # SVG chart output
node tests/storage.test.js     # native storage mirror
node tests/ids.test.js         # record ids
node tests/app.smoke.test.js   # loads the real app.js against a stub DOM
```

Dates and midnight handling depend on the time zone, so also run the smoke test under other zones:

```bash
TZ=Asia/Kolkata node tests/app.smoke.test.js
TZ=UTC node tests/app.smoke.test.js
TZ=America/Los_Angeles node tests/app.smoke.test.js
```

(On Windows PowerShell: `$env:TZ="UTC"; node tests/app.smoke.test.js`.)

## Build the Android app

Requirements: Node, the Android SDK, and **JDK 17**. Gradle 8.0.2 does not work with newer JDKs (Android Studio's bundled JDK 21 fails the build), so point `JAVA_HOME` at a JDK 17 and `ANDROID_HOME` at your SDK.

```bash
npm install
npx cap sync android          # copies www/ and plugins into the Android project
cd android
./gradlew assembleDebug       # Windows PowerShell: .\gradlew assembleDebug
```

Example environment (Git Bash):

```bash
export JAVA_HOME="$HOME/.jdks/jbr-17.0.14"
export ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. Install it by sideloading (copy to the phone, or `adb install -r app-debug.apk`).

Run `npx cap sync android` after **every** change under `www/` or after adding a Capacitor plugin, otherwise the app still contains the old code.

**Do not commit or push the APK.** It is a build output and is already git-ignored (`*.apk`, `build/`).

### Capacitor plugins in use

`@capacitor/app` (Back button, resume), `@capacitor/filesystem` and `@capacitor/share` (export and backup files), `@capacitor/local-notifications` (due-date alerts), `@capacitor/preferences` (native data mirror), `@capacitor/status-bar` and `@capacitor/splash-screen`.

## Data and storage

All data lives in the WebView's `localStorage` under `lf_*` keys, mirrored to Capacitor Preferences in the Android app. Nothing leaves the device. Clearing the app's data or uninstalling it removes both copies, so use *Back up everything (JSON)* and keep the file somewhere safe. Key names and data shapes are documented in `CLAUDE.md`.
