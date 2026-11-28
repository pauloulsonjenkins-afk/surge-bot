"use client";

import { useEffect, useRef, useState } from "react";

type LoginStatus = "idle" | "connecting" | "awaiting_code" | "awaiting_password" | "awaiting_qr" | "logged_in" | "error";

interface Chat {
  id: string;
  title: string;
  kind: "channel" | "group" | "bot" | "person";
}

/** A failed step, with the HTTP status (409: a sign-in is already waiting for its code). */
class StepError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * A reply as JSON. DigitalOcean answers some failures with its own HTML page instead of the site's reply, which used to
 * show as "Unexpected token '<' ... is not valid JSON" (28 Nov 2026): that becomes a plain message.
 */
async function readReply<T>(res: Response): Promise<T & { error?: string }> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T & { error?: string };
  } catch {
    throw new StepError(`GoalBrew's engine didn't answer properly (error ${res.status}). Wait a minute and try again.`, res.status);
  }
}

async function postJson<T>(url: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await readReply<T>(res);
  if (!res.ok) throw new StepError(data.error ?? `Request failed (${res.status}).`, res.status);
  return data;
}

interface StatusReply {
  status: LoginStatus;
  error: string | null;
  sessionString: string | null;
  listener?: { watching: string | null; lastAlertAt: string | null };
  codeSentTo?: string | null;
  codeNext?: string | null;
  qrUrl?: string | null;
}

/**
 * The QR code for Telegram's "Link Desktop Device", drawn here in the browser (the login link never goes to another
 * service). The qrcode package is loaded only when a code is shown.
 */
function QrCode({ url }: { url: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void import("qrcode")
      .then((m) => m.default.toString(url, { type: "svg", margin: 2, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } }))
      .then((s) => {
        if (live) setSvg(s);
      })
      .catch(() => {
        if (live) setSvg(null);
      });
    return () => {
      live = false;
    };
  }, [url]);
  if (!svg) return <p className="text-sm text-ink-muted">Drawing the code…</p>;
  return (
    // A data URL of an SVG made here: next/image adds nothing for it.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`} width={240} height={240} alt="QR code to scan with the Telegram app" className="rounded-md" />
  );
}

/** DigitalOcean's page for the engine's settings, where TELEGRAM_SESSION is kept. */
const ENGINE_SETTINGS_URL = "https://cloud.digitalocean.com/apps/82fe2655-1667-41c3-b8f6-a8857eb84de7/settings/surge-bot-apps-web";

/** The new login and what to do with it, in plain steps: without them the engine forgets it at the next restart. */
function SaveSession({ sessionString, chatId }: { sessionString: string; chatId: string | null }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-3 rounded-lg border border-line p-3">
      <p className="text-sm font-medium text-ink">One more step, or GoalBrew forgets this login at its next restart (every update restarts it)</p>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-ink-muted">
        <li>Copy GoalBrew’s new Telegram key below.</li>
        <li>
          Open{" "}
          <a href={ENGINE_SETTINGS_URL} target="_blank" rel="noreferrer" className="text-accent underline">
            the engine’s settings in DigitalOcean
          </a>{" "}
          (seashell-app → Settings → surge-bot-apps-web), then Environment Variables → Edit.
        </li>
        <li>Find TELEGRAM_SESSION, replace its value with the copied key, and press Save.</li>
        {chatId && <li>Check TELEGRAM_SOURCE_CHAT_ID is {chatId}; change it only if it isn’t.</li>}
      </ol>
      <p className="mt-2 text-xs text-ink-muted">
        DigitalOcean then restarts the engine with the new key (about 4 minutes). Alerts keep coming in meanwhile. Keep the key private:
        it lets anyone read this Telegram account.
      </p>
      <textarea
        readOnly
        value={sessionString}
        className="mt-2 w-full rounded-md border border-line bg-surface-2 p-2 font-mono text-xs text-ink"
        rows={3}
        onFocus={(e) => e.currentTarget.select()}
      />
      <button
        type="button"
        onClick={() =>
          void navigator.clipboard
            .writeText(sessionString)
            .then(() => setCopied(true))
            .catch(() => setCopied(false))
        }
        className="mt-1 rounded-md border border-line px-3 py-1.5 text-xs font-medium text-ink"
      >
        {copied ? "Copied" : "Copy the key"}
      </button>
    </div>
  );
}

export default function TelegramConnection() {
  const [phoneNumber, setPhoneNumber] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<LoginStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [sessionString, setSessionString] = useState<string | null>(null);
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [watching, setWatching] = useState<{ chatId: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Whether the engine is reading alerts now (from its saved session), so a working connection isn't shown as a login form.
  const [listener, setListener] = useState<{ watching: string | null; lastAlertAt: string | null } | null>(null);
  const [relogin, setRelogin] = useState(false);
  // Where Telegram says it sent the code, and how asking again would send it.
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [codeNext, setCodeNext] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Polls the engine's sign-in until it's logged in or failed. Only setters and a ref, so the first effect can call it.
  function startPolling() {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const data = await readReply<StatusReply>(await fetch("/api/admin/telegram/login/status"));
        if (!data.status) return;
        setStatus(data.status);
        setError(data.error ?? null);
        setCodeSentTo(data.codeSentTo ?? null);
        setCodeNext(data.codeNext ?? null);
        setQrUrl(data.qrUrl ?? null);
        if (data.sessionString) setSessionString(data.sessionString);
        if (data.status === "logged_in" || data.status === "error") {
          if (pollRef.current) clearInterval(pollRef.current);
          if (data.status === "logged_in") void loadChats();
        }
      } catch {
        // transient — next poll will retry
      }
    }, 1500);
  }

  async function loadChats() {
    try {
      const data = await readReply<{ chats: Chat[] }>(await fetch("/api/admin/telegram/login/chats"));
      if (data.error) throw new Error(data.error);
      setChats(data.chats);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load chats.");
    }
  }

  useEffect(() => {
    void fetch("/api/admin/telegram/login/status")
      .then((r) => readReply<StatusReply>(r))
      .then((d) => {
        setListener(d.listener ?? null);
        // A sign-in already under way (the page was reloaded or opened again while it waited for the code): carry on
        // with it. Starting another sent a new code and was refused while this one waited (28 Nov 2026).
        const waiting = d.status === "connecting" || d.status === "awaiting_code" || d.status === "awaiting_password" || d.status === "awaiting_qr";
        if (waiting || (d.status === "logged_in" && d.sessionString)) {
          setRelogin(true);
          setStatus(d.status);
          if (d.sessionString) setSessionString(d.sessionString);
          if (waiting) startPolling();
          else void loadChats();
        }
      })
      .catch(() => {});
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
    // Once, on opening the page: startPolling and loadChats only use setters and a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submitPhone() {
    setBusy(true);
    setError(null);
    try {
      await postJson("/api/admin/telegram/login/start", { phoneNumber });
      setStatus("connecting");
      startPolling();
    } catch (err) {
      if (err instanceof StepError && err.status === 409) {
        // One is already waiting for its code: show its code box instead of starting another.
        setStatus("connecting");
        startPolling();
        setError("A sign-in is already waiting for its code. Type the newest code Telegram sent you.");
      } else {
        setError(err instanceof Error ? err.message : "Failed to start login.");
      }
    } finally {
      setBusy(false);
    }
  }

  // No code at all: sign in by scanning a QR code from the Telegram app instead (replaces a sign-in waiting for its code).
  async function startQr() {
    setBusy(true);
    setError(null);
    setQrUrl(null);
    try {
      await postJson("/api/admin/telegram/login/qr", {});
      setRelogin(true);
      setStatus("connecting");
      startPolling();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start the QR sign-in.");
    } finally {
      setBusy(false);
    }
  }

  // The code didn't come: start again, asking Telegram for a text message (it replaces the sign-in waiting for its code).
  async function resendBySms() {
    setBusy(true);
    setError(null);
    setCodeSentTo(null);
    try {
      await postJson("/api/admin/telegram/login/start", { phoneNumber, bySms: true, restart: true });
      setStatus("connecting");
      startPolling();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't ask for a text message.");
    } finally {
      setBusy(false);
    }
  }

  async function submitCode() {
    setBusy(true);
    setError(null);
    try {
      await postJson("/api/admin/telegram/login/code", { code });
      setCode("");
      setStatus("connecting");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit code.");
    } finally {
      setBusy(false);
    }
  }

  async function submitPassword() {
    setBusy(true);
    setError(null);
    try {
      await postJson("/api/admin/telegram/login/password", { password });
      setPassword("");
      setStatus("connecting");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit password.");
    } finally {
      setBusy(false);
    }
  }

  async function watchChat(chatId: string) {
    setBusy(true);
    setError(null);
    try {
      const result = await postJson<{ chatId: string; note: string }>("/api/admin/telegram/login/watch", {
        chatId,
      });
      setWatching(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start watching that chat.");
    } finally {
      setBusy(false);
    }
  }

  if (listener?.watching && status === "idle" && !relogin) {
    const last = listener.lastAlertAt
      ? new Date(listener.lastAlertAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" })
      : null;
    return (
      <div>
        <h3 className="text-sm font-medium text-ink">Telegram connection</h3>
        <p className="mt-1 text-xs text-hit">Connected: reading your alerts{last ? `, last one stored ${last}` : ""}.</p>
        <button type="button" onClick={() => setRelogin(true)} className="mt-3 rounded-md border border-line px-3 py-1.5 text-xs font-medium text-ink">
          Log in again
        </button>
        <p className="mt-1 text-xs text-ink-muted">Only needed if Telegram signed the engine out, or to watch a different chat.</p>
      </div>
    );
  }

  return (
    <div>
      <h3 className="text-sm font-medium text-ink">Telegram connection</h3>
      <p className="mt-1 text-xs text-ink-muted">
        Log in with your own Telegram account so the engine can read your alerts from the group/channel
        you’re already in.
      </p>

      {error && (
        <p className="mt-4 rounded-lg bg-loss/15 px-3 py-2 text-sm text-ink">{error}</p>
      )}

      {watching ? (
        <div className="mt-4 space-y-3">
          <p className="rounded-md border border-line bg-surface-2 px-3 py-2 text-sm text-ink">
            Now watching chat {watching.chatId}. Picks from it will appear on the Picks tab.
          </p>
          {sessionString && <SaveSession sessionString={sessionString} chatId={watching.chatId} />}
        </div>
      ) : status === "logged_in" && chats ? (
        <div className="mt-4 space-y-2">
          <p className="text-sm text-ink-muted">
            Pick the chat your alerts land in — look for the personal alerts bot (labelled “bot” below), not
            a group.
          </p>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {chats.map((c) => (
              <li key={c.id} className="flex items-center justify-between px-3 py-2">
                <span className="text-sm text-ink">
                  {c.title} <span className="text-xs text-ink-muted">({c.kind})</span>
                </span>
                <button
                  disabled={busy}
                  onClick={() => watchChat(c.id)}
                  className="rounded-md bg-accent px-3 py-1 text-xs font-medium text-accent-ink disabled:opacity-50"
                >
                  Watch
                </button>
              </li>
            ))}
          </ul>
          {chats.length === 0 && <p className="text-sm text-ink-muted">No chats found on this account.</p>}
        </div>
      ) : status === "awaiting_code" ? (
        <div className="mt-4 space-y-2">
          <label className="block text-sm text-ink-muted">
            {codeSentTo ? <>Telegram says it sent the code to {codeSentTo}.</> : "Telegram is sending a code."} If several came, use the newest.
          </label>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="12345"
            className="w-full rounded-md border border-line px-3 py-2 text-sm text-ink"
          />
          <button
            disabled={busy || !code}
            onClick={submitCode}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:opacity-50"
          >
            Submit code
          </button>
          <div className="pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void startQr()}
              className="rounded-md border border-line px-3 py-1.5 text-xs font-medium text-ink disabled:opacity-50"
            >
              No code? Sign in with a QR code instead
            </button>
          </div>
          {codeNext ? (
            <div className="pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void resendBySms()}
                className="rounded-md border border-line px-3 py-1.5 text-xs font-medium text-ink disabled:opacity-50"
              >
                No code? Send it another way
              </button>
              <p className="mt-1 text-xs text-ink-muted">
                Wait a minute for it first. Telegram says asking again sends it by {codeNext}. This starts again and cancels the code already sent.
              </p>
            </div>
          ) : (
            // Telegram offers no other way (28 Nov 2026: asking for a text message only got SEND_CODE_UNAVAILABLE).
            codeSentTo && (
              <p className="pt-2 text-xs text-ink-muted">
                Telegram offers no other way for this account. Open the Telegram app, search for “Telegram” (the official chat with a
                blue tick, which may be muted or archived), and use the newest “Login code” there.
              </p>
            )
          )}
        </div>
      ) : status === "awaiting_qr" ? (
        <div className="mt-4 space-y-3">
          <p className="text-sm font-medium text-ink">Sign in with a QR code</p>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-ink-muted">
            <li>Show this page on a computer or tablet: the phone that scans can’t show the code too.</li>
            <li>On your phone, open Telegram → Settings → Devices → Link Desktop Device.</li>
            <li>Point the phone’s camera at this code. It changes every 30 seconds; that’s normal.</li>
          </ol>
          {qrUrl ? <QrCode url={qrUrl} /> : <p className="text-sm text-ink-muted">Getting a code from Telegram…</p>}
          <p className="text-xs text-ink-muted">After the scan, this page may ask for your two-step password, then for the chat to watch.</p>
        </div>
      ) : status === "awaiting_password" ? (
        <div className="mt-4 space-y-2">
          <label className="block text-sm text-ink-muted">Two-factor password (your Telegram cloud password)</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-md border border-line px-3 py-2 text-sm text-ink"
          />
          <button
            disabled={busy || !password}
            onClick={submitPassword}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:opacity-50"
          >
            Submit password
          </button>
        </div>
      ) : status === "connecting" ? (
        <p className="mt-4 text-sm text-ink-muted">Connecting…</p>
      ) : (
        <div className="mt-4 space-y-2">
          <label className="block text-sm text-ink-muted">Phone number (international format, e.g. +447700900000)</label>
          <input
            value={phoneNumber}
            onChange={(e) => setPhoneNumber(e.target.value)}
            placeholder="+447700900000"
            className="w-full rounded-md border border-line px-3 py-2 text-sm text-ink"
          />
          <button
            disabled={busy || !phoneNumber}
            onClick={submitPhone}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:opacity-50"
          >
            Log in
          </button>
          <div className="pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void startQr()}
              className="rounded-md border border-line px-3 py-1.5 text-xs font-medium text-ink disabled:opacity-50"
            >
              Sign in with a QR code instead
            </button>
            <p className="mt-1 text-xs text-ink-muted">No code needed: you scan it with the Telegram app on your phone, so open this page on a computer.</p>
          </div>
          <p className="text-xs text-ink-muted">
            Requires TELEGRAM_API_ID and TELEGRAM_API_HASH to already be set as env vars on the engine.
          </p>
        </div>
      )}
    </div>
  );
}
