import { NextResponse } from "next/server";
import { fetchGolden, goldenAction, type GoldenReport, type LeagueFilter } from "@/server/engine-client";
import { isAdmin, unauthorized } from "@/server/access";
import { goldenPage, goldenStatus, liveSlices } from "@/lib/strategy-summary";
import { engineFailed } from "@/server/public-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Golden: watched slices and the finder's suggestions (admin only). ?view=live: only the slices betting real money;
 * ?view=status: only each slice's stage and pick count (Live's Golden lines, the strategy cards); ?view=page: what the
 * Golden page shows (all in strategy-summary.ts).
 */
export async function GET(request: Request) {
  if (!(await isAdmin())) return unauthorized();
  try {
    const report = await fetchGolden();
    const view = new URL(request.url).searchParams.get("view");
    if (view === "live") return NextResponse.json({ slices: liveSlices(report.slices) });
    if (view === "status") return NextResponse.json(goldenStatus(report));
    if (view === "page") return NextResponse.json(goldenPage(report));
    return NextResponse.json(report);
  } catch (err) {
    return engineFailed(err);
  }
}

/**
 * Body: { action: "watch", strategyKey, rule }, { action: "unwatch", strategyKey, id }, { action: "notify", strategyKey,
 * id, on } (a slice's alert notifications; also the notification's own Mute button) or { action: "quiet", quiet }.
 * Answers with the report after the change: as the Golden page shows it with ?view=page, otherwise in full.
 */
export async function POST(request: Request) {
  if (!(await isAdmin())) return unauthorized();
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const page = new URL(request.url).searchParams.get("view") === "page";
  const reply = (report: GoldenReport) => NextResponse.json(page ? goldenPage(report) : report);
  try {
    if (b.action === "quiet" && typeof b.quiet === "boolean") return reply(await goldenAction({ action: "quiet", quiet: b.quiet }));
    // { action: "alerts", allSlices?, hotToday?, leagues?, holdingOnly? }: every Golden slice, strategies doing well today,
    // only in green / not-red leagues, only slices holding their stage (golden-notify.ts).
    if (b.action === "alerts") {
      const leagues: LeagueFilter | undefined = b.leagues === "off" || b.leagues === "notRed" || b.leagues === "greenOnly" ? b.leagues : undefined;
      const patch = {
        ...(typeof b.allSlices === "boolean" ? { allSlices: b.allSlices } : {}),
        ...(typeof b.hotToday === "boolean" ? { hotToday: b.hotToday } : {}),
        ...(leagues ? { leagues } : {}),
        ...(typeof b.holdingOnly === "boolean" ? { holdingOnly: b.holdingOnly } : {}),
      };
      if (Object.keys(patch).length > 0) return reply(await goldenAction({ action: "alerts", ...patch }));
    }
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't change that." }, { status: 400 });
  }
  if (typeof b.strategyKey !== "string") return NextResponse.json({ error: "Which strategy?" }, { status: 400 });
  try {
    if (b.action === "notify" && typeof b.id === "string" && typeof b.on === "boolean") return reply(await goldenAction({ action: "notify", strategyKey: b.strategyKey, id: b.id, on: b.on }));
    if (b.action === "watch" && Array.isArray(b.rule)) return reply(await goldenAction({ action: "watch", strategyKey: b.strategyKey, rule: b.rule.map(String) }));
    if (b.action === "unwatch" && typeof b.id === "string") return reply(await goldenAction({ action: "unwatch", strategyKey: b.strategyKey, id: b.id }));
    return NextResponse.json({ error: "What should change?" }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't change that." }, { status: 400 });
  }
}
