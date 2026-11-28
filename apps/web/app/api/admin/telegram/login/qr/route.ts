import { NextResponse } from "next/server";
import { telegramLoginQr } from "@/server/telegram-admin-client";
import { engineErrorStatus } from "@/server/engine-client";
import { isAdmin, unauthorized } from "@/server/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Starts a sign-in by QR code (scanned from the Telegram app), replacing any sign-in still waiting for its code. */
export async function POST() {
  if (!(await isAdmin())) return unauthorized();
  try {
    return NextResponse.json(await telegramLoginQr());
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "unknown_error" }, { status: engineErrorStatus(err) });
  }
}
