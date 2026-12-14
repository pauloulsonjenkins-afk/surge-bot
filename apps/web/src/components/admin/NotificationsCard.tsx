"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/Card";
import type { PushState } from "@/server/engine-client";
import { getJson } from "@/queries/fetch-json";

import { deviceLabel, keyBytes } from "@/lib/push-device";

async function post(body: Record<string, unknown>): Promise<{ ok?: boolean; reached?: number; focused?: boolean }> {
  const res = await fetch("/api/admin/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string; ok?: boolean; reached?: number; focused?: boolean };
  if (!res.ok) throw new Error(json.message ?? json.error ?? `Failed (${res.status})`);
  return json;
}

/** A step that can hang on some phones (the service worker never activating) fails with a reason instead of waiting for ever. */
function within<T>(ms: number, what: string, p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} didn't finish within ${ms / 1000} s.`)), ms))]);
}

type DeviceState = "checking" | "unsupported" | "needsInstall" | "blocked" | "off" | "on";

const PERMISSION_WORDS: Record<NotificationPermission, string> = {
  granted: "allowed",
  default: "not asked yet",
  denied: "blocked",
};

/**
 * Push notifications on this device. Works in Chrome, Edge, Firefox and Samsung Internet on Android, and on an iPhone once
 * the site is added to the Home Screen and opened from there. The phone's own notification setting isn't enough: this
 * registers the phone with GoalBrew (the engine keeps the list), and each step says how it went.
 */
export function NotificationsCard() {
  const qc = useQueryClient();
  const { data, error, isFetching, refetch } = useQuery({ queryKey: ["push"], queryFn: ({ signal }) => getJson<PushState>("/api/admin/push", "notification settings", signal) });
  const [device, setDevice] = useState<DeviceState>("checking");
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      if (!("serviceWorker" in navigator) || !("Notification" in window)) {
        setDevice("unsupported");
        return;
      }
      setPermission(Notification.permission);
      // An iPhone only offers push to the site once it's on the Home Screen.
      if (!("PushManager" in window)) {
        setDevice(/iPhone|iPad/.test(navigator.userAgent) ? "needsInstall" : "unsupported");
        return;
      }
      if (Notification.permission === "denied") {
        setDevice("blocked");
        return;
      }
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      // "On" only when the engine has this phone too: a sign-up the push service dropped is removed by the engine on
      // the next send, while the phone still holds it (20 Oct 2026: the card said On, and no device got anything).
      const known = !!sub && !!data && data.devices.some((d) => (d.tail ? sub.endpoint.endsWith(d.tail) : true));
      setDevice(known ? "on" : "off");
    })().catch(() => setDevice("unsupported"));
  }, [data]);

  async function turnOn() {
    if (!data) {
      setNote("GoalBrew's notification settings haven't loaded yet, so this phone can't be signed up. Press “Try again”.");
      return;
    }
    setBusy(true);
    try {
      setNote("Asking this phone for permission…");
      const asked = await Notification.requestPermission();
      setPermission(asked);
      if (asked === "denied") {
        setDevice("blocked");
        setNote("This phone said no. Allow notifications for this site in the browser's site settings (or the app's notification settings), then try again.");
        return;
      }
      if (asked !== "granted") {
        setNote(
          "No permission was given: the question was closed, or the browser didn't show it. In Chrome: the ⋮ menu → Settings → Site settings → Notifications, allow this site, then press the button again.",
        );
        return;
      }
      setNote("Starting the notification service on this phone…");
      const reg = await within(15_000, "Starting the notification service", navigator.serviceWorker.register("/sw.js", { scope: "/" }).then(() => navigator.serviceWorker.ready));
      // Always a fresh sign-up: one kept on the phone from before may have expired at the push service (or been made
      // with older keys), and reusing it meant the engine dropped it again on the first send.
      const old = await reg.pushManager.getSubscription();
      if (old) {
        await post({ action: "unsubscribe", endpoint: old.endpoint }).catch(() => {});
        await old.unsubscribe().catch(() => false);
      }
      setNote("Signing this phone up with the push service…");
      const sub = await within(15_000, "Signing up with the push service", reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(data.publicKey) }));
      setNote("Saving this phone with GoalBrew…");
      await post({ action: "subscribe", subscription: sub.toJSON(), label: deviceLabel() });
      setDevice("on");
      setNote("On. Press “Send a test” to check one arrives.");
      void qc.invalidateQueries({ queryKey: ["push"] });
    } catch (err) {
      setNote(`Couldn't turn notifications on: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    setNote(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await post({ action: "unsubscribe", endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      setDevice("off");
      void qc.invalidateQueries({ queryKey: ["push"] });
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not turn notifications off.");
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setNote(null);
    try {
      const r = await post({ action: "test" });
      setNote(r.reached ? `Sent to ${r.reached} device${r.reached === 1 ? "" : "s"}. If nothing arrives, check the phone's notification settings for this app.` : "No device took it: turn notifications on first.");
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not send the test.");
    } finally {
      setBusy(false);
    }
  }

  async function setFocus(on: boolean) {
    setBusy(true);
    try {
      await post({ action: "focus", on });
      void qc.invalidateQueries({ queryKey: ["push"] });
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Couldn't change that.");
    } finally {
      setBusy(false);
    }
  }

  const devices = data?.devices.length ?? 0;
  const button = "rounded-md px-3 py-2 text-sm font-medium disabled:opacity-50";
  return (
    <Card
      title="Notifications"
      subtitle="A notification when a sent pick has no bet on Betfair 3 minutes later, so a betting problem is caught on the first pick, and today's results so far at 06:50, 14:00, 17:00 and 21:30. Send a test to see both."
    >
      <p className="text-xs text-ink-muted">
        {device === "checking" && "Checking this device…"}
        {device === "unsupported" && "This browser can’t receive notifications. Use Chrome, Edge, Firefox or Samsung Internet, or the app on your phone."}
        {device === "needsInstall" && "On iPhone: tap Share → Add to Home Screen, open the app from there, then turn notifications on in it."}
        {device === "blocked" && "Notifications are blocked for this site. Allow them in the browser’s site settings, then come back."}
        {device === "off" && "Off on this device."}
        {device === "on" && <span className="text-hit">On for this device.</span>}
        {` ${devices} device${devices === 1 ? "" : "s"} set up in all.`}
        {permission && ` This phone's permission: ${PERMISSION_WORDS[permission]}.`}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {(device === "off" || device === "blocked") && (
          <button type="button" onClick={() => void turnOn()} disabled={busy || !data} className={`${button} bg-accent text-accent-ink`}>
            {busy ? "Working…" : "Turn on for this device"}
          </button>
        )}
        {device === "on" && (
          <button type="button" onClick={() => void turnOff()} disabled={busy} className={`${button} border border-line text-ink`}>
            Turn off for this device
          </button>
        )}
        {devices > 0 && (
          <button type="button" onClick={() => void test()} disabled={busy} className={`${button} border border-line text-ink`}>
            Send a test
          </button>
        )}
      </div>
      {!data && error && (
        <div className="mt-3 text-xs text-miss">
          <p>Couldn’t load the notification settings from GoalBrew ({error instanceof Error ? error.message : "no answer"}), so notifications can’t be turned on yet.</p>
          <button type="button" onClick={() => void refetch()} disabled={isFetching} className={`${button} mt-2 border border-line text-ink`}>
            {isFetching ? "Trying…" : "Try again"}
          </button>
        </div>
      )}
      {note && <p className="mt-2 text-xs text-ink-muted">{note}</p>}
      {data && (
        <div className="mt-4 border-t border-line pt-3">
          <label className="flex items-start gap-3 text-sm text-ink">
            <input type="checkbox" className="mt-0.5 h-4 w-4" checked={data.focused} disabled={busy} onChange={(e) => void setFocus(e.target.checked)} />
            <span>
              Only the daily summaries and safety warnings
              <span className="block text-xs text-ink-muted">
                {data.focused
                  ? "On: game alerts, Golden alerts, each bet's result and suggestions are muted (they still show below, marked “muted”). Untick to get them too."
                  : "Off: you also get game alerts, Golden alerts, each bet's result and suggestions."}
              </span>
            </span>
          </label>
        </div>
      )}
    </Card>
  );
}
