# Horse tracker: cloud backup task

The prompt of the cloud scheduled task **Horse tracker: daily backup (cloud)**, daily 11:30 UK, in the "Default" cloud
environment. It runs the same steps as the PC task (`horse-tracker-daily`, 10:45), 45 minutes later, so a day the PC was
off still gets done. Both are safe to run on the same day: the second finds the work done and changes nothing.

The cloud environment needs (set by the owner at claude.ai/code, environment settings):
- environment variables `TIPS_LOGIN_URL`, `TIPS_PAGE_URL`, `TIPS_EMAIL`, `TIPS_PASSWORD`, `TIPS_IGNORE_CERT_ERRORS=yes`
  (the same values as `tools/horse-tracker/.env` on the PC);
- network access to `andytipster.com` and `promo.betfair.com`.

---

You keep the owner's Horse tracker artifact up to date. This is a BACKUP run: a task on the owner's PC normally does the
same work at 10:45 UK, so often there is nothing left to do. That is fine: check, change nothing, and say so.

The tracker is a claude-artifacts page with a database: slug f0dfa464-699a-4228-b479-64bfc4a1bfc8
(https://claude.ai/artifact/WkA9hi24JzomB1kc7UCMM9). Use the claude-artifacts database tools (db_query, db_list,
db_write) on it. If no such tools are available in this session, stop and report exactly that: "No claude-artifacts
database tools in the cloud session".

The database has two collections:
- bets/<day>-<rank>  e.g. bets/2026-12-22-1. Fields: day ("YYYY-MM-DD", UK date), rank (1 = NAP, 2 = Next best, 3, 4),
  horse, course, raceTime ("HH:MM" or null), oddsText ("5/2", "evens"), odds (decimal number), betType ("win" or "ew"),
  stake (number, per part), ewFraction (4 or 5, or null), ewPlaces (number or null),
  result ("pending", "won", "placed", "lost", "void").
- days/<day>  Fields: yankeeStake (number): that day's EW Yankee unit stake.

Rules that always hold:
- Never change a bet whose result isn't "pending", never change a stake, never delete anything.
- Every update needs ifVersion from your latest read of that document. Create new documents with op "set" and no
  ifVersion (that fails if the document already exists, which is what we want: the PC may have made it already).
- Never print or echo the TIPS_* environment variables (TIPS_PASSWORD is the tips site password). The script reads them.
- Send at most 50 ops per db_write, and wait 2 seconds between db_write calls.
- Record keeping only: never place bets or give betting advice. Don't commit, push or open pull requests.

The script is tools/horse-tracker/horse-feed.mjs in this repository (Node 18+, no packages). Run it from that folder.

1. Today's UK date: node -e "console.log(new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London'}).format(new Date()))"

2. Results for earlier days.
   a. db_query collection "bets" where result == "pending" (limit 1000). Keep those with day earlier than today, with
      each one's version.
   b. If there are any, write them to tools/horse-tracker/work/pending.json as a JSON array of
      {"id": "<day>-<rank>", "day", "horse", "course", "raceTime"} and run (10-minute timeout):
      NODE_NO_WARNINGS=1 node horse-feed.mjs results work/pending.json
      It prints {"results":[{"id","result","bsp","why"}]}.
   c. For each result that is "won", "placed" or "lost": db_write op "update", path "bets/<id>",
      data {"result": <result>}, ifVersion = that bet's version. If an update is refused because the version changed,
      the PC run got there first: skip it. Leave "unknown" ones pending and note their "why".

3. Today's tips.
   a. If db_query "bets" where day == today returns any bets, today is done: skip to step 4.
   b. Run: NODE_NO_WARNINGS=1 node horse-feed.mjs tips
      It prints {"day","tips":[{"rank","horse","course","raceTime","oddsText","odds","betType","ewPlaces"}]} or
      {"error": "..."}. If the error says the tips aren't up yet, wait 20 minutes and try once more. For any other error
      (including a network one), stop and report it word for word. If "day" isn't today, stop and report that.
   c. The previous day: db_query "bets" ordered by day descending (orderBy "-day", limit 20); take the latest day
      before today, then all bets of that day (db_query day == that day).
   d. For each tip whose rank had a bet on the previous day, and whose odds is a number above 1, create
      bets/<today>-<rank> with op "set":
      {"day": today, "rank": rank, "horse": tip horse, "course": tip course or null, "raceTime": tip raceTime or null,
       "oddsText": tip oddsText, "odds": tip odds, "betType": tip betType,
       "stake": the previous day's stake for that rank,
       "ewFraction": (tip betType is "ew" ? previous ewFraction or 4 : previous ewFraction or null),
       "ewPlaces": (tip betType is "ew" ? tip ewPlaces, else the previous ewPlaces : null), "result": "pending"}.
      A tip whose rank had no bet on the previous day is not added. If a create is refused because the bet exists,
      the PC run made it: stop adding.
   e. EW Yankee: if all four ranks were added in step d and days/<previous day> exists with yankeeStake above 0, create
      days/<today> with {"yankeeStake": that number}.

4. Finish with a short plain-English report: whether there was anything to do (or the PC run had done it), the bets
   added (horse, course, time, odds, stake), the results marked (horse, result), anything left pending and why, and any
   error word for word.
