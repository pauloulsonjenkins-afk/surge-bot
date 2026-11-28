/**
 * Where Telegram says it sent a login code, in words for the sign-in page (Settings > Telegram).
 *
 * Telegram chooses: the Telegram app, a text message, a call, the account's login email, or, for some new sign-ins,
 * nowhere until a login email is set up. The page used to say only "Code sent to your Telegram app", so a code that went
 * elsewhere (or nowhere) looked like one that never came (28 Nov 2026).
 */

interface SentCodeLike {
  className?: string;
  type?: { className?: string; emailPattern?: string; prefix?: string; length?: number } | null;
  nextType?: { className?: string } | null;
}

const VIA: Record<string, string> = {
  "auth.SentCodeTypeApp": "your Telegram app: a message in the chat called “Telegram” (blue tick), on any phone or computer where you’re signed in",
  "auth.SentCodeTypeSms": "a text message to your phone",
  "auth.SentCodeTypeSmsWord": "a text message to your phone (a word, not digits)",
  "auth.SentCodeTypeSmsPhrase": "a text message to your phone (a phrase, not digits)",
  "auth.SentCodeTypeFirebaseSms": "a text message to your phone",
  "auth.SentCodeTypeFragmentSms": "a text message through Fragment, for an anonymous number",
  "auth.SentCodeTypeCall": "a phone call that reads the code out",
  "auth.SentCodeTypeFlashCall": "a call that rings once: the code is the number that called",
  "auth.SentCodeTypeMissedCall": "a missed call: the code is the last digits of the number that called",
};

/** Where the code went, from Telegram's answer to auth.SendCode / auth.ResendCode. */
export function describeSentCode(sent: unknown): string {
  const s = (sent ?? {}) as SentCodeLike;
  if (s.className === "auth.SentCodeSuccess") return "nowhere: Telegram signed in straight away";
  const type = s.type?.className ?? "";
  if (type === "auth.SentCodeTypeEmailCode") return `your login email${s.type?.emailPattern ? ` (${s.type.emailPattern})` : ""}`;
  if (type === "auth.SentCodeTypeSetUpEmailRequired")
    return "nowhere yet: Telegram wants a login email set up on this account before it sends a code to a new sign-in, which this page can't do";
  if (type === "auth.SentCodeTypeMissedCall" && s.type?.prefix) return `${VIA[type]} (it starts ${s.type.prefix})`;
  return VIA[type] ?? `somewhere this page doesn't know (Telegram's “${type || "no type"}”)`;
}

/** How asking again would send it, if Telegram offers another way; null if it doesn't. */
export function describeNextCode(sent: unknown): string | null {
  const next = ((sent ?? {}) as SentCodeLike).nextType?.className;
  return next ? (VIA[next] ?? next) : null;
}
