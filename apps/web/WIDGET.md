# GoalBrew Today widget for Android (KWGT)

> **RETIRED — 22 Dec 2026.** This widget read GoalBrew, which is switched off. GoalBrew's droplet, Space and App Platform app were all destroyed;
> `ssh goalbrew`, https://206-189-16-155.sslip.io and the deploy script point at machines that no longer exist.
> Kept for the record only. See `ops/reports/shutdown-checklist.md`.

A home-screen widget showing the most important figures from the **Today** page:
- betting on, off or paused
- Live profit or loss today
- Betfair balance
- money out
- alerts in the last hour
- picks not placed
- any warning

It reads a small read-only summary from GoalBrew. Tap the left half to refresh it, the right half to open GoalBrew.

## 1. Make a widget key (once)

1. Make a long random key. On a PC run: `python -c "import secrets; print(secrets.token_urlsafe(32))"`
2. In DigitalOcean, open the app → **web** component → Environment variables. Add **`WIDGET_KEY`** with that value, mark it encrypted, then save and wait for the redeploy.
3. Your widget address is then:
   ```
   https://206-189-16-155.sslip.io/api/widget?key=YOUR_KEY
   ```
   Open it in your phone's browser once. You should see figures like `"status":"On"` and `"livePL":"+£3.20"`.

What the key can and can't do:
- It opens **only** this summary. It can't change settings, place bets or see members.
- It sits in the address, so don't share the address.
- If it ever leaks, change `WIDGET_KEY` in DigitalOcean and paste the new address into the widget.

## 2. Install KWGT

From the Play Store: **KWGT Kustom Widget Maker**, plus **KWGT Pro Key** (about £5, one-off). The Pro key is needed to show data from a web address.

## Quick way: import the ready-made widget

`widget/GoalBrew-Today.kwgt` is the whole widget, ready made: status, today's Live P/L, balance, money out, alerts, warning and the time, with the colours. Tap the left half to refresh it, the right half to open GoalBrew.

1. Put the file on your phone (send it to yourself, or download it).
2. Long-press the home screen → **Widgets** → **KWGT** → drag a **4×2** widget on, then tap it to open the editor.
3. Tap the folder icon (top right) → **Import** → choose `GoalBrew-Today.kwgt`. (Or open the file from your Downloads and pick KWGT.)
4. Open **Globals** (the globe tab) → **gb** → paste your widget address from step 1 (`…/api/widget?key=YOUR_KEY`).
5. Save (the disk icon). The key isn't in the file, so the file is safe to keep.

If a tap does nothing, open that tap area (the last two items, "Tap left: refresh" and "Tap right: open GoalBrew") → **Touch** and pick the action again. KWGT versions name them slightly differently. To rebuild the file after a change: `python widget/build-kwgt.py`.

## 3. Build the widget by hand

1. Long-press your home screen → **Widgets** → **KWGT** → drag a **4×2** widget onto the screen, then tap it to open the editor.
2. Choose **Create** (start empty).
3. Set the address once. Open **Globals** (the globe tab) → **+** → **Text**. Name it `gb` and set its value to the widget address from step 1.
4. Add **Text** items (the **+** button → Text). For each one, tap the text, then the formula button, and enter the formula from the table.

| Shows | Formula |
|---|---|
| Betting status | `Betting $wg(gv(gb), json, ".status")$` |
| Today's Live P/L | `Today $wg(gv(gb), json, ".livePL")$` |
| Balance | `Balance $wg(gv(gb), json, ".balance")$` |
| Money out | `Out $wg(gv(gb), json, ".moneyOut")$` |
| Alerts | `$wg(gv(gb), json, ".alertsHour")$ alerts/hr` |
| Not placed | `Not placed $wg(gv(gb), json, ".notPlaced")$` |
| Warning (blank when all is well) | `$wg(gv(gb), json, ".warning")$` |
| Last updated | `$wg(gv(gb), json, ".updated")$` |

5. **Colours that follow the figures:** select an item → **Paint** → tap the colour → formula, and enter:
   - status text: `$wg(gv(gb), json, ".statusColor")$`, which is green when On, amber when Paused and red when Off
   - P/L text: `$wg(gv(gb), json, ".livePLColor")$`, which is green when up and red when down
   - warning text: `$wg(gv(gb), json, ".warningColor")$`
6. **Tap the left half to refresh, the right half to open GoalBrew.** Two invisible tap areas, one over each half:
   1. If the root has a Touch action from an older version of this guide, remove it (root → **Touch** → swipe it away), or it takes every tap.
   2. **+** → **Shape** (a rectangle). In **Shape**, set width to half the widget's width and height to its full height. In **Paint**, set the colour to fully transparent (`#00000000`). In **Position**, set the anchor to **Left**.
   3. Its **Touch** → **+** → action **Kustom Action** → **Refresh**. A tap there fetches the figures again straight away.
   4. **+** → another **Shape**, the same size and transparent, anchored **Right**.
   5. Its **Touch** → **+** → action **Launch App** → **GoalBrew** (the app installed from Chrome's "Add to home screen"). If GoalBrew isn't in the list, use **Open Link** → `https://206-189-16-155.sslip.io/more/admin/today` instead.
   6. Keep both shapes at the **bottom of the items list** (drag them down), so they sit on top of the text and catch the taps.
7. Save (the disk icon, top right).

**Want something simpler?** Use one text item with two lines:
```
$wg(gv(gb), json, ".line1")$
$wg(gv(gb), json, ".line2")$
```
`line1` reads like "Betting On · Today +£3.20". `line2` shows the warning if there is one, otherwise the balance, alerts per hour and the time.

## Good to know

- **How often it updates:** KWGT fetches web data on its own timer, usually every 15–30 minutes, and Android may stretch that when the phone is idle. For up-to-the-minute figures, tap the left half to refresh, or the right half to open Today, which refreshes every 15 seconds.
- **"Unknown" or blank figures:** check the address in the `gb` global, and that `WIDGET_KEY` is set and the web component has redeployed.
- **Other fields:** you can also show `betsToday` (bets placed on Betfair today), `simPL`, `exposure`, `waiting`, `suggestions` (how many strategy suggestions there are) and `liveSettled`. Open the address in a browser to see them all.
