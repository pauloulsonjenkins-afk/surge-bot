/** Where Telegram says it sent a login code, in words for the sign-in page (src/telegram/sent-code.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeNextCode, describeSentCode } from "../src/telegram/sent-code";

const sent = (type: string, extra: Record<string, unknown> = {}, next?: string) => ({
  className: "auth.SentCode",
  type: { className: type, ...extra },
  ...(next ? { nextType: { className: next } } : {}),
});

test("each way Telegram sends a code is named in plain words", () => {
  assert.match(describeSentCode(sent("auth.SentCodeTypeApp")), /chat called “Telegram”/);
  assert.equal(describeSentCode(sent("auth.SentCodeTypeSms")), "a text message to your phone");
  assert.equal(describeSentCode(sent("auth.SentCodeTypeFirebaseSms")), "a text message to your phone");
  assert.equal(describeSentCode(sent("auth.SentCodeTypeEmailCode", { emailPattern: "p***@g***.com" })), "your login email (p***@g***.com)");
  assert.match(describeSentCode(sent("auth.SentCodeTypeSetUpEmailRequired")), /^nowhere yet: Telegram wants a login email/);
  assert.match(describeSentCode(sent("auth.SentCodeTypeMissedCall", { prefix: "+4420" })), /missed call.*starts \+4420/);
  assert.match(describeSentCode({ className: "auth.SentCodeSuccess" }), /signed in straight away/);
});

test("an answer it doesn't know, or none, still says something", () => {
  assert.match(describeSentCode(sent("auth.SentCodeTypeSomethingNew")), /doesn't know.*SentCodeTypeSomethingNew/);
  assert.match(describeSentCode(undefined), /no type/);
});

test("how asking again would send it, when Telegram offers another way", () => {
  assert.equal(describeNextCode(sent("auth.SentCodeTypeApp", {}, "auth.SentCodeTypeSms")), "a text message to your phone");
  assert.equal(describeNextCode(sent("auth.SentCodeTypeApp")), null);
});
