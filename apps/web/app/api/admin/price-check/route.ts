import { NextResponse } from "next/server";
import { fetchPriceCheck } from "@/server/engine-client";
import { isAdmin, unauthorized } from "@/server/access";
import { engineFailed } from "@/server/public-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Whether each strategy's alert price beats Betfair's price a few minutes later (admin only). ?days=1..365 */
export async function GET(request: Request) {
  if (!(await isAdmin())) return unauthorized();
  const days = Number(new URL(request.url).searchParams.get("days")) || 30;
  try {
    return NextResponse.json(await fetchPriceCheck(days));
  } catch (err) {
    return engineFailed(err);
  }
}
