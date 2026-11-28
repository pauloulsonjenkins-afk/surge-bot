/**
 * Bridges GramJS's interactive login callbacks (phone number, code, 2FA
 * password) to a stateless HTTP admin flow.
 *
 * client.start() expects async callbacks that resolve with each value as
 * it's needed. Here those callbacks return promises that stay pending until
 * the matching HTTP request arrives (POST .../login/code, .../login/password),
 * instead of reading from a terminal — there isn't one.
 */

type LoginStatus =
  | "idle"
  | "connecting"
  | "awaiting_code"
  | "awaiting_password"
  | "awaiting_qr"
  | "logged_in"
  | "error";

interface PendingResolvers {
  code?: (value: string) => void;
  password?: (value: string) => void;
}

class LoginFlowState {
  status: LoginStatus = "idle";
  error: string | null = null;
  sessionString: string | null = null;
  /** When the current attempt began (ms), so one that has hung can be replaced. */
  startedAt = 0;
  /** Counts attempts, so a replaced attempt's late callbacks leave the new one alone. */
  attempt = 0;
  /** The number the current attempt signs in, so "send it another way" works after the page is reloaded. Never shown. */
  phoneNumber: string | null = null;
  /** Where Telegram says it sent the code, and how asking again would send it (telegram/sent-code.ts). */
  codeSentTo: string | null = null;
  codeNext: string | null = null;
  /** Sign-in by QR code: the tg://login link the page draws as a QR code, and when Telegram expires it (unix seconds). */
  qrUrl: string | null = null;
  qrExpires: number | null = null;
  private pending: PendingResolvers = {};

  reset(): void {
    this.attempt++;
    this.startedAt = Date.now();
    this.status = "idle";
    this.error = null;
    this.sessionString = null;
    this.codeSentTo = null;
    this.codeNext = null;
    this.qrUrl = null;
    this.qrExpires = null;
    this.pending = {};
  }

  /** A new QR code to scan (Telegram replaces it about every 30 seconds until one is scanned). */
  showQr(url: string, expires: number): void {
    this.status = "awaiting_qr";
    this.qrUrl = url;
    this.qrExpires = expires;
  }

  waitForCode(): Promise<string> {
    this.status = "awaiting_code";
    return new Promise((resolve) => {
      this.pending.code = resolve;
    });
  }

  waitForPassword(): Promise<string> {
    this.status = "awaiting_password";
    this.qrUrl = null;
    return new Promise((resolve) => {
      this.pending.password = resolve;
    });
  }

  submitCode(code: string): boolean {
    if (!this.pending.code) return false;
    const resolve = this.pending.code;
    this.pending.code = undefined;
    this.status = "connecting";
    resolve(code);
    return true;
  }

  submitPassword(password: string): boolean {
    if (!this.pending.password) return false;
    const resolve = this.pending.password;
    this.pending.password = undefined;
    this.status = "connecting";
    resolve(password);
    return true;
  }

  fail(message: string): void {
    this.qrUrl = null;
    this.status = "error";
    this.error = message;
  }

  succeed(sessionString: string): void {
    this.qrUrl = null;
    this.status = "logged_in";
    this.sessionString = sessionString;
  }
}

/** The link a QR code carries for Telegram's "Link Desktop Device": the login token, base64url without padding. */
export function qrLoginUrl(token: Uint8Array): string {
  return `tg://login?token=${Buffer.from(token).toString("base64url")}`;
}

/** One login attempt at a time — a single-admin setup flow, not a multi-user one. */
export const loginFlow = new LoginFlowState();
