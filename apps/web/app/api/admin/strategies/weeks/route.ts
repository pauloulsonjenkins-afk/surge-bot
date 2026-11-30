import { NextResponse } from "next/server";
import { fetchStrategyWeeks } from "@/server/engine-client";
import { isAdmin, unauthorized } from "@/server/access";
import { engineFailed } from "@/server/public-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Strategies → Weekly: each strategy's £ by week (admin only). */
export async function GET() {
  if (!(await isAdmin())) return unauthorized();
  try {
    return NextResponse.json(await fetchStrategyWeeks());
  } catch (err) {
    return engineFailed(err);
  }
}
