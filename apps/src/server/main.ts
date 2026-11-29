/**
 * Entry point for the engine's DigitalOcean web service.
 * package.json "start" runs the compiled copy: node dist/src/server/main.js
 */
// First: GramJS must load with the newer Telegram schema (use-new-layer.ts).
import "../telegram/use-new-layer";
import { getExchangeReader, requestExchangeCheck, startBetfairPoller, whenPicksReady } from "../betfair/exchange";
import { syncLayPicks } from "../inplayguru/lay-groups";
import { parseAlert } from "../inplayguru/parse-alert";
import { join, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { loadServerEnv } from "./server-env";
import { createEngineHttpServer, disconnectLoginClient, warmReportCache } from "./http";
import { startLoopDelay, timed } from "./loop-delay";
import { startStallProfiler } from "./stall-profiler";
import { startReportWorker, stopReportWorker } from "./report-client";
import { EngineDb, isReadOnlyError } from "../storage/engine-db";
import { BackupScheduler, restoreAtStart, SpacesSync } from "../storage/spaces-sync";
import { createTelegramClient } from "../telegram/client";
import { getListenerStatus, setConnectState, startTelegramListener, stopTelegramListener } from "../telegram/listener";
import { HANDOVER_WAIT_MS, superviseTelegram, type Supervisor } from "../telegram/supervisor";
import { telegramStartPlan, waitForHandover } from "../telegram/handover";
import { log } from "./log";
import { startDailyFixturePull } from "../fixtures/daily-pull";
import { recordSimBets } from "../inplayguru/bet-feed";
import { startDailySummary } from "./daily-summary";
import { startWeeklyReview } from "./weekly-review";
import { startTelegramWatchdog } from "./telegram-watchdog";
import { startDirectBetting, wake as wakeDirect } from "../betfair/direct";
import { startHistoryRefresh } from "../history/football-data";
import { startDailyTips } from "./daily-tips";
import { notifyAdvice } from "./strategy-advice";
import { notifyLeagueMilestones } from "./league-returns";
import { refreshLeagueFormOffThread } from "./league-form";
import { startEdge } from "../edge/edge";
import { priceEdgeNow, startEdgePrices } from "../edge/edge-prices";
import { startValueSettling } from "../edge/value-strategy";
import { startAutoArchive } from "./archive";
import { startGoalTimes } from "../fixtures/goal-times";
import { logHorseResults } from "./horse-results";
import { settleHorseTips } from "./horse-bsp";
import { fillClashChoices } from "./clash-choices";
import { maybeAutoAdjust } from "./auto-adjust";
import { autoWatchGoldenFindsOffThread, loadCustomSegments, monitorGoldenBets } from "./golden";
import { autoWatchLayIdeasOffThread } from "./lay-finder";
import { notifyBetResults } from "./bet-result-notify";
import { maybeSendDripReport } from "./drip-shadow-report";
import { monitorLayBadges } from "./lay-badges";

async function main(): Promise<void> {
  const env = loadServerEnv();
  const sync = new SpacesSync(env.spaces);

  // Claims the backup for this container before anything else. During a deploy (another container still holds the
  // lease) it waits for the outgoing container to take no more changes and upload its last copy, then restores that, so
  // nothing written to the old container in the overlap is lost (spaces-sync.ts restoreAtStart, 28 Nov 2026). The old
  // container uploads nothing once this one has restored, so it can't overwrite this one's backup either.
  const instanceId = randomUUID();
  const born = Date.now();
  const start = await restoreAtStart({ sync, dbPath: env.dbPath, me: { owner: instanceId, born } });
  // Another container was running: it was still connected to Telegram, so this one waits for it to let go (below).
  const handover = start.handover;

  let telegram: Supervisor | null = null;
  let backups: BackupScheduler | null = null;
  const db = new EngineDb(env.dbPath, () => backups?.markDirty());
  // Golden slices added from the finder (segments.ts), before anything prices or bets a pick.
  loadCustomSegments(db);
  backups = new BackupScheduler(
    db,
    sync,
    join(dirname(env.dbPath), "snapshot-upload.db"),
    5_000,
    60_000,
    instanceId,
    async () => {
      // Two containers on one Telegram session can get the session revoked, and both would store alerts. The backups
      // write the "let go" note once this has finished and the last copy is uploaded; the newer container waits for it
      // before restoring and before connecting (telegram/handover.ts). The database is read-only by now.
      stopTelegramListener();
      await stopReportWorker().catch(() => {});
      await telegram?.stop().catch(() => {});
      await disconnectLoginClient().catch(() => {});
      log.warn("Telegram listener disconnected: the newer container has taken over.");
    },
    () => {
      // The newer container went away (its deploy failed or was rolled back): this one takes changes and listens again.
      startReportWorker(env.dbPath);
      telegram?.start();
      log.warn("Telegram listener starting again: this container has taken the backup back.");
    },
    born,
    undefined,
    10_000,
  );
  backups.start();

  // Stopping (a deploy, a restart): set up before anything below can wait on the network, so the last changes are
  // always backed up (it used to come after the Telegram connection, which could wait for ever).
  let stopping = false;
  let httpServer: ReturnType<typeof createEngineHttpServer> | null = null;
  const shutdown = async (signal: string, exitCode = 0) => {
    if (stopping) return;
    stopping = true;
    log.info(`${signal} received: finishing requests and uploading the final backup.`);
    httpServer?.close();
    await stopReportWorker();
    await telegram?.stop().catch(() => {});
    await disconnectLoginClient().catch(() => {});
    // Stopped for a deploy before the lease watch saw the newer container: flush hands over (read-only, last copy,
    // then the "let go" note). No note before that: the newer container restores as soon as it reads one.
    try {
      await backups?.flush();
    } finally {
      db.close();
      process.exit(exitCode);
    }
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  // A failed background task nothing caught (a promise with no .catch): Node would stop the whole engine for it, pausing
  // alerts and bets until DigitalOcean restarts it. Logged instead, and the engine carries on.
  process.on("unhandledRejection", (reason) => {
    log.error(`A background task failed and nothing caught it (the engine carries on): ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
  });
  // A thrown error nothing caught can leave things half done: back up, let go of Telegram and stop, so it restarts clean.
  process.on("uncaughtException", (err) => {
    // Handing over to a newer container: the database refuses every change, so a timer's write fails. Expected, and
    // stopping now would leave the hand-over half done; the newer container does that work from the last copy.
    if (db.readOnly && isReadOnlyError(err)) {
      log.warn(`A change was refused while handing over to the newer container: ${err.message}`);
      return;
    }
    log.error(`Unexpected error, stopping so the engine restarts cleanly: ${err.stack ?? err.message}`);
    void shutdown("uncaughtException", 1);
  });

  // Correct any stored results using the current rules (hit/miss from the final score).
  try {
    const fixed = db.recomputeSettledResults(parseAlert);
    if (fixed > 0) log.info(`Corrected ${fixed} stored result(s) using the final score.`);
  } catch (err) {
    log.error(`Could not re-check stored results: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!env.signingSecret) {
    log.warn(
      "INPLAYGURU_SIGNING_SECRET is not set: webhooks are protected by the URL token only. " +
        "Add the signing secret once InPlayGuru provides it.",
    );
  }

  // Today and Strategies are the two most-viewed, heaviest pages (Today polls every 15s): worked out here, between
  // requests, so an admin's view is (almost) always a cache hit instead of holding up this one thread while they wait
  // (phase 3 of the 27 Oct 2026 site tidy-up). Once now, then every 45s; cachedReport skips the work when nothing's
  // changed since the last time, so a quiet period costs almost nothing.
  // How long this thread keeps things waiting, for the health page; and (only with REPORT_WORKER=1) a second thread for
  // the reports, so they stop being the thing that keeps it waiting (site review A1, 12 Nov 2026).
  startLoopDelay();
  startStallProfiler();
  startReportWorker(env.dbPath);
  warmReportCache(db);
  const reportWarm = setInterval(() => timed("report warm-up", () => warmReportCache(db)), 45_000);
  reportWarm.unref();

  // Simulated bets are recorded as alerts arrive; this sweep also catches a Live strategy's pick that aged out
  // without being sent, so it is counted as not placed.
  const simSweep = setInterval(() => {
    try {
      timed("Sim bet sweep", () => recordSimBets(db));
    } catch (err) {
      log.error(`Could not record simulated bets: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, 60_000);
  simSweep.unref();

  // LAY picks (inplayguru/lay-groups.ts): made from qualifying next-goal alerts within seconds, so Betfair's lay price is
  // read while it's still the alert's moment; their sources' later edits are copied across so they settle.
  const laySweep = setInterval(() => {
    try {
      if (timed("LAY pick sweep", () => syncLayPicks(db)) > 0) {
        requestExchangeCheck();
        recordSimBets(db);
      }
    } catch (err) {
      log.error(`Could not make LAY picks: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, 15_000);
  laySweep.unref();

  // Once an hour in the daytime (08:00-22:00 UK): any strategy now worth putting Live, or back to Sim? One
  // notification per new suggestion; they're also listed on the Today page.
  const adviceCheck = setInterval(() => {
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
    if (hour < 8 || hour >= 22) return;
    void notifyAdvice(db).catch((err) => log.warn(`Strategy suggestions failed: ${err instanceof Error ? err.message : String(err)}`));
    // Golden safety: a slice bet Live on its own goes back to Sim when it stops earning it (one notification each).
    void monitorGoldenBets(db).catch((err) => log.warn(`Golden safety check failed: ${err instanceof Error ? err.message : String(err)}`));
    // League milestones (50 / 100 / 250 / 500 picks in a league, country or strategy-in-a-league): one notification.
    void notifyLeagueMilestones(db).catch((err) => log.warn(`League milestones failed: ${err instanceof Error ? err.message : String(err)}`));
    // LAY badges: the same idea as Golden, for LAY groups (one notification each way).
    void monitorLayBadges(db).catch((err) => log.warn(`LAY badges failed: ${err instanceof Error ? err.message : String(err)}`));
  }, 3_600_000);
  adviceCheck.unref();
  // Around the clock, every hour (owner, 22 Nov 2026: "constantly analyse and look for new strategies"; it was 08:00-22:00 only):
  // the Golden finder's new ideas are watched at once, quietly (golden.ts: Sim only, counted from today, checked across
  // countries; the heavy search itself is redone at most every 6 hours), and how each strategy does in each league is
  // worked out again for the league filters and alerts (league-form.ts).
  // Watching is done without asking (owner, 29 Nov 2026: "auto watch strategies, not ask me to watch them"): Golden's
  // finds, strict and wide (searched on the report worker), and the lay ideas, all in Sim.
  // Both searched on the report worker, one after the other: neither holds the engine's thread (the lay ideas did, for
  // 7.8 s, the first time they ran here: 29 Nov 2026).
  const findAndWatch = () => {
    void autoWatchGoldenFindsOffThread(db).then(() => autoWatchLayIdeasOffThread(db));
  };
  const analysisCheck = setInterval(() => {
    findAndWatch();
    void refreshLeagueFormOffThread(db);
  }, 3_600_000);
  analysisCheck.unref();
  // And once soon after start, so a deploy doesn't wait an hour for new finds to be watched.
  setTimeout(findAndWatch, 120_000).unref();
  // And once soon after start, so a new deploy doesn't wait an hour for it (a stored copy is used meanwhile).
  setTimeout(() => void refreshLeagueFormOffThread(db), 90_000).unref();

  // Reads your bets from Betfair (read only) so the site knows within a minute whether a sent pick was placed.
  startBetfairPoller(db);

  // Horses: results logged from Betfair (horse-results.ts). Every 3 minutes from 10:00 to 23:00 UK: a new bet is matched
  // to its race within minutes, and each result is logged a few minutes after its race's off. A pass with nothing due
  // asks Betfair nothing.
  const horseResults = setInterval(() => {
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
    const reader = getExchangeReader();
    if (hour < 10 || hour > 22 || !reader) return;
    void logHorseResults(db, reader).catch((err) => log.warn(`Horse results from Betfair failed: ${err instanceof Error ? err.message : String(err)}`));
  }, 3 * 60_000);
  horseResults.unref();

  // Horses: what became of every tipped horse, from Betfair's published starting-price files (horse-bsp.ts). Hourly; an earlier day
  // whose files are not out yet is simply tried again.
  const horseTips = setInterval(() => void settleHorseTips(db).catch((err) => log.warn(`Horse tip results failed: ${err instanceof Error ? err.message : String(err)}`)), 60 * 60_000);
  horseTips.unref();
  setTimeout(() => void settleHorseTips(db).catch(() => {}), 90_000).unref();

  // Auto-adjust (auto-adjust.ts): GoalBrew applies its own Live / Sim suggestions at 22:00 UK nightly and 13:00 UK on
  // Saturday and Sunday, within the owner's limits. Checked every 5 minutes; each slot runs once.
  const autoAdjust = setInterval(() => void maybeAutoAdjust(db).catch((err) => log.warn(`Auto-adjust failed: ${err instanceof Error ? err.message : String(err)}`)), 5 * 60_000);
  autoAdjust.unref();


  // Clash chooser, Sim only: what it would have placed for each pick the clash guard held back (clash-choices.ts).
  const clashChoices = setInterval(
    () => void fillClashChoices(db).catch((err) => log.warn(`Clash choices failed: ${err instanceof Error ? err.message : String(err)}`)),
    10 * 60_000,
  );
  clashChoices.unref();

  // A notification when a bet with real money on it settles (a Betfair bet, or one placed by hand): won or lost, and how much.
  const betResults = setInterval(() => void notifyBetResults(db).catch((err) => log.warn(`Bet result notifications failed: ${err instanceof Error ? err.message : String(err)}`)), 60_000);
  betResults.unref();

  // The drip shadow test's one report, on 15 Nov 2026 (server/drip-shadow-report.ts).
  const dripReport = setInterval(() => void maybeSendDripReport(db).catch((err) => log.warn(`Drip shadow report failed: ${err instanceof Error ? err.message : String(err)}`)), 10 * 60_000);
  dripReport.unref();

  // Today's profit so far as a push notification at 06:50, 14:00, 17:00 and 21:30 UK time.
  startDailySummary(db);
  // The Sunday review at 19:00 UK: the week, and every current strategy suggestion.
  startWeeklyReview(db);
  // A push notification when Telegram alerts stop arriving, and when they're back.
  startTelegramWatchdog(db);
  db.markExistingNoSendLeaguesDone();
  startDirectBetting(db);
  // A pick ready to bet (its Betfair match found, or its price risen to the minimum) is bet straight away, not at the
  // next 4-second pass.
  whenPicksReady(wakeDirect);
  // Past results for the League history page: downloaded a few minutes after start, refreshed daily.
  startHistoryRefresh();
  // The day's horse tips, fetched at a random time between 10:00 and 14:00 UK (needs the TIPS_* settings).
  startDailyTips(db);
  // Edge: pre-match insight cards for members, worked out from past results a few times a day (read-only for betting).
  startEdge(db, () => void priceEdgeNow(db));
  // ...and the Betfair price of each card's bets in the next 24 hours, every two hours (read-only).
  startEdgePrices(db);
  // Best Value Cuppa (Sim only): settles its picks from Betfair's results.
  startValueSettling(db);
  // Old strategies move to the Archive by themselves (server/archive.ts).
  startAutoArchive(db);

  const server = createEngineHttpServer(env, db, backups);
  httpServer = server;
  server.listen(env.port, "0.0.0.0", () => log.info(`Engine web service listening on port ${env.port}.`));

  // Daily fixtures for the Schedule tab. Nothing happens until the key is set.
  const apiFootballKey = process.env.API_FOOTBALL_KEY?.trim();
  if (apiFootballKey) {
    startDailyFixturePull(db, apiFootballKey);
    // Goal times for the admin's Trade Log: at most 30 API-Football calls a day (fixtures/goal-times.ts).
    startGoalTimes(db, apiFootballKey);
  } else {
    log.info("API_FOOTBALL_KEY is not set; the Schedule tab's daily fixture pull is off.");
  }

  // If a Telegram session was already completed via the admin Telegram tab
  // and saved as env vars, resume listening on restart without needing to
  // log in again. Until all four vars are set, this is a no-op — use the
  // admin Telegram tab to run the login flow first.
  const tgApiId = process.env.TELEGRAM_API_ID;
  const tgApiHash = process.env.TELEGRAM_API_HASH;
  const tgSession = process.env.TELEGRAM_SESSION;
  const tgChatId = process.env.TELEGRAM_SOURCE_CHAT_ID;
  if (tgApiId && tgApiHash && tgSession && tgChatId) {
    // Connected in the background and kept connected: a failed attempt is tried again (telegram/supervisor.ts).
    telegram = superviseTelegram({
      connect: () => {
        const client = createTelegramClient(Number(tgApiId), tgApiHash, tgSession);
        // Only this attempt's own listener is stopped on closing, never one attached from the admin's Telegram tab.
        let attached = false;
        const ready = (async () => {
          await client.connect();
          await startTelegramListener(client, db, tgChatId);
          attached = true;
          log.info("Telegram listener resumed from saved session.");
        })();
        return {
          ready,
          close: async () => {
            if (attached) stopTelegramListener();
            await client.destroy().catch(() => client.disconnect());
          },
        };
      },
      onState: (s) => setConnectState(s),
      // Logged in again from the admin's Telegram tab meanwhile: that listener is the one in use.
      attachedElsewhere: () => getListenerStatus().watching !== null,
    });
    // Never alongside another container on the one session (Telegram cancels it for good): telegram/handover.ts.
    const plan = telegramStartPlan(start, Date.now(), HANDOVER_WAIT_MS);
    if ("connectInMs" in plan) telegram.start(plan.connectInMs);
    else {
      // Connect as soon as the previous container says it has let go, or once it can't still be holding the session.
      const waitFrom = Date.now();
      const tg = telegram;
      if (!handover || start.waited === "timed out")
        log.warn(`Telegram waits up to ${Math.round(plan.waitForNoteMs / 1000)} s for the previous container to let go: it may be frozen with its connection still open.`);
      void waitForHandover({ readRelease: () => sync.readRelease(), me: instanceId, maxMs: plan.waitForNoteMs }).then((how) => {
        log.info(
          how === "released"
            ? `The previous container let go of Telegram after ${Math.round((Date.now() - waitFrom) / 1000)} s: connecting.`
            : `No word from the previous container after ${Math.round(plan.waitForNoteMs / 1000)} s: connecting.`,
        );
        tg.start(how === "released" ? 2_000 : 0);
      });
    }
  } else {
    log.info("Telegram env vars not fully set yet; log in via the admin Telegram tab first.");
  }
}

main().catch((err) => {
  log.error(`Engine web service failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
