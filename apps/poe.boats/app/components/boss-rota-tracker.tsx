import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { z } from "zod";
import { ItemText } from "~/components/item-tooltip";
import { Button } from "~/components/ui/button";
import { FormSelect, FormSelectItem } from "~/components/ui/form-select";
import { Input } from "~/components/ui/input";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { BOSS_ENCOUNTERS, type BossId } from "~/data/boss-encounters";
import { useBrowserSession } from "~/hooks/use-browser-session";
import {
    analyzeRotaLog,
    killSecondsSchema,
    netPerHour,
    type RotaLog,
    rotaLogSchema,
    startRotaLog,
} from "~/lib/boss-rota-log";
import { rotaValueScale } from "~/lib/rota-value-scale";
import type { BossRotaResult } from "~/schemas/boss-rota";
import {
    type AccountRota,
    accountRotaSchema,
    accountRotasSchema,
    type SavedRota,
    savedRotaSchema,
} from "~/schemas/boss-rota-logs";
import { bossMoney } from "./boss-money";

const bookSchema = z.object({ selected: z.string(), rotas: z.array(savedRotaSchema) });
type Book = z.infer<typeof bookSchema>;
const emptyBook: Book = { selected: "", rotas: [] };
const browserBookKey = (league: string, boss: string) => `boss-rota:logs:${league}:${boss}`;
const paceSchema = z.record(z.string(), killSecondsSchema.nullable());
const emptyPace: z.infer<typeof paceSchema> = {};

function subscribe(notify: () => void) {
    window.addEventListener("storage", notify);
    window.addEventListener("boss-rota-saved", notify);
    return () => {
        window.removeEventListener("storage", notify);
        window.removeEventListener("boss-rota-saved", notify);
    };
}

function useRotaStorage<T>(key: string, schema: z.ZodType<T>, initial: T) {
    const read = () => {
        try {
            return localStorage.getItem(key);
        } catch {
            return null;
        }
    };
    const raw = useSyncExternalStore(subscribe, read, () => null);
    const parse = (text: string | null) =>
        text === null ? initial : schema.parse(JSON.parse(text));
    const stored = useMemo(() => {
        try {
            return raw === null ? initial : schema.parse(JSON.parse(raw));
        } catch {
            return initial;
        }
    }, [raw, initial, schema]);
    function update(change: (previous: T) => T) {
        try {
            const next = change(parse(read()));
            localStorage.setItem(key, JSON.stringify(next));
            window.dispatchEvent(new Event("boss-rota-saved"));
        } catch {
            toast.error("Could not save this change in this browser.");
        }
    }
    return [stored, update] as const;
}

async function rotaRequest<T>(
    path: string,
    schema: z.ZodType<T>,
    { query, body }: { query?: Record<string, string>; body?: unknown } = {},
) {
    const response = await fetch(
        `/api/v1/boss-rota${path}${query ? `?${new URLSearchParams(query)}` : ""}`,
        {
            method: body === undefined ? "GET" : "POST",
            ...(body !== undefined && {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            }),
            cache: "no-store",
        },
    );
    if (response.status === 401) throw new Error("Sign in again to use your account's rotas.");
    if (!response.ok) throw new Error("Your account's rotas are unavailable. Try again later.");
    return schema.parse(await response.json());
}
const savedSchema = z.object({ rota: accountRotaSchema });
const deletedSchema = z.object({ ok: z.literal(true) });
const bookFromAccount = (rotas: AccountRota[]): SavedRota[] =>
    rotas.map(({ id, startedAt, divine, log }) => ({ id, startedAt, divine, log }));

type RotaBook = {
    book: Book;
    save: (change: (previous: Book) => Book) => void;
    /** Where rotas are kept; `loading` until a signed-in account's rotas arrive. */
    store: "browser" | "account" | "loading";
    error: string | null;
    /** Rotas in this browser that a signed-in player has not moved to the account. */
    browserRotas: SavedRota[];
    moveToAccount: () => Promise<void>;
};

/**
 * A boss's tracked rotas in a league: on the signed-in account, otherwise in this browser. Account
 * edits apply at once and are saved in the background, one request at a time per rota.
 */
function useRotaBook(league: string, boss: string): RotaBook {
    const session = useBrowserSession();
    const userId = session.data?.user.id;
    const [local, saveLocal] = useRotaStorage(browserBookKey(league, boss), bookSchema, emptyBook);
    const scope = userId ? `${userId}\n${league}\n${boss}` : null;
    const [account, setAccount] = useState<{ scope: string; book: Book } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [reload, setReload] = useState(0);
    const current = useRef(account);
    current.current = account;
    const queue = useRef(new Map<string, { busy: boolean; next: SavedRota | null }>());
    useEffect(() => {
        if (!scope) return;
        let live = true;
        rotaRequest("/logs", accountRotasSchema, { query: { league, boss } })
            .then(({ rotas }) => {
                if (!live) return;
                setAccount({
                    scope,
                    book: { selected: rotas[0]?.id ?? "", rotas: bookFromAccount(rotas) },
                });
                setError(null);
            })
            .catch((failure: Error) => live && setError(failure.message));
        return () => {
            live = false;
        };
    }, [scope, league, boss, reload]);

    function upload(rota: SavedRota) {
        const entry = queue.current.get(rota.id) ?? { busy: false, next: null };
        queue.current.set(rota.id, entry);
        if (entry.busy) {
            entry.next = rota;
            return;
        }
        entry.busy = true;
        rotaRequest("/logs/save", savedSchema, { body: { league, boss, rota } })
            .catch((failure: Error) => toast.error(failure.message))
            .finally(() => {
                entry.busy = false;
                const next = entry.next;
                entry.next = null;
                if (next) upload(next);
            });
    }
    function saveAccount(change: (previous: Book) => Book) {
        const previous = current.current;
        if (!previous || previous.scope !== scope) return;
        const book = change(previous.book);
        current.current = { scope: previous.scope, book };
        setAccount(current.current);
        const kept = new Set(book.rotas.map((rota) => rota.id));
        for (const rota of book.rotas) if (!previous.book.rotas.includes(rota)) upload(rota);
        for (const rota of previous.book.rotas)
            if (!kept.has(rota.id))
                rotaRequest("/logs/delete", deletedSchema, { body: { id: rota.id } }).catch(
                    (failure: Error) => toast.error(failure.message),
                );
    }
    async function moveToAccount() {
        try {
            for (const rota of local.rotas)
                await rotaRequest("/logs/save", savedSchema, { body: { league, boss, rota } });
            saveLocal(() => emptyBook);
            setReload((count) => count + 1);
            toast.success("Moved this browser's rotas to your account.");
        } catch (failure) {
            toast.error((failure as Error).message);
        }
    }
    if (!userId)
        return {
            book: local,
            save: saveLocal,
            store: session.isPending ? "loading" : "browser",
            error: null,
            browserRotas: [],
            moveToAccount,
        };
    const loaded = account?.scope === scope ? account.book : null;
    return {
        book: loaded ?? emptyBook,
        save: saveAccount,
        store: loaded ? "account" : "loading",
        error,
        browserRotas: local.rotas,
        moveToAccount,
    };
}

/** Every tracked rota in a league, by boss: on the signed-in account, otherwise in this browser. */
export function useLeagueRotas(league: string) {
    const session = useBrowserSession();
    const userId = session.data?.user.id;
    const prefix = browserBookKey(league, "");
    const browser = useSyncExternalStore(
        subscribe,
        () => {
            try {
                const found: [string, string | null][] = [];
                for (let i = 0; i < localStorage.length; i++) {
                    const key = localStorage.key(i);
                    if (key?.startsWith(prefix))
                        found.push([key.slice(prefix.length), localStorage.getItem(key)]);
                }
                return JSON.stringify(found.sort());
            } catch {
                return "[]";
            }
        },
        () => "[]",
    );
    const [account, setAccount] = useState<{ scope: string; rotas: AccountRota[] } | null>(null);
    const scope = userId ? `${userId}\n${league}` : null;
    useEffect(() => {
        if (!scope) return;
        let live = true;
        rotaRequest("/logs", accountRotasSchema, { query: { league } })
            .then(({ rotas }) => live && setAccount({ scope, rotas }))
            .catch((failure: Error) => live && toast.error(failure.message));
        return () => {
            live = false;
        };
    }, [scope, league]);
    return useMemo(() => {
        if (scope)
            return {
                store: "account" as const,
                rotas:
                    account?.scope === scope
                        ? account.rotas.map((rota) => ({ boss: rota.boss as string, rota }))
                        : [],
            };
        const rotas = (JSON.parse(browser) as [string, string | null][]).flatMap(([boss, text]) => {
            if (!Object.hasOwn(BOSS_ENCOUNTERS, boss) || text === null) return [];
            try {
                const parsed = bookSchema.safeParse(JSON.parse(text));
                return parsed.success ? parsed.data.rotas.map((rota) => ({ boss, rota })) : [];
            } catch {
                return [];
            }
        });
        rotas.sort((a, b) => b.rota.startedAt.localeCompare(a.rota.startedAt));
        return { store: "browser" as const, rotas };
    }, [scope, account, browser]);
}

export function useBossPace(league: string, priorLeagues: string[]) {
    const [pace, update] = useRotaStorage(`boss-rota:pace:${league}`, paceSchema, emptyPace);
    const sources = useSyncExternalStore(
        subscribe,
        () => {
            try {
                return JSON.stringify(
                    priorLeagues.map((source) => localStorage.getItem(`boss-rota:pace:${source}`)),
                );
            } catch {
                return "[]";
            }
        },
        () => "[]",
    );
    const times = useMemo(() => {
        const inherited = { ...emptyPace };
        const records: (string | null)[] = JSON.parse(sources);
        for (const record of records.reverse()) {
            if (record === null) continue;
            try {
                Object.assign(inherited, paceSchema.parse(JSON.parse(record)));
            } catch {
                // Skip an unreadable league while retaining other saved times.
            }
        }
        return { ...inherited, ...pace };
    }, [sources, pace]);
    function setPace(boss: string, seconds: number | null) {
        // An explicitly cleared time also overrides an inherited time.
        update((previous) => ({ ...previous, [boss]: seconds }));
    }
    return [times, setPace] as const;
}

export function BossKillTime({
    id,
    label,
    seconds,
    setSeconds,
}: {
    id?: string;
    label?: string;
    seconds: number | null;
    setSeconds: (seconds: number | null) => void;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    return (
        <Input
            id={id}
            aria-label={label}
            className="w-24"
            type="number"
            step="any"
            min="0"
            max="86400"
            placeholder="e.g. 90"
            value={draft ?? seconds ?? ""}
            onChange={(event) => {
                const { value, valueAsNumber, validity } = event.currentTarget;
                setDraft(value);
                if (validity.badInput) return;
                if (!value) setSeconds(null);
                else if (killSecondsSchema.safeParse(valueAsNumber).success)
                    setSeconds(valueAsNumber);
            }}
            onBlur={(event) => {
                if (
                    event.currentTarget.validity.badInput ||
                    (event.currentTarget.value &&
                        !killSecondsSchema.safeParse(event.currentTarget.valueAsNumber).success)
                )
                    toast.error("Enter a positive kill time up to 86,400 seconds.");
                setDraft(null);
            }}
        />
    );
}

type Encounter = BossRotaResult["encounters"][number];
/** The fewest kills that explain a log's counts: an exclusive pool drops once per kill at most. */
export function minimumRotaKills(log: RotaLog) {
    const totals = new Map<string, number>();
    let fewest = 0;
    for (const drop of log.drops) {
        const total =
            drop.pool === "Additional Drops"
                ? drop.count
                : (totals.get(drop.pool) ?? 0) + drop.count;
        totals.set(drop.pool, total);
        fewest = Math.max(fewest, total);
    }
    return fewest;
}

function RotaKills({ log, setKills }: { log: RotaLog; setKills: (kills: number) => void }) {
    const [draft, setDraft] = useState<string | null>(null);
    const fewest = minimumRotaKills(log);
    function commit(text: string) {
        setDraft(null);
        const kills = Number(text);
        if (!text || !Number.isInteger(kills) || kills < fewest || kills > 10000)
            toast.error(
                `Enter a whole number of kills from ${fewest} to 10,000. Recorded drops need at least ${fewest}.`,
            );
        else if (kills !== log.kills) setKills(kills);
    }
    return (
        <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Kills</span>
            <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label="Remove a kill"
                disabled={log.kills <= fewest}
                onClick={() => setKills(log.kills - 1)}
            >
                −
            </Button>
            <Input
                aria-label="Rota kills"
                className="h-8 w-20 tabular-nums"
                type="number"
                min={fewest}
                max={10000}
                step={1}
                value={draft ?? log.kills}
                onChange={(event) => setDraft(event.currentTarget.value)}
                onBlur={(event) => commit(event.currentTarget.value)}
                onKeyDown={(event) => {
                    if (event.key === "Enter") commit(event.currentTarget.value);
                }}
            />
            <Button
                type="button"
                size="sm"
                disabled={log.kills >= 10000}
                onClick={() => setKills(log.kills + 1)}
            >
                Log a kill
            </Button>
        </div>
    );
}

export function BossRotaTracker({
    boss,
    league,
    divine,
    seconds,
    setSeconds,
}: {
    boss: Encounter;
    league: string;
    divine: number | null;
    seconds: number | null;
    setSeconds: (value: number | null) => void;
}) {
    const { book, save, store, error, browserRotas, moveToAccount } = useRotaBook(league, boss.id);
    const active = book.rotas.find((row) => row.id === book.selected) ?? book.rotas[0];
    const report = useMemo(
        () => (active ? analyzeRotaLog({ log: active.log, secondsPerKill: seconds }) : null),
        [active, seconds],
    );
    const logged = report?.drops ?? [];
    const countScale = rotaValueScale(logged.flatMap((row) => [row.count, row.median]));
    const differenceScale = rotaValueScale(
        logged.map((row) => row.difference),
        0,
    );
    const valueScale = rotaValueScale(logged.map((row) => row.valueChaos));
    const expectedHourly = netPerHour(boss.perKill.profitFromPricedDropsChaos, seconds);
    const hourlyScale = rotaValueScale([expectedHourly, report?.pricedNetPerHour], 0);
    const netScale = rotaValueScale(
        [
            report?.pricedNetChaos,
            active && boss.perKill.profitFromPricedDropsChaos !== null
                ? boss.perKill.profitFromPricedDropsChaos * active.log.kills
                : null,
        ],
        0,
    );
    function start() {
        const rota = {
            id: crypto.randomUUID(),
            startedAt: new Date().toISOString(),
            divine,
            log: startRotaLog(boss, 0),
        };
        save((previous) => ({ selected: rota.id, rotas: [rota, ...previous.rotas] }));
    }
    function changeLog(change: (log: RotaLog) => RotaLog) {
        save((previous) => ({
            ...previous,
            rotas: previous.rotas.map((rota) => {
                if (rota.id !== active?.id) return rota;
                const result = rotaLogSchema.safeParse(change(rota.log));
                return result.success ? { ...rota, log: result.data } : rota;
            }),
        }));
    }
    function changeCount(index: number, delta: number) {
        changeLog((log) => ({
            ...log,
            drops: log.drops.map((row, i) =>
                i === index ? { ...row, count: row.count + delta } : row,
            ),
        }));
    }
    function remove() {
        if (!active || !window.confirm("Delete this rota and its recorded drops?")) return;
        save((previous) => {
            const rotas = previous.rotas.filter((rota) => rota.id !== active.id);
            return { selected: rotas[0]?.id ?? "", rotas };
        });
    }
    return (
        <section className="space-y-4 rounded-lg border p-4" aria-label="Manual rota tracker">
            <h2 className="font-heading text-xl font-semibold">Your rota</h2>
            <div className="flex flex-wrap items-end gap-4">
                <label htmlFor="boss-seconds" className="grid gap-1 text-sm">
                    Seconds per kill
                    <BossKillTime id="boss-seconds" seconds={seconds} setSeconds={setSeconds} />
                </label>
                <div className="text-sm">
                    Expected net per hour{" "}
                    <strong>
                        {bossMoney(
                            divine,
                            netPerHour(boss.perKill.profitChaos, seconds),
                            expectedHourly,
                            hourlyScale,
                        )}
                    </strong>
                </div>
                <Button type="button" onClick={start} disabled={store === "loading"}>
                    Start a rota
                </Button>
            </div>
            <p className="text-sm text-muted-foreground">
                Start a rota, then choose Log a kill after each kill and add what it dropped. Logged
                loot uses the prices and drop chances captured when you start a rota. Hourly returns
                use your seconds per kill. Kill times carry forward from earlier leagues in this
                browser. Editing a time sets it for this league.{" "}
                {store === "account"
                    ? "Rotas are saved to your account."
                    : store === "browser"
                      ? "Rotas are saved in this browser. Sign in to keep them on your account."
                      : null}
            </p>
            {error && (
                <p role="alert" className="text-sm text-destructive">
                    {error}
                </p>
            )}
            {store === "account" && browserRotas.length > 0 && (
                <p className="flex flex-wrap items-center gap-2 text-sm">
                    {browserRotas.length === 1
                        ? "1 rota is saved only in this browser."
                        : `${browserRotas.length} rotas are saved only in this browser.`}
                    <Button type="button" size="sm" variant="outline" onClick={moveToAccount}>
                        Move to your account
                    </Button>
                </p>
            )}
            {active && report && (
                <>
                    <RotaKills
                        key={active.id}
                        log={active.log}
                        setKills={(kills) => changeLog((log) => ({ ...log, kills }))}
                    />
                    <label htmlFor="boss-log" className="grid max-w-sm gap-1 text-sm">
                        Saved rota
                        <FormSelect
                            id="boss-log"
                            value={active.id}
                            onValueChange={(id) => {
                                if (id) save((previous) => ({ ...previous, selected: id }));
                            }}
                        >
                            {book.rotas.map((rota, i) => (
                                <FormSelectItem key={rota.id} value={rota.id}>
                                    #{book.rotas.length - i} · {rota.log.kills}{" "}
                                    {rota.log.kills === 1 ? "kill" : "kills"} ·{" "}
                                    {new Date(rota.startedAt).toLocaleString()}
                                </FormSelectItem>
                            ))}
                        </FormSelect>
                    </label>
                    <Button type="button" size="sm" variant="ghost" onClick={remove}>
                        Delete this rota
                    </Button>
                    <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm" aria-live="polite">
                        {[
                            ["Entry cost", bossMoney(active.divine, report.entryChaos)],
                            [
                                "Logged loot value",
                                bossMoney(active.divine, report.lootChaos, report.pricedLootChaos),
                            ],
                            [
                                "Logged net",
                                bossMoney(
                                    active.divine,
                                    report.netChaos,
                                    report.pricedNetChaos,
                                    netScale,
                                ),
                            ],
                            [
                                "Logged net per hour",
                                bossMoney(
                                    active.divine,
                                    report.netPerHour,
                                    report.pricedNetPerHour,
                                    hourlyScale,
                                ),
                            ],
                        ].map(([label, amount]) => (
                            <div key={String(label)}>
                                <dt className="text-muted-foreground">{label}</dt>
                                <dd className="font-semibold">{amount}</dd>
                            </div>
                        ))}
                    </dl>
                    <Table aria-label="Recorded drops">
                        <TableHeader>
                            <TableRow>
                                {[
                                    "Drop",
                                    "Received",
                                    "Median",
                                    "Compared with median",
                                    "Loot value",
                                ].map((h) => (
                                    <TableHead key={h}>{h}</TableHead>
                                ))}
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {report.drops.map((row, i) => {
                                const pool = active.log.drops[i]!.pool;
                                const used =
                                    pool === "Additional Drops"
                                        ? row.count
                                        : active.log.drops
                                              .filter((item) => item.pool === pool)
                                              .reduce((sum, item) => sum + item.count, 0);
                                return (
                                    <TableRow key={row.name}>
                                        <TableCell>
                                            <ItemText name={row.name} game="poe1" />
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex items-center gap-2">
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="outline"
                                                    aria-label={`Remove one ${row.name}`}
                                                    disabled={!row.count}
                                                    onClick={() => changeCount(i, -1)}
                                                >
                                                    −
                                                </Button>
                                                <span
                                                    className="min-w-5 text-center tabular-nums"
                                                    style={countScale(row.count)}
                                                >
                                                    {row.count}
                                                </span>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="outline"
                                                    aria-label={`Add one ${row.name}`}
                                                    disabled={used >= active.log.kills}
                                                    onClick={() => changeCount(i, 1)}
                                                >
                                                    +
                                                </Button>
                                            </div>
                                        </TableCell>
                                        <TableCell style={countScale(row.median)}>
                                            {row.median}
                                        </TableCell>
                                        <TableCell style={differenceScale(row.difference)}>
                                            {row.difference === 0
                                                ? "At median"
                                                : `${Math.abs(row.difference)} ${row.difference > 0 ? "above" : "below"}`}
                                        </TableCell>
                                        <TableCell>
                                            {bossMoney(
                                                active.divine,
                                                row.valueChaos,
                                                null,
                                                valueScale,
                                            )}
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                    <p className="text-sm text-muted-foreground">
                        For each item, at least half of modeled rotas of this length finish with the
                        median count or fewer. Ties use the lower median.
                    </p>
                </>
            )}
        </section>
    );
}

/** The league's tracked rotas across bosses, each linking to its boss's tracker. */
export function BossRotaOverview({
    league,
    link,
}: {
    league: string;
    link: (boss: string) => string;
}) {
    const { store, rotas } = useLeagueRotas(league);
    return (
        <section className="space-y-3 rounded-lg border p-4" aria-label="Your rotas">
            <h2 className="font-heading text-xl font-semibold">Your rotas</h2>
            <p className="text-sm text-muted-foreground">
                Open a boss and choose Start a rota to log its kills and drops as you go.{" "}
                {store === "account"
                    ? "Rotas are saved to your account."
                    : "Rotas are saved in this browser. Sign in to keep them on your account."}
            </p>
            {rotas.length > 0 && (
                <Table aria-label="Tracked rotas" className="tabular-nums">
                    <TableHeader>
                        <TableRow>
                            {["Started", "Boss", "Kills", "Logged net"].map((heading) => (
                                <TableHead key={heading}>{heading}</TableHead>
                            ))}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {rotas.map(({ boss, rota }) => {
                            const report = analyzeRotaLog({ log: rota.log, secondsPerKill: null });
                            return (
                                <TableRow key={rota.id}>
                                    <TableCell>
                                        <time dateTime={rota.startedAt}>
                                            {new Date(rota.startedAt).toLocaleString()}
                                        </time>
                                    </TableCell>
                                    <TableCell>
                                        <Link
                                            to={link(boss)}
                                            className="font-medium text-primary underline"
                                        >
                                            {BOSS_ENCOUNTERS[boss as BossId].name}
                                        </Link>
                                    </TableCell>
                                    <TableCell>{rota.log.kills}</TableCell>
                                    <TableCell>
                                        {bossMoney(
                                            rota.divine,
                                            report.netChaos,
                                            report.pricedNetChaos,
                                        )}
                                    </TableCell>
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            )}
        </section>
    );
}
