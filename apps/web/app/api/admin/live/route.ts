import { NextResponse } from "next/server";
import { fetchLivePicks, toAdminPick, toResultsPick, toTradeLogPick, type PickWindow } from "@/server/engine-client";
import { isAdmin, unauthorized } from "@/server/access";
import { engineFailed } from "@/server/public-error";

// Signed-in only. Used by the Results page, which needs a little more than the public view.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!(await isAdmin())) {
    return unauthorized();
  }
  const { searchParams } = new URL(request.url);
  const limitParam = Number(searchParams.get("limit"));
  // ?hours=24 = the last 24 hours; ?date=YYYY-MM-DD = one UK day. Either allows a bigger list.
  const hours = Number(searchParams.get("hours"));
  const date = searchParams.get("date") ?? "";
  let window: PickWindow = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) window = { date };
  else if (Number.isFinite(hours) && hours > 0) window = { hours: Math.min(Math.floor(hours), 24 * 31) };
  const max = window ? 1000 : 200;
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(Math.floor(limitParam), max) : window ? 1000 : 50;
  try {
    const picks = await fetchLivePicks(limit, window);
    // ?lean=1: only what the Trade Log shows; ?view=results: only what the Results page shows.
    if (searchParams.get("lean") === "1") return NextResponse.json({ picks: picks.map(toTradeLogPick) });
    if (searchParams.get("view") === "results") return NextResponse.json({ picks: picks.map(toResultsPick) });
    return NextResponse.json({ picks: picks.map(toAdminPick) });
  } catch (err) {
    return engineFailed(err);
  }
}