# Phone checklist (item 15: device pass on the APK)

APK: `android/app/build/outputs/apk/debug/app-debug.apk`. Copy it to your phone and install it over the current app (do not uninstall first, so you can test data survival). **Never push the APK to GitHub.**

Tick as you go. If something fails, note which line and what you saw.

## 0. Before you start
- [ ] Open the app's current data and note one entry and one reminder, so you can confirm they survive.
- [ ] Use the "⋯" menu → *Back up everything (JSON)* and save the file to Drive or send it to yourself (this is your safety net for the rest of the pass).

## 1. Install and data survival
- [ ] After installing over the old app, all your entries, reminders and budget are still there.
- [ ] Add an entry, swipe the app away, reopen it: the entry is still there.
- [ ] Old monthly budget (if you had one) became a daily one. Budget → Edit: the number looks sensible.

## 2. Launch and look
- [ ] Cold start shows a dark screen: no white flash, no Capacitor logo.
- [ ] The status bar matches the app. Toggle light/dark from the "⋯" menu and the bar changes with it.
- [ ] The top of the app is not covered by the status bar (check on a phone with a notch or camera hole).
- [ ] The five-tab bar sits above the gesture bar and every tab opens.

## 3. Back button
- [ ] Open a sheet, press Back: only the sheet closes.
- [ ] From People/Spends/Logs, Back goes Home; on Home, Back leaves the app.
- [ ] With a confirm dialog open over a sheet, Back closes only the dialog.

## 4. Daily budget
- [ ] Set ₹500, allocate ₹250 / ₹150 / ₹100 in ₹ mode, then switch to % mode.
- [ ] Allocating ₹530 shows the red "over" bar and blocks Save.
- [ ] Add a spend: the hint under the categories updates as you type; the Spends "Today" panel and the Home card move.
- [ ] You get at most one toast at 80% and one at 100% per category per day.
- [ ] **Midnight, app open:** leave it open on Spends past 12:00 am. Today resets to the full amount by itself.
- [ ] **Midnight, backgrounded:** background the app across midnight, then reopen it. It shows the new day.

## 5. Split bills
- [ ] Split ₹1,000 four ways with one friend marked **Paid ✓**: only ₹250 counts as your spend, and that friend gets no debt.
- [ ] The other friends each show a ₹250 debt in People.
- [ ] Record a partial repayment from a friend, then edit the bill: their balance keeps the repayment.
- [ ] Delete the split: the confirm lists the friends' shares; repayments stay in People.

## 6. Charts and analytics
- [ ] Overview: tap bars to read the amount; the dashed daily-target line shows; days over target are red.
- [ ] Categories: tap a row to filter the list, tap again (or the chip) to clear.
- [ ] Year view shows monthly bars with the average-month line.

## 7. Dialogs
- [ ] Delete a spend: Cancel keeps it, Delete removes it.
- [ ] Tap outside a dialog: it counts as Cancel.
- [ ] Import a wrong file: you get a "Can't import" sheet with one OK button.

## 8. Backup, restore, export
- [ ] *Back up everything (JSON)*: the share sheet opens with a `.json` file.
- [ ] Add a spend, then *Restore a backup* with that file: the spend disappears; entries, reminders and budget are back.
- [ ] Restoring a `.csv` or random file by mistake gives a "Can't restore" message and changes nothing.
- [ ] *Export CSV*: the share sheet opens with a `.csv`.
- [ ] *Import CSV*: Merge adds only new rows; tapping outside the dialog cancels.

## 9. Editing and reminders
- [ ] Tap-edit a Logs entry (amount, date) and confirm it saves.
- [ ] Add a lent or borrowed entry with a due date of tomorrow (alerts fire at 9:00 am) and check the notification appears the next morning.
- [ ] Notification permission is asked only once, when there is something to schedule.
- [ ] Mark a reminder complete and delete one.

## 10. Touch feel
- [ ] No text gets selected when you long-press buttons or tabs.
- [ ] No button stays highlighted after a tap.
- [ ] Every control is easy to hit with a thumb; nothing scrolls sideways.

## 11. Know the limits (no test needed)
- The native storage mirror protects against the WebView's own storage being lost or corrupted. It does **not** survive Android's *Clear storage* / *Clear data* or uninstalling the app: those erase everything the app owns. Only the JSON backup file (kept outside the app) survives them. Do not test *Clear storage* unless you are happy to restore from your backup.
