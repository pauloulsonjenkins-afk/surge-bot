# Horse tracker daily feed

Keeps the owner's **Horse tracker** artifact (https://claude.ai/artifact/WkA9hi24JzomB1kc7UCMM9) filled in once GoalBrew is
switched off (end of December 2026). Set up 21 Dec 2026.

Every morning at about 10:45 UK time a Claude scheduled task on the owner's PC (**Horse tracker: daily tips and
results**, id `horse-tracker-daily`) does two things:

1. **Results.** Every bet in the tracker still marked Pending from an earlier day is looked up in Betfair's free
   starting-price files (published the morning after the races) and marked won, placed or lost. Anything the files
   can't settle (a non-runner, a name spelled differently, no place market) stays Pending for the owner to mark.
   A result already marked is never changed.
2. **Today's tips.** `horse-feed.mjs tips` signs in to andytipster.com and reads the day's NAP, NB and extras.
   Each tip becomes a Pending bet in the tracker with the stake of the same choice on the last day that had bets
   (the rule GoalBrew used): a choice with no bet that day isn't added. The EW Yankee carries over when all four
   selections are added and the last day had one.

It needs the PC on, online and the Claude app open at that time. If the app was closed, the run happens when it next
opens (tips for days it missed can't be fetched afterwards: the site only shows today's). On a missed day the tracker's
own **Read tips** box still works: paste the tips from the site.

## Files

| File | What it is |
|---|---|
| `horse-feed.mjs` | `tips`: sign in and print today's tips as JSON. `results <bets.json>`: settle bets from Betfair's files. Node 18+, no packages. |
| `.env` | The andytipster account: `TIPS_LOGIN_URL`, `TIPS_PAGE_URL`, `TIPS_EMAIL`, `TIPS_PASSWORD`, `TIPS_IGNORE_CERT_ERRORS`. Never committed (`.gitignore`). Copied from the GoalBrew server's settings on 21 Dec 2026. |
| `work/` | The task's scratch files. Never committed. |

`TIPS_IGNORE_CERT_ERRORS=yes` because andytipster.com's security certificate has expired (still so on 21 Dec 2026; the
owner accepted the risk on 8 Oct 2026). Without it the sign-in refuses to send the password. Set it empty once the site
renews its certificate (check: `node -e "require('https').get('https://andytipster.com',r=>console.log('OK')).on('error',e=>console.log(e.code))"`).

To change the password: edit `TIPS_PASSWORD=` in `.env` in Notepad.

## Checked on 21 Dec 2026
- `tips` read the same four tips GoalBrew read that morning.
- `results` agreed with GoalBrew on 12–20 Dec except: three win bets marked placed (the same money: nothing back), and
  Posh Park (17 Dec) and Kartoon & Co (18 Dec), which GoalBrew has as won. Betfair's files have both as beaten,
  GoalBrew's own log has Posh Park as placed, and Sporting Life has Kartoon And Co unplaced, so the "won" was probably
  marked by hand. They were copied to the tracker as won; the owner decides.
- Betfair answers 429 (too many requests) when dozens of files are fetched at once; the script waits and retries,
  and a day it still can't read stays Pending until the next run.
