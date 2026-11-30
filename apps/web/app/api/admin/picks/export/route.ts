import { NextResponse } from "next/server";
import { fetchPicksExport } from "@/server/engine-client";
import { isAdmin, unauthorized } from "@/server/access";
import { engineFailed } from "@/server/public-error";

// Admin only. Every pick ever received, with stats, prices, results and money, as a CSV file that opens in Excel.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await isAdmin())) {
    return unauthorized();
  }
  try {
    const csv = await fetchPicksExport();
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="goalbrew-all-picks-${day}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return engineFailed(err);
  }
}
