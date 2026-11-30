import { NextRequest, NextResponse } from "next/server";
import { telegramLoginStart } from "@/server/telegram-admin-client";
import { isAdmin, unauthorized } from "@/server/access";
import { engineFailed } from "@/server/public-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!(await isAdmin())) return unauthorized();
  try {
    const body = await request.json();
    const phoneNumber = typeof body?.phoneNumber === "string" ? body.phoneNumber : "";
    const restart = body?.restart === true;
    // Starting again (to have the code sent another way) may leave the number out: the engine reuses the waiting one's.
    if (!phoneNumber && !restart) return NextResponse.json({ error: "phoneNumber is required." }, { status: 400 });
    return NextResponse.json(await telegramLoginStart(phoneNumber, { bySms: body?.bySms === true, restart }));
  } catch (err) {
    return engineFailed(err);
  }
}
