"use client";

import { useState } from "react";
import { BellRing, ChevronDown } from "lucide-react";
import { Card, PageHeader } from "@/components/ui/Card";
import { SegmentBetting } from "@/components/admin/SegmentBetting";
import { useSending } from "@/queries/use-sending";
import { Skeleton } from "@/components/ui/Skeleton";
import { QueryError } from "@/components/ui/QueryError";
import { useDialog } from "@/components/ui/ConfirmDialog";
import { GoldenBadge, sliceName } from "@/components/ui/SegmentLabel";
import { useGoldenAction, useGoldenPage, type GoldenPageSlice, type GoldenSuggestion } from "@/queries/use-golden";
import type { PageReturn } from "@/lib/strategy-summary";
import { signedPct, toneOf, gbp, units as formatUnits } from "@/lib/format";

const day = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  day: "numeric",
  month: "short",
});
const dayTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
/** Buttons and links that act as buttons in a slice's row: 44px tall on a phone, the same look side by side. */
const action = "inline-flex min-h-11 items-center rounded-md px-3 text-xs font-medium ring-1 ring-inset ring-line disabled:opacity-40";

/** Below this many priced picks a return is noise: shown, but not in green or red ("−100%" on one pick looked like news). */
const FEW = 10;

/** The one colour rule on this page: green making money, red losing, grey on fewer than FEW picks (too few to judge). */
const judged = (roi: number | null | undefined, n: number) => (n < FEW ? "text-ink-muted" : toneOf(roi));

/** A return's units (flat 1-unit stake per bet), or its % per £1 from an older engine without them. */
const unitsText = (r: { units?: number; roi: number | null; counted: number }) => (r.units !== undefined ? formatUnits(r.units) : signedPct(r.roi));

/**
 * One side of the comparison: its units as the figure to read (a stake change can't skew them, 28 Oct 2026), the
 * return per £1 and its record under it.
 */
function Side({ r, name, split }: { r: PageReturn; name: string; split?: { live: PageReturn; sim: PageReturn } }) {
  const hits = r.hits ?? 0;
  const few = r.counted < FEW;
  return (
    <div className="min-w-0 rounded-md bg-surface-2 px-3 py-2">
      <p className="text-xs text-ink-muted">{name}</p>
      {r.settled === 0 ? (
        <p className="mt-0.5 text-sm text-ink-muted">Nothing settled yet</p>
      ) : (
        <>
          <p className={`mt-0.5 font-display text-lg font-bold tabular-nums [font-stretch:112%] ${judged(r.roi, r.counted)}`}>
            {r.counted > 0 ? unitsText(r) : "–"}
          </p>
          <p className="text-xs tabular-nums text-ink-muted">
            {r.counted > 0 && r.units !== undefined && `${signedPct(r.roi)} per £1 · `}
            {hits}–{r.settled - hits}
            {r.counted > 0 && ` · ${r.counted} with known odds`}
            {r.counted > 0 && few && " · too few to judge"}
          </p>
          {/* Live and Sim apart, so a switch between them never changes what's shown above (that's both together). */}
          {split && (
            <p className="text-xs tabular-nums text-ink-muted">
              Real money <span className={judged(split.live.roi, split.live.counted)}>{split.live.counted > 0 ? unitsText(split.live) : "–"}</span> (
              {split.live.counted}) · trial <span className={judged(split.sim.roi, split.sim.counted)}>{split.sim.counted > 0 ? unitsText(split.sim) : "–"}</span>{" "}
              ({split.sim.counted})
            </p>
          )}
        </>
      )}
    </div>
  );
}

function betText(s: GoldenPageSlice): string {
  if (!s.bet) return `Bet like the rest of ${s.strategy}: ${s.strategyLive ? "Live" : "Sim"}.`;
  const stake = s.bet.stakePct != null ? `${s.bet.stakePct}% of the balance` : s.bet.stake != null ? `£${s.bet.stake}` : `${s.strategy}'s stake`;
  return `Bet on its own: ${s.bet.live ? "Live" : "Sim"} at ${stake}.`;
}

/** The slices grouped by strategy, in the order they come. */
function byStrategy(slices: GoldenPageSlice[]): Array<{ strategy: string; slices: GoldenPageSlice[] }> {
  const groups = new Map<string, { strategy: string; slices: GoldenPageSlice[] }>();
  for (const s of slices) (groups.get(s.strategyKey) ?? groups.set(s.strategyKey, { strategy: s.strategy, slices: [] }).get(s.strategyKey)!).slices.push(s);
  return [...groups.values()];
}

/**
 * Golden: the parts of a strategy that may be worth more than the rest. Each is counted from the day it started being
 * watched, and its bets are part of its strategy's bets, never extra. The finder suggests new ones to watch.
 */
export default function GoldenPage() {
  const { data, isLoading, error } = useGoldenPage();
  const act = useGoldenAction();
  const dialog = useDialog();
  const sending = useSending(60_000);
  // The slice whose betting switch is open ("strategyKey#id").
  const [betting, setBetting] = useState<string | null>(null);
  // Fixed when the page opens: only used to tell a start date still to come from one already passed.
  const [now] = useState(() => Date.now());
  // Filters for "Being watched", below the colour key: by strategy/alert name, by whether it's making money, and
  // sorted either by strategy (the default) or by how close each slice is to its next stage.
  const [search, setSearch] = useState("");
  const [resultFilter, setResultFilter] = useState<"all" | "profit" | "loss">("all");
  const [sortBy, setSortBy] = useState<"strategy" | "nextStage">("strategy");
  // Slices opened to their full detail ("strategyKey#id"); all start as one compact row each.
  const [openSlices, setOpenSlices] = useState<Set<string>>(() => new Set());
  // The Shelved and quiet lists (about 230 slices on 1 Dec 2026) are drawn only once opened: drawn inside closed
  // sections they were most of the page's 3,400 elements on a phone.
  const [shelvedOpen, setShelvedOpen] = useState(false);
  const [quietOpen, setQuietOpen] = useState(false);
  const toggleSlice = (key: string) =>
    setOpenSlices((cur) => {
      const next = new Set(cur);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const candidateFrom = data?.candidateFrom ?? 50;
  const trialFrom = data?.trialFrom ?? 150;
  const fullFrom = data?.fullFrom ?? 300;
  const worst = Math.abs((data?.safety?.worstRoi ?? -0.05) * 100);
  const minBets = data?.safety?.minBets ?? 30;

  const watch = async (g: GoldenSuggestion) => {
    const ok = await dialog.confirm({
      title: `Watch ${sliceName(g.label)} for ${g.strategy}?`,
      confirmLabel: "Watch it",
      body: <p>It&apos;s counted from today, on new matches only, so the matches that suggested it can&apos;t also prove it. Nothing is bet differently.</p>,
    });
    if (ok) act.mutate({ action: "watch", strategyKey: g.strategyKey, rule: g.rule });
  };
  const stop = async (s: GoldenPageSlice) => {
    const ok = await dialog.confirm({
      title: `Stop watching ${sliceName(s.label)}?`,
      confirmLabel: "Stop watching",
      body: <p>Its record is kept in the strategy&apos;s figures; only this line goes.</p>,
    });
    if (ok) act.mutate({ action: "unwatch", strategyKey: s.strategyKey, id: s.id });
  };
  const checked = data ? new Date(data.suggestions.at) : null;
  // Shelved: empty, the same picks as another, lost its stage or clearly losing (golden.ts tidySlices), in their own folded section.
  // The page's data leaves the finder's quiet slices out of `slices` and lists them in `quiet`.
  const allMainSlices = data?.slices.filter((s) => !s.shelved) ?? [];
  const shelvedSlices = data?.slices.filter((s) => s.shelved) ?? [];
  const quietSlices = data?.quiet ?? [];
  const watchOut = data?.slices.filter((s) => s.watchOut) ?? [];
  const liveCount = data?.slices.filter((s) => s.bet?.live).length ?? 0;
  const golden = allMainSlices.filter((s) => s.status === "full").length;
  const term = search.trim().toLowerCase();
  const mainSlices = allMainSlices.filter((s) => {
    if (term && !s.strategy.toLowerCase().includes(term) && !sliceName(s.label).toLowerCase().includes(term)) return false;
    if (resultFilter !== "all") {
      const roi = s.slice.all.roi;
      if (roi === null) return false;
      if (resultFilter === "profit" && roi <= 0) return false;
      if (resultFilter === "loss" && roi > 0) return false;
    }
    return true;
  });

  /**
   * One slice: a compact row (its name, its units against the rest of the strategy, its stage, whether it's bet Live
   * or notifies) that opens to everything else on a tap. Each used to show it all at once, 500-600 px tall on a phone,
   * 28 of them making a page about 16,800 px long (28 Oct 2026).
   */
  const renderSlice = (s: GoldenPageSlice, showStrategy: boolean, warn?: string | null) => {
    const since = new Date(s.since);
    const key = `${s.strategyKey}#${s.id}`;
    const isOpen = openSlices.has(key);
    const mine = s.slice.all;
    return (
      <li key={key} className="py-2.5 text-sm">
        <button type="button" aria-expanded={isOpen} onClick={() => toggleSlice(key)} className="flex min-h-11 w-full items-start gap-2 text-left">
          <span className="min-w-0 flex-1">
            {showStrategy && <span className="block text-xs text-ink-muted">{s.strategy}</span>}
            <span className="block font-medium text-ink">{sliceName(s.label)}</span>
            {s.shelved && <span className="block text-xs text-ink-muted">{s.shelved}</span>}
            {warn && <span className="block text-xs font-medium text-loss">{warn}</span>}
            <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums text-ink-muted">
              <GoldenBadge
                status={s.status}
                candidate={`Candidate · ${mine.counted} of ${trialFrom}`}
                trial={`Real-money trial suggested · ${mine.counted} of ${fullFrom}`}
              />
              <span>
                <span className={`font-semibold ${judged(mine.roi, mine.counted)}`}>{mine.counted > 0 ? unitsText(mine) : "–"}</span> ({mine.counted})
                {s.rest.all.counted > 0 && (
                  <>
                    {" "}
                    vs rest <span className={judged(s.rest.all.roi, s.rest.all.counted)}>{unitsText(s.rest.all)}</span>
                  </>
                )}
              </span>
              {s.bet?.live && <span className="rounded-full bg-accent/15 px-1.5 font-medium text-accent">Real money</span>}
              {s.notify && <BellRing size={14} aria-label="Notifies you" className="text-accent" />}
            </span>
          </span>
          <ChevronDown size={16} aria-hidden className={`mt-1 shrink-0 text-ink-muted transition-transform ${isOpen ? "rotate-180" : ""}`} />
        </button>
        {isOpen && (
          <div className="mt-2 space-y-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
              {/* A slice set up ahead of time counts from midnight; until then, say so rather than "since" a date to come. */}
              <span>
                {since.getTime() > now ? "Counted from" : "Watched since"} {day.format(since)}
              </span>
              {s.nextStage && (
                <span className="rounded-full bg-accent/15 px-2 py-0.5 font-medium text-accent">
                  {s.nextStage.picksAway} from {s.nextStage.name}
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Side r={s.slice.all} name="This slice" split={s.slice} />
              <Side r={s.rest.all} name="Rest of the strategy" split={s.rest} />
            </div>
            {s.bet?.live && (
              <p className="text-xs text-ink-muted">
                Its own real bets since {s.bet.liveSince ? day.format(new Date(s.bet.liveSince)) : "it was switched on"}:{" "}
                {s.ownLive && s.ownLive.n > 0 ? (
                  <span className="tabular-nums">
                    {s.ownLive.won}–{s.ownLive.n - s.ownLive.won}{" "}
                    <span className={judged(s.ownLive.roi, s.ownLive.n)}>
                      {s.ownLive.units !== undefined ? formatUnits(s.ownLive.units) : signedPct(s.ownLive.roi)}
                    </span>{" "}
                    on {s.ownLive.n} · {gbp(s.ownLive.profit)}
                  </span>
                ) : (
                  "none settled yet"
                )}
              </p>
            )}
            {s.recent && s.recent.n > 0 && s.status !== "candidate" && s.status !== "quiet" && (
              <p className="text-xs tabular-nums text-ink-muted">
                Last {s.recent.n} picks: {s.recent.won}–{s.recent.n - s.recent.won}{" "}
                <span className={judged(s.recent.roi, s.recent.n)}>{signedPct(s.recent.roi)}</span>
              </p>
            )}
            {s.why && <p className="text-xs text-destructive">Not holding up: {s.why}.</p>}
            <p className={`text-xs ${s.bet?.live ? "font-medium text-ink" : "text-ink-muted"}`}>{betText(s)}</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={s.notify === true}
                disabled={act.isPending}
                onClick={() =>
                  act.mutate({
                    action: "notify",
                    strategyKey: s.strategyKey,
                    id: s.id,
                    on: !s.notify,
                  })
                }
                className={`${action} ${s.notify ? "gold-chip-outline font-semibold" : "text-ink"}`}
              >
                {s.notify ? (
                  <span className="inline-flex items-center gap-1.5">
                    <BellRing size={14} aria-hidden /> Notify me: on
                  </span>
                ) : (
                  "Notify me: off"
                )}
              </button>
              <button
                type="button"
                aria-expanded={betting === `${s.strategyKey}#${s.id}`}
                onClick={() => setBetting(betting === `${s.strategyKey}#${s.id}` ? null : `${s.strategyKey}#${s.id}`)}
                className={`${action} text-accent`}
              >
                Change betting
              </button>
              {s.custom && (
                <button type="button" disabled={act.isPending} onClick={() => void stop(s)} className={`${action} text-ink-muted`}>
                  Stop watching
                </button>
              )}
            </div>
            {/* The slice's own Live / Sim switch and stake, here rather than a trip to Strategies. */}
            {betting === `${s.strategyKey}#${s.id}` &&
              (sending.data ? (
                <SegmentBetting
                  strategyKey={s.strategyKey}
                  strategyName={s.strategy}
                  segment={{ id: s.id, label: s.label }}
                  settings={sending.data.settings}
                  strategyLive={s.strategyLive}
                />
              ) : sending.error ? (
                <p className="text-xs text-destructive">Couldn&apos;t load the betting settings: {sending.error.message}</p>
              ) : (
                <Skeleton className="h-20 w-full" />
              ))}
          </div>
        )}
      </li>
    );
  };

  return (
    // The admin layout already gives the page its side margins, so none here (they were doubled before).
    <div className="space-y-5">
      <PageHeader title="Golden" subtitle="Parts of a strategy that beat the rest." />
      {/* The colour key as the colours themselves: one short line, the same rule for every figure on the page. */}
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-2 w-2 rounded-full bg-hit" />making money</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-2 w-2 rounded-full bg-loss" />losing</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-2 w-2 rounded-full bg-ink-muted" />under {FEW} picks</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="gold-chip h-2.5 w-4 rounded-sm" />proved</span>
      </p>

      <details className="rounded-xl border border-line bg-surface px-4 py-1 text-sm text-ink-muted">
        <summary className="flex min-h-11 cursor-pointer items-center font-medium text-ink">How Golden works</summary>
        <div className="space-y-2 pb-3">
          <p>
            Each slice is counted from the day it started being watched, on new matches only. Its bets are{" "}
            <b className="text-ink">part of its strategy&apos;s bets</b>, not extra ones: the figures show that part against the rest of the same strategy, real money and trial picks together.
          </p>
          <p>
            Watched quietly (no notification) until {candidateFrom} picks with known odds in profit make it a <b className="text-ink">candidate</b> (one notification).
            At {trialFrom}+, still in profit in both its older and newer bets, a <b className="text-ink">small real-money trial</b> is suggested — 1% stake, with a stop
            loss (one notification). At {fullFrom}+, once that trial is itself in profit, <b className="text-gold">full stake</b> is suggested (one
            notification). Nothing is ever switched to real money or re-staked automatically — every suggestion is the admin&apos;s call.
          </p>
          <p>
            It has to keep earning its stage: if its last 30 picks lose more than 5% per £1, the stage goes at once (with a notification), and it only comes
            back after 30 more picks back in profit.
          </p>
          <p>
            Bet one on its own with its &ldquo;Change betting&rdquo; button below (or from its strategy&apos;s card on Strategies). Safety: a slice bet with real money on
            its own goes back to trial by itself, with a notification, if it stops holding up or its own real bets lose more than {worst}% per £1 over {minBets}+
            bets.
          </p>
        </div>
      </details>

      {error ? (
        <QueryError error={error} next="/more/admin/golden" />
      ) : isLoading || !data ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <>
          {/* Live slices that have turned: the first thing to see, with a way straight to their betting switch. */}
          {watchOut.length > 0 && (
            <Card title="Needs a look" subtitle="Bet with real money, and not earning its place. It goes back to trial by itself if it stops holding up.">
              <ul className="divide-y divide-line">{watchOut.map((s) => renderSlice(s, true, s.watchOut))}</ul>
            </Card>
          )}
          <Card
            title="Being watched"
            subtitle={
              allMainSlices.length > 0
                ? `${mainSlices.length} of ${allMainSlices.length} shown · ${liveCount} on real money · ${golden} proved Golden${shelvedSlices.length > 0 ? ` · ${shelvedSlices.length} shelved below` : ""}`
                : undefined
            }
          >
            {allMainSlices.length > 0 && (
              <div className="mb-3 flex flex-wrap items-center gap-2">
                {/* Its own full-width row: squeezed beside the chips it was cut to "Filter by strat…" on a phone. */}
                <input
                  type="search"
                  inputMode="search"
                  enterKeyHint="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter by strategy or alert…"
                  aria-label="Filter by strategy or alert"
                  className="min-h-11 w-full min-w-0 rounded-md border border-line bg-surface px-3 text-base text-ink"
                />
                <div className="flex min-h-11 items-center gap-1 rounded-md bg-surface-2 p-1 text-xs">
                  {(["all", "profit", "loss"] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      aria-pressed={resultFilter === f}
                      onClick={() => setResultFilter(f)}
                      className={`min-h-9 rounded px-2.5 font-medium ${resultFilter === f ? "bg-surface text-ink shadow-sm" : "text-ink-muted"}`}
                    >
                      {f === "all" ? "All" : f === "profit" ? "Making money" : "Losing"}
                    </button>
                  ))}
                </div>
                {/* The sort as one small control beside the filter, not a second row of buttons (design polish, 8 Nov 2026). */}
                <label className="flex min-h-11 items-center gap-1.5 text-xs text-ink-muted">
                  Sort
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as "strategy" | "nextStage")}
                    className="min-h-9 rounded-md border border-line bg-surface px-2 text-xs font-medium text-ink"
                  >
                    <option value="strategy">By strategy</option>
                    <option value="nextStage">Closest to next stage</option>
                  </select>
                </label>
              </div>
            )}
            {/* Folded to one line: it's set once and rarely changed, and it pushed every slice down a phone screen. */}
            {/* Shown even with nothing watched: "doing well today" doesn't need a slice. */}
              <details className="mb-3 rounded-md bg-surface-2 px-3 text-xs text-ink-muted">
                <summary className="flex min-h-11 cursor-pointer items-center gap-1 font-medium text-ink">
                  <BellRing size={14} aria-hidden className="shrink-0" /> Alert notifications ·{" "}
                  {[data.notifyAllSlices ? "every slice" : `${allMainSlices.filter((s) => s.notify).length} slices`, data.notifyHotToday ? "doing well today" : null].filter(Boolean).join(" + ")}
                  {data.notifyLeagues === "greenOnly" ? " · green leagues" : data.notifyLeagues === "notRed" ? " · no red leagues" : ""}
                  {data.notifyHoldingOnly ? " · holding only" : ""} · quiet{" "}
                  {data.notifyQuiet === false ? "off" : "on"}
                </summary>
                <div className="pb-3">
                  {/* The two switches that cover everything at once (owner, 8 Nov 2026). */}
                  <div className="mb-3 flex flex-col gap-2">
                    <button
                      type="button"
                      aria-pressed={data.notifyAllSlices === true}
                      disabled={act.isPending}
                      onClick={() => act.mutate({ action: "alerts", allSlices: data.notifyAllSlices !== true })}
                      className={`${action} justify-between gap-3 text-left ${data.notifyAllSlices ? "bg-accent/15 text-ink" : "text-ink"}`}
                    >
                      <span>
                        <span className="block font-semibold">Every Golden slice</span>
                        <span className="block font-normal text-ink-muted">An alert in any watched slice, no need to switch each one on.</span>
                      </span>
                      <span className="shrink-0 font-semibold">{data.notifyAllSlices ? "On" : "Off"}</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={data.notifyHotToday === true}
                      disabled={act.isPending}
                      onClick={() => act.mutate({ action: "alerts", hotToday: data.notifyHotToday !== true })}
                      className={`${action} justify-between gap-3 text-left ${data.notifyHotToday ? "bg-accent/15 text-ink" : "text-ink"}`}
                    >
                      <span>
                        <span className="block font-semibold">Strategies doing well today</span>
                        <span className="block font-normal text-ink-muted">3+ settled today, in profit and at or above break-even. A same-day run is a weak guide on its own.</span>
                      </span>
                      <span className="shrink-0 font-semibold">{data.notifyHotToday ? "On" : "Off"}</span>
                    </button>
                    {/* League and holding filters (owner, 8 Nov 2026: "alerts only on performing Golden slices in green leagues"). */}
                    <div className="rounded-md bg-surface px-3 py-2.5">
                      <p className="font-semibold text-ink">Which leagues</p>
                      <p className="mb-2 text-ink-muted">Judged per strategy on its picks with known odds in each league. Grey means too few to judge.</p>
                      <div role="radiogroup" aria-label="Which leagues" className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            ["off", "Any league"],
                            ["notRed", "Skip red"],
                            ["greenOnly", "Green only"],
                          ] as const
                        ).map(([value, label]) => {
                          const on = (data.notifyLeagues ?? "off") === value;
                          return (
                            <button
                              key={value}
                              type="button"
                              role="radio"
                              aria-checked={on}
                              disabled={act.isPending}
                              onClick={() => !on && act.mutate({ action: "alerts", leagues: value })}
                              className={`press min-h-10 rounded-md px-2 text-center font-semibold transition-colors ${on ? "bg-accent/15 text-ink" : "bg-surface-2 text-ink-muted hover:text-ink"}`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-pressed={data.notifyHoldingOnly === true}
                      disabled={act.isPending}
                      onClick={() => act.mutate({ action: "alerts", holdingOnly: data.notifyHoldingOnly !== true })}
                      className={`${action} justify-between gap-3 text-left ${data.notifyHoldingOnly ? "bg-accent/15 text-ink" : "text-ink"}`}
                    >
                      <span>
                        <span className="block font-semibold">Only slices holding up</span>
                        <span className="block font-normal text-ink-muted">Skip Golden alerts from slices that have slipped from their stage.</span>
                      </span>
                      <span className="shrink-0 font-semibold">{data.notifyHoldingOnly ? "On" : "Off"}</span>
                    </button>
                  </div>
                  <p>
                    Switch &ldquo;Notify me&rdquo; on for a slice (open it below) to get a notification the moment one of its alerts arrives: the match, the
                    bet, the price and whether GoalBrew bets it. One per alert, even if it&apos;s in several slices. Each has a &ldquo;Mute these&rdquo; button.
                  </p>
                  <button
                    type="button"
                    aria-pressed={data.notifyQuiet !== false}
                    disabled={act.isPending}
                    onClick={() =>
                      act.mutate({
                        action: "quiet",
                        quiet: data.notifyQuiet === false,
                      })
                    }
                    className={`${action} mt-2 text-ink`}
                  >
                    Quiet 23:00–07:00: {data.notifyQuiet === false ? "off" : "on"}
                  </button>
                </div>
              </details>
            {/* A switch that couldn't be saved says so here, near the switches, not only at the foot of the page. */}
            {act.error && <p className="mb-3 text-xs text-destructive">Couldn&apos;t save that: {act.error.message}</p>}
            {mainSlices.length === 0 ? (
              <p className="text-sm text-ink-muted">{allMainSlices.length === 0 ? "Nothing is being watched yet." : "Nothing matches that filter."}</p>
            ) : sortBy === "nextStage" ? (
              <ul className="divide-y divide-line">
                {[...mainSlices].sort((a, b) => (a.nextStage?.picksAway ?? Infinity) - (b.nextStage?.picksAway ?? Infinity)).map((s) => renderSlice(s, true))}
              </ul>
            ) : (
              <div className="space-y-5">
                {byStrategy(mainSlices).map((g) => (
                  <section key={g.strategy}>
                    <h3 className="text-sm font-semibold text-ink">
                      {g.strategy}{" "}
                      <span className="font-normal text-ink-muted">
                        · {g.slices.length}
                        {g.slices.some((s) => s.bet?.live) && ` · ${g.slices.filter((s) => s.bet?.live).length} Real money`}
                      </span>
                    </h3>
                    <ul className="mt-1 divide-y divide-line">{g.slices.map((s) => renderSlice(s, false))}</ul>
                  </section>
                ))}
              </div>
            )}
          </Card>

          {shelvedSlices.length > 0 && (
            <details className="rounded-xl border border-line bg-surface px-4 py-1 text-sm" onToggle={(e) => setShelvedOpen(e.currentTarget.open)}>
              <summary className="flex min-h-11 cursor-pointer items-center font-medium text-ink">Shelved ({shelvedSlices.length})</summary>
              {shelvedOpen && <div className="space-y-1 pb-3">
                <p className="text-xs text-ink-muted">
                  Tucked away, not deleted: no picks for two weeks, the same picks as another slice, a stage it lost, or clearly losing. Still counted in its strategy&apos;s
                  figures, and one comes back to the main list by itself if its record turns.
                </p>
                <ul className="divide-y divide-line">{shelvedSlices.map((s) => renderSlice(s, true))}</ul>
              </div>}
            </details>
          )}

          {quietSlices.length > 0 && (
            <details className="rounded-xl border border-line bg-surface px-4 py-1 text-sm" onToggle={(e) => setQuietOpen(e.currentTarget.open)}>
              <summary className="flex min-h-11 cursor-pointer items-center font-medium text-ink">Watched quietly by the finder ({quietSlices.length})</summary>
              {quietOpen && <div className="space-y-1 pb-3">
                <p className="text-xs text-ink-muted">
                  New ideas the finder found itself, counted from the day found. No notifications yet: once one reaches {candidateFrom} picks with known odds in profit,
                  you&apos;ll be told it&apos;s a candidate.
                </p>
                <ul className="divide-y divide-line">
                  {quietSlices.map((s) => (
                    <li key={`${s.strategyKey}#${s.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                      <span className="min-w-0">
                        <span className="block text-ink-muted">{s.strategy}</span>
                        <span className="block font-medium text-ink">{sliceName(s.label)}</span>
                      </span>
                      <span className="shrink-0 tabular-nums text-ink-muted">
                        {s.counted} of {candidateFrom}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>}
            </details>
          )}

          <Card
            title="Suggested by the Golden finder"
            subtitle={`Beat the rest in both its older and newer bets; proved on new matches once watched.${
              checked && !Number.isNaN(checked.getTime()) ? ` Last checked ${dayTime.format(checked)}.` : ""
            }`}
          >
            {data.suggestions.list.length === 0 ? (
              <p className="text-sm text-ink-muted">Nothing new stands out right now. You&apos;ll get a notification when it does.</p>
            ) : (
              <ul className="divide-y divide-line">
                {data.suggestions.list.map((g) => (
                  <li key={`${g.strategyKey}#${g.rule.join("+")}`} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs text-ink-muted">{g.strategy}</span>
                      <span className="block font-medium text-ink">{sliceName(g.label)}</span>
                      <span className="mt-0.5 block text-xs tabular-nums text-ink-muted">
                        <span className={judged(g.slice.roi, g.slice.n)}>{signedPct(g.slice.roi)}</span> per £1 over {g.slice.n} picks
                        {g.slice.n > 0 && ` (${Math.round((g.slice.hits / g.slice.n) * 100)}% won, likely ${signedPct(g.slice.low)} or better)`} · the rest{" "}
                        <span className={judged(g.rest.roi, g.rest.n)}>{signedPct(g.rest.roi)}</span> over {g.rest.n}
                      </span>
                      <span className="block text-xs tabular-nums text-ink-muted">
                        Older half {signedPct(g.halves[0]?.slice)} vs {signedPct(g.halves[0]?.rest)} · newer half {signedPct(g.halves[1]?.slice)} vs{" "}
                        {signedPct(g.halves[1]?.rest)}
                      </span>
                    </span>
                    <button type="button" disabled={act.isPending} onClick={() => void watch(g)} className={`${action} shrink-0 text-ink`}>
                      Watch it
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {act.error && <p className="mt-2 text-xs text-destructive">{act.error.message}</p>}
          </Card>
        </>
      )}
    </div>
  );
}
