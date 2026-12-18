import { useEffect, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { FormSelect, FormSelectItem } from "~/components/ui/form-select";
import { Input } from "~/components/ui/input";
import { BOSS_ENCOUNTERS } from "~/data/boss-encounters";
import { useBrowserSession } from "~/hooks/use-browser-session";
import { marketNumber } from "~/lib/market-number";
import {
    type BossAlertMetric,
    type BossAlertQuantities,
    type BossRotaAlertState,
    bossRotaAlertStateSchema,
} from "~/schemas/boss-rota-alerts";

const SERVICE_WORKER = "/push-sw.js";

async function alertRequest(path: string, input?: unknown) {
    const response = await fetch(`/api/v1/boss-rota${path}`, {
        method: input === undefined ? "GET" : "POST",
        ...(input !== undefined && {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
        }),
        cache: "no-store",
    });
    if (response.status === 401) throw new Error("Sign in again to change notifications.");
    if (!response.ok) throw new Error("Notification settings are unavailable. Try again later.");
    return bossRotaAlertStateSchema.parse(await response.json());
}

function keyBytes(base64Url: string) {
    const base64 = base64Url.replaceAll("-", "+").replaceAll("_", "/");
    return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (c) =>
        c.charCodeAt(0),
    );
}

async function subscribeBrowser(publicKey: string) {
    if ((await Notification.requestPermission()) !== "granted")
        throw new Error("Allow notifications for this site in your browser to receive alerts.");
    await navigator.serviceWorker.register(SERVICE_WORKER);
    const registration = await navigator.serviceWorker.ready;
    const options = { userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) };
    try {
        return await registration.pushManager.subscribe(options);
    } catch (error) {
        // A subscription made with an earlier server key must be replaced.
        const existing = await registration.pushManager.getSubscription();
        if (!existing) throw error;
        await existing.unsubscribe();
        return registration.pushManager.subscribe(options);
    }
}

function pushSupported() {
    return (
        typeof window !== "undefined" &&
        "serviceWorker" in navigator &&
        "PushManager" in window &&
        "Notification" in window
    );
}

export function BossRotaAlerts({
    league,
    pace,
    quantities,
    publicKey,
}: {
    league: string;
    pace: Record<string, number | null>;
    quantities: BossAlertQuantities;
    publicKey: string;
}) {
    const session = useBrowserSession();
    const userId = session.data?.user.id;
    const [state, setState] = useState<BossRotaAlertState>();
    const [subscribed, setSubscribed] = useState(false);
    const [metric, setMetric] = useState<BossAlertMetric>("perKill");
    const [threshold, setThreshold] = useState("");
    const [busy, setBusy] = useState(false);
    const [supported, setSupported] = useState(true);

    useEffect(() => {
        setSupported(pushSupported());
        if (!userId) return;
        let current = true;
        alertRequest("/alert/get")
            .then((next) => {
                if (!current) return;
                setState(next);
                if (next.alert) {
                    setMetric(next.alert.metric);
                    setThreshold(String(next.alert.thresholdChaos));
                }
            })
            .catch((error: Error) => current && toast.error(error.message));
        if (pushSupported())
            navigator.serviceWorker
                .getRegistration(SERVICE_WORKER)
                .then((registration) => registration?.pushManager.getSubscription())
                .then((subscription) => current && setSubscribed(!!subscription))
                .catch(() => undefined);
        return () => {
            current = false;
        };
    }, [userId]);

    const secondsPerKill = Object.fromEntries(
        Object.entries(pace).filter(
            (entry): entry is [string, number] =>
                entry[1] !== null && Object.hasOwn(BOSS_ENCOUNTERS, entry[0]),
        ),
    );
    const timedBosses = Object.keys(secondsPerKill).length;

    async function save() {
        const thresholdChaos = Number(threshold);
        if (!threshold || !Number.isFinite(thresholdChaos) || thresholdChaos < 0) {
            toast.error("Enter a threshold of zero or more chaos.");
            return;
        }
        setBusy(true);
        try {
            const subscription = await subscribeBrowser(publicKey);
            await alertRequest("/push/subscribe", subscription.toJSON());
            setSubscribed(true);
            setState(
                await alertRequest("/alert/save", {
                    league,
                    metric,
                    thresholdChaos,
                    secondsPerKill: metric === "perHour" ? secondsPerKill : {},
                    quantities,
                }),
            );
            toast.success("Boss rota alert saved.");
        } catch (error) {
            toast.error(
                error instanceof Error ? error.message : "Could not turn on notifications.",
            );
        } finally {
            setBusy(false);
        }
    }

    async function turnOff() {
        setBusy(true);
        try {
            await alertRequest("/alert/delete", {});
            setState(await alertRequest("/alert/get"));
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Could not turn off the alert.");
        } finally {
            setBusy(false);
        }
    }

    const alert = state?.alert;
    const devices = state?.devices ?? 0;
    return (
        <section className="space-y-3 rounded-lg border p-4" aria-label="Profit notifications">
            <h2 className="font-heading text-xl font-semibold">Profit notifications</h2>
            {!supported ? (
                <p className="text-sm text-muted-foreground">
                    This browser does not support push notifications.
                </p>
            ) : !userId ? (
                <p className="text-sm text-muted-foreground">
                    {session.isPending ? (
                        "Checking your account…"
                    ) : (
                        <>
                            <Link to="/login" className="text-primary underline">
                                Sign in
                            </Link>{" "}
                            to get a push notification when a boss rota reaches a profit threshold.
                        </>
                    )}
                </p>
            ) : (
                <>
                    <div className="flex flex-wrap items-end gap-3">
                        <label htmlFor="alert-metric" className="grid gap-1 text-sm">
                            Notify on
                            <FormSelect
                                id="alert-metric"
                                value={metric}
                                onValueChange={(value) => setMetric(value as BossAlertMetric)}
                            >
                                <FormSelectItem value="perKill">Net per kill</FormSelectItem>
                                <FormSelectItem value="perHour">Net per hour</FormSelectItem>
                            </FormSelect>
                        </label>
                        <label htmlFor="alert-threshold" className="grid gap-1 text-sm">
                            At least (chaos)
                            <Input
                                id="alert-threshold"
                                className="w-36"
                                type="number"
                                min={0}
                                step="any"
                                value={threshold}
                                onChange={(event) => setThreshold(event.currentTarget.value)}
                                placeholder="e.g. 200"
                            />
                        </label>
                        <Button type="button" disabled={busy} onClick={save}>
                            {alert ? "Update alert" : "Notify me"}
                        </Button>
                        {alert && (
                            <Button
                                type="button"
                                variant="outline"
                                disabled={busy}
                                onClick={turnOff}
                            >
                                Turn off
                            </Button>
                        )}
                    </div>
                    <p className="text-sm text-muted-foreground" aria-live="polite">
                        {alert
                            ? `Notifying when any boss reaches ${marketNumber(alert.thresholdChaos)}c net ${alert.metric === "perKill" ? "per kill" : "per hour"} in ${alert.league}. ${devices === 1 ? "1 browser receives" : `${devices} browsers receive`} it${subscribed ? ", including this one" : ""}. `
                            : "No alert is set. "}
                        Prices are checked about every 15 minutes, using priced drops and this
                        page’s league and invitation quantities. A boss notifies again only after
                        falling below the threshold.
                        {metric === "perHour" &&
                            ` Net per hour uses the kill times saved in this browser (${timedBosses} ${timedBosses === 1 ? "boss" : "bosses"}); save again after changing them.`}
                    </p>
                </>
            )}
        </section>
    );
}
