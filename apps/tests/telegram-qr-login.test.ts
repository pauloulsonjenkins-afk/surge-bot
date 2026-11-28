/** Sign-in by QR code (Settings > Telegram): the link the QR code carries, and the sign-in state around it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { loginFlow, qrLoginUrl } from "../src/telegram/session-flow";

test("the QR code carries Telegram's login link: the token in base64url, without padding", () => {
  const token = Buffer.from([0xfb, 0xff, 0x00, 0x10, 0x3e]);
  assert.equal(qrLoginUrl(token), "tg://login?token=-_8AED4");
  assert.ok(!qrLoginUrl(new Uint8Array(32).fill(255)).split("token=")[1]!.includes("="), "no padding");
});

test("a QR code is shown until the sign-in moves on, and a new attempt starts clean", () => {
  loginFlow.reset();
  const first = loginFlow.attempt;
  loginFlow.showQr("tg://login?token=abc", 1_800_000_000);
  assert.equal(loginFlow.status, "awaiting_qr");
  assert.equal(loginFlow.qrUrl, "tg://login?token=abc");
  void loginFlow.waitForPassword();
  assert.equal(loginFlow.status, "awaiting_password");
  assert.equal(loginFlow.qrUrl, null, "scanned: the code is no longer shown");
  loginFlow.showQr("tg://login?token=def", 1_800_000_030);
  loginFlow.reset();
  assert.equal(loginFlow.attempt, first + 1);
  assert.equal(loginFlow.qrUrl, null);
  assert.equal(loginFlow.qrExpires, null);
  assert.equal(loginFlow.status, "idle");
});
