import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { Form, Link, useNavigate, useNavigation } from "react-router";
import { ExchangeRankingChart } from "~/components/exchange-ranking-chart";
import { ExchangeItemName } from "~/components/market-exchange";
import { Button, buttonVariants } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { NativeSelect } from "~/components/ui/native-select";
import {
    afterCost,
    compareRanking,
    HOUR,
    replayStats,
    RANKING_RULES as rules,
} from "~/lib/exchange-ranking";
import { MARKET_CATEGORIES, POE2_EXCHANGE_CATEGORIES } from "~/lib/market-categories";
import { marketCompactNumber, marketNumber } from "~/lib/market-number";
import type { RankingInput, RankingResult } from "~/schemas/exchange-ranking";
import { marketExchangeLink, marketFiltersSchema, poe2MarketExchangeLink } from "~/schemas/market";

type Row = RankingResult["rows"][number];
const field = "h-9 rounded-lg border border-input bg-background px-2 text-sm text-foreground";
const pct = (x: number) => `${x > 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
function ReturnValue({ value }: { value: number | null }) {
    if (value === null) return <span className="text-muted-foreground">—</span>;
    return (
        <span
            className={
                value > 0
                    ? "text-emerald-700 dark:text-emerald-400"
                    : value < 0
                      ? "text-destructive"
                      : ""
            }
        >
            {pct(value)}
        </span>
    );
}

function Replay({ rows, label }: { rows: Row[]; label: string }) {
    const stats = replayStats(rows);
    return (
        <div>
            <p className="text-muted-foreground">{label}</p>
            <strong className="text-xl">
                <ReturnValue value={stats.net} />
            </strong>
            <p className="text-xs">
                {stats.wins} profitable · {stats.priced}/{stats.selected} priced
            </p>
        </div>
    );
}

function TimingTable({
    timing,
    offsets,
    start,
    end,
}: {
    timing: NonNullable<Row["timing"]>;
    offsets: number[];
    start: number;
    end: number;
}) {
    const total = offsets.length * timing.samples.length;
    return (
        <section aria-label="Entry timing" className="space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-1">
                <h3 className="font-semibold">Entry timing · net returns</h3>
                <span className="text-xs text-muted-foreground">
                    {timing.wins}/{total} profitable · {timing.priced}/{total} priced
                </span>
            </div>
            <div className="overflow-x-auto">
                <table className="w-full text-right text-xs tabular-nums">
                    <thead className="text-muted-foreground">
                        <tr>
                            <th className="text-left">Direct Divine pair</th>
                            {offsets.map((h) => (
                                <th
                                    key={h}
                                    className="whitespace-nowrap px-1"
                                    title={`H${start + h} → H${end + h}`}
                                >
                                    {h === 0 ? "Selected" : h > 0 ? `+${h}h` : `${h}h`}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {timing.samples.map((s) => (
                            <tr className="border-t" key={s.league}>
                                <th className="py-1.5 text-left font-medium">{s.league}</th>
                                {s.net.map((v, j) => (
                                    <td className="px-1" key={offsets[j]}>
                                        <ReturnValue value={v} />
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="text-xs text-muted-foreground">
                Both endpoints shift together. Returns include 3% selling costs. A dash means no
                qualifying price.
            </p>
        </section>
    );
}

function RankingHours({ input, latest }: { input: RankingInput; latest: number }) {
    const [first, setFirst] = useState(input.hour?.toString() ?? "");
    const [last, setLast] = useState(input.endHour?.toString() ?? "");
    const start = Number(first || latest);
    return (
        <>
            <Label className="grid gap-1">
                Start hour
                <Input
                    name="hour"
                    type="number"
                    min={24}
                    max={87600}
                    className={`${field} w-28`}
                    placeholder={latest ? `Latest · ${latest}` : "Latest"}
                    value={first}
                    required={!!last}
                    onChange={(e) => setFirst(e.target.value)}
                />
            </Label>
            <Label className="grid gap-1">
                End hour
                <Input
                    name="endHour"
                    type="number"
                    min={start + 1}
                    max={87600}
                    className={`${field} w-28`}
                    placeholder={String(start + Number(input.days) * 24)}
                    value={last}
                    onChange={(e) => {
                        setLast(e.target.value);
                        if (e.target.value && !first && latest) setFirst(String(latest));
                    }}
                />
            </Label>
        </>
    );
}

export function ExchangeRankings({
    input,
    result,
}: {
    input: RankingInput;
    result: RankingResult;
}) {
    const { league, realm, days, hour } = input;
    const { at, rows, seasons, comparisons, status, settled } = result;
    const game = realm === "poe2" ? "poe2" : "poe1";
    const pending = useNavigation().state === "loading";
    const navigate = useNavigate();
    const season = seasons.find((s) => s.league === league);
    const latest = season ? 1 + (season.latestHour - season.firstHour) / HOUR : 0;
    const start = hour ?? latest;
    const end = input.endHour ?? start + Number(days) * 24;
    const duration = end - start;
    const [expanded, setExpanded] = useState<string | null>(null);
    const [category, setCategory] = useState("");
    const [includeFailed, setIncludeFailed] = useState(false);
    const passed = rows.filter((row) => row.passed);
    const categoryNames: Record<string, { label: string }> =
        game === "poe2" ? POE2_EXCHANGE_CATEGORIES : MARKET_CATEGORIES;
    const categoryName = (id: string) => categoryNames[id]?.label ?? "Other";
    const categories = [...new Set(rows.map((r) => r.category))].sort((a, b) =>
        categoryName(a).localeCompare(categoryName(b)),
    );
    const activeCategory = categories.includes(category) ? category : "";
    const showAll = includeFailed || !passed.length;
    const visible = (showAll ? rows : passed).filter(
        (row) => !activeCategory || row.category === activeCategory,
    );
    const href = (
        hold: string,
        age?: number,
        backtest = input.backtest,
        target = league,
        custom = input.endHour !== undefined,
    ) => {
        const params = new URLSearchParams({ league: target, hold });
        if (backtest === "yes") params.set("backtest", "yes");
        if (game === "poe1") params.set("realm", realm);
        if (input.timing) params.set("timing", input.timing);
        if (age !== undefined) params.set("hour", String(age));
        if (custom && age !== undefined) params.set("endHour", String(age + duration));
        return `?${params}`;
    };
    const itemLink = (itemId: string) =>
        game === "poe2"
            ? poe2MarketExchangeLink({ league, days: "7", q: "", category: "all" }, itemId)
            : marketExchangeLink(
                  marketFiltersSchema.parse({ realm, league, category: "currency" }),
                  itemId,
              );
    return (
        <>
            <Form
                method="get"
                key={[league, hour, days, input.endHour, realm, input.timing].join("/")}
                className="flex flex-wrap items-end gap-3 text-sm"
            >
                {game === "poe1" && (
                    <Label className="grid gap-1">
                        Realm
                        <NativeSelect
                            name="realm"
                            className={field}
                            defaultValue={realm}
                            onChange={(e) => navigate(`?realm=${e.target.value}&hold=${days}`)}
                        >
                            <option value="pc">PC</option>
                            <option value="xbox">Xbox</option>
                            <option value="sony">PlayStation</option>
                        </NativeSelect>
                    </Label>
                )}
                <Label className="grid min-w-0 gap-1">
                    League
                    <NativeSelect
                        name="league"
                        className={field}
                        defaultValue={season ? league : ""}
                    >
                        <option value="">Default league</option>
                        {seasons.map((s) => (
                            <option key={s.league} value={s.league}>
                                {s.league}
                            </option>
                        ))}
                    </NativeSelect>
                </Label>
                <RankingHours input={input} latest={latest} />
                <Label className="grid gap-1">
                    Entry timing
                    <NativeSelect name="timing" defaultValue={input.timing ?? ""} className={field}>
                        <option value="">Auto (1 week)</option>
                        <option value="yes">On</option>
                        <option value="no">Off</option>
                    </NativeSelect>
                </Label>
                <Input type="hidden" name="hold" value={days} />
                {input.backtest === "yes" && <Input type="hidden" name="backtest" value="yes" />}
                <Button type="submit" size="lg" disabled={pending}>
                    {pending ? "Loading…" : "Run ranking"}
                </Button>
                {hour !== undefined && (
                    <Link
                        to={href(days)}
                        className={buttonVariants({ variant: "outline", size: "lg" })}
                    >
                        Latest
                    </Link>
                )}
            </Form>
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                <nav aria-label="Holding period" className="flex gap-1 rounded-xl bg-muted p-1">
                    {["1", "2", "3", "7"].map((d) => (
                        <Link
                            key={d}
                            to={href(d, hour, input.backtest, league, false)}
                            aria-current={duration === Number(d) * 24 ? "page" : undefined}
                            className={buttonVariants({
                                variant: duration === Number(d) * 24 ? "default" : "ghost",
                            })}
                        >
                            {d === "7" ? "1 week" : d === "1" ? "1 day" : `${d} days`}
                        </Link>
                    ))}
                </nav>
                {at !== null && (
                    <p className="text-muted-foreground">
                        {status === "live"
                            ? "Latest"
                            : status === "replay"
                              ? "Replay"
                              : "Historical"}{" "}
                        · H{start} → H{end} · {duration}h ·{" "}
                        {new Date(at * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC
                    </p>
                )}
                {latest > duration + 29 && (
                    <Link
                        className="text-primary underline-offset-4 hover:underline"
                        to={href(days, latest - duration - 6)}
                    >
                        Replay last settled pick →
                    </Link>
                )}
            </div>
            {status === "stale" && (
                <p role="status" className="rounded-lg border border-amber-500/50 p-3 text-sm">
                    The latest observation is over two hours old. These are historical results.
                    Check the league and current exchange before trading.
                </p>
            )}
            {status === "unavailable" ? (
                <p role="status">
                    No data for that selection.{" "}
                    {latest >= 24
                        ? `Choose a league hour from 24 to ${latest}.`
                        : "A full day of exchange observations is required."}
                </p>
            ) : (
                <>
                    <section className="rounded-xl border border-border bg-card p-4 text-sm">
                        <h2 className="text-base font-semibold">
                            {comparisons.length < rules.comparisons
                                ? "Insufficient league history"
                                : `${passed.length} of ${rows.length} ranked items passed`}
                        </h2>
                        <p className="mt-1 text-muted-foreground">
                            {comparisons.length ? `Compared with ${comparisons.join(", ")}. ` : ""}
                            {comparisons.length < rules.comparisons
                                ? "Three earlier leagues in the same mode must have reached the exit hour. Any available comparisons are exploratory."
                                : result.liquid +
                                  " items met the current turnover threshold. The ranking requires prices at both ends in each earlier league."}
                        </p>
                        {result.timingOffsets && (
                            <p className="mt-1 text-sm" data-testid="timing-summary">
                                Entry timing · {rows.filter((r) => r.timing).length} passed the
                                initial checks · {passed.length} profitable at all{" "}
                                {result.timingOffsets.length * rules.comparisons} timings
                            </p>
                        )}
                        {settled && rows.length > 0 && (
                            <div className="mt-4 grid gap-4 border-t pt-4 tabular-nums sm:grid-cols-3">
                                <Replay
                                    label="Top five · after checks"
                                    rows={passed.slice(0, rules.picks)}
                                />
                                <Replay
                                    label="Original top five"
                                    rows={rows.toSorted(compareRanking).slice(0, rules.picks)}
                                />
                                <Replay label="Eligible market" rows={rows} />
                                <p className="text-xs text-muted-foreground sm:col-span-3">
                                    Equal weights across priced picks after a 3% cost allowance.
                                    Missing entries or exits are excluded.
                                </p>
                            </div>
                        )}
                        {status === "replay" && !settled && (
                            <p className="mt-2">
                                The six-hour exit window has not completed in this league.
                            </p>
                        )}
                        {comparisons.length > 0 && (
                            <Link
                                to={href(days, hour, input.backtest === "yes" ? "no" : "yes")}
                                className={buttonVariants({
                                    variant: "outline",
                                    className: "mt-4",
                                })}
                            >
                                {input.backtest === "yes"
                                    ? "Hide backtest"
                                    : "Backtest earlier leagues"}
                            </Link>
                        )}
                        {input.backtest === "yes" && (
                            <div className="mt-4 space-y-2">
                                <h3 className="font-medium">
                                    Earlier selections at hour {hour ?? latest}
                                </h3>
                                {result.backtests.length ? (
                                    <div className="overflow-x-auto">
                                        <table className="w-full whitespace-nowrap text-right tabular-nums [&_td]:py-2 [&_th]:pr-4">
                                            <thead className="text-xs text-muted-foreground">
                                                <tr>
                                                    <th className="text-left">League</th>
                                                    <th>Prior leagues</th>
                                                    <th>Original five</th>
                                                    <th>After checks</th>
                                                    <th>Priced / picks</th>
                                                    <th>Eligible market</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {result.backtests.map((b) => (
                                                    <tr
                                                        key={b.league}
                                                        className="border-t [&_td]:pr-4"
                                                    >
                                                        <th className="text-left">
                                                            <Link
                                                                className="text-primary hover:underline"
                                                                to={href(
                                                                    days,
                                                                    hour ?? latest,
                                                                    "no",
                                                                    b.league,
                                                                )}
                                                            >
                                                                {b.league}
                                                            </Link>
                                                        </th>
                                                        <td>{b.comparisons}</td>
                                                        <td>
                                                            <ReturnValue value={b.original.net} />
                                                        </td>
                                                        <td>
                                                            <ReturnValue value={b.checked.net} />
                                                        </td>
                                                        <td>
                                                            {b.checked.priced} /{" "}
                                                            {b.checked.selected}
                                                        </td>
                                                        <td>
                                                            <ReturnValue value={b.market.net} />
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                ) : (
                                    <p>No earlier league has completed this exit window yet.</p>
                                )}
                                <p className="text-xs text-muted-foreground">
                                    Each row uses only earlier prices available at that point.
                                    Returns average priced picks after 3% costs. A dash means no
                                    priced picks. Select a league to inspect its replay.
                                </p>
                            </div>
                        )}
                        <details className="mt-3 text-muted-foreground">
                            <summary className="cursor-pointer font-medium text-foreground">
                                Rules and checks
                            </summary>
                            <ul className="mt-2 list-disc space-y-1 pl-5">
                                <li>
                                    Match hours since the first stored exchange observation in up to
                                    three earlier leagues. A partial archive can shift this
                                    comparison. Rank by the lowest historical return, then the
                                    median.
                                </li>
                                {result.timingOffsets && (
                                    <li>
                                        For qualifying items, shift both endpoints by −12, −6, 0 and
                                        +6 hours. Rank by the lowest net return across direct Divine
                                        pairs. All 12 returns must be priced and positive. These
                                        overlapping windows cover three leagues.
                                    </li>
                                )}
                                <li>
                                    Use the busiest qualifying pair’s six-hour volume-weighted price
                                    in Divines. Require trades in at least {rules.activeHours} of
                                    six hours, including one of the last two.
                                </li>
                                <li>
                                    Require {rules.currentVolume} Div of turnover over 24 hours now
                                    and {rules.priorVolume} Div at each earlier entry and exit.
                                    Turnover uses six-hour conversion rates.
                                </li>
                                <li>
                                    Pass only with three comparisons, a price between half and twice
                                    the historical median entry, and a positive worst return after a
                                    3% selling cost assumption.
                                </li>
                                <li>
                                    Replay buys over the next six hours and sells over the same
                                    window after the selected hold. Gold, order size and fill
                                    probability are unknown. Historical gains are not forecasts.
                                </li>
                            </ul>
                        </details>
                    </section>
                    {rows.length > 0 && (
                        <section className="space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                                <NativeSelect
                                    aria-label="Exchange category"
                                    className={field}
                                    value={activeCategory}
                                    onChange={(e) => setCategory(e.target.value)}
                                >
                                    <option value="">All categories</option>
                                    {categories.map((id) => (
                                        <option key={id} value={id}>
                                            {categoryName(id)}
                                        </option>
                                    ))}
                                </NativeSelect>
                                {passed.length ? (
                                    <Label className="flex items-center gap-2">
                                        <Checkbox
                                            checked={includeFailed}
                                            onCheckedChange={setIncludeFailed}
                                        />{" "}
                                        Include failed checks
                                    </Label>
                                ) : (
                                    <span>No items passed. Showing the original ranking.</span>
                                )}
                            </div>
                            {!visible.length && (
                                <p>
                                    No items passed in this category. Include failed checks to
                                    inspect the results.
                                </p>
                            )}
                            <div className="divide-y overflow-hidden rounded-xl border bg-card text-sm tabular-nums">
                                {visible.map((r, i) => {
                                    const open = expanded === r.itemId;
                                    const premium =
                                        r.lastRate !== null && r.lastRate > r.rate * 1.1
                                            ? r.lastRate / r.rate - 1
                                            : null;
                                    return (
                                        <article key={r.itemId}>
                                            <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
                                                <div className="flex min-w-0 items-center gap-2">
                                                    <span className="w-5 shrink-0 text-right text-xs text-muted-foreground">
                                                        {i + 1}
                                                    </span>
                                                    <div className="min-w-0">
                                                        <ExchangeItemName
                                                            game={game}
                                                            name={r.name}
                                                            itemId={r.itemId}
                                                            to={itemLink(r.itemId)}
                                                            className="font-semibold wrap-anywhere hover:underline"
                                                            artClassName="size-7"
                                                        />
                                                        <p className="text-xs text-muted-foreground">
                                                            {categoryName(r.category)} ·{" "}
                                                            {marketNumber(r.rate)} {r.quoteName}{" "}
                                                            each
                                                            {premium !== null && (
                                                                <span className="ml-2 text-amber-700 dark:text-amber-400">
                                                                    Latest rate {pct(premium)}
                                                                </span>
                                                            )}
                                                            {!r.passed && (
                                                                <span className="ml-2 text-amber-700 dark:text-amber-400">
                                                                    Failed{" "}
                                                                    {[
                                                                        !r.checks.history &&
                                                                            "history",
                                                                        !r.checks.price && "price",
                                                                        !r.checks.margin &&
                                                                            "margin",
                                                                        r.checks.timing === false &&
                                                                            (r.timing?.worst ===
                                                                            null
                                                                                ? "timing (missing prices)"
                                                                                : "timing"),
                                                                    ]
                                                                        .filter(Boolean)
                                                                        .join(", ")}
                                                                </span>
                                                            )}
                                                        </p>
                                                    </div>
                                                </div>
                                                <dl className="col-span-2 flex justify-between gap-2 text-right text-xs sm:col-span-1 sm:gap-4 sm:[&>div]:min-w-14 [&_dt]:text-muted-foreground [&_dd]:font-medium sm:[&_dd]:text-sm">
                                                    <div>
                                                        <dt>Price · Div</dt>
                                                        <dd>{marketNumber(r.price)}</dd>
                                                    </div>
                                                    <div>
                                                        <dt>24h · Div</dt>
                                                        <dd>{marketCompactNumber(r.volume)}</dd>
                                                    </div>
                                                    <div>
                                                        <dt>
                                                            {r.timing ? "Timing low" : "Prior low"}
                                                        </dt>
                                                        <dd>
                                                            <ReturnValue
                                                                value={
                                                                    r.timing
                                                                        ? r.timing.worst
                                                                        : r.worst
                                                                }
                                                            />
                                                        </dd>
                                                    </div>
                                                    <div>
                                                        <dt>Median</dt>
                                                        <dd>
                                                            <ReturnValue value={r.median} />
                                                        </dd>
                                                    </div>
                                                    {settled && (
                                                        <div>
                                                            <dt>Replay net</dt>
                                                            <dd>
                                                                <ReturnValue
                                                                    value={
                                                                        r.actual === null
                                                                            ? null
                                                                            : afterCost(r.actual)
                                                                    }
                                                                />
                                                            </dd>
                                                        </div>
                                                    )}
                                                </dl>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    className="col-start-2 row-start-1 sm:col-start-3"
                                                    aria-label={`Compare ${r.name} across leagues`}
                                                    aria-expanded={open}
                                                    onClick={() =>
                                                        setExpanded(open ? null : r.itemId)
                                                    }
                                                >
                                                    <ChevronDown
                                                        className={open ? "rotate-180" : ""}
                                                    />
                                                </Button>
                                            </div>
                                            {open && (
                                                <div className="space-y-3 border-t bg-muted/25 p-3 text-sm sm:px-6">
                                                    {r.timing && result.timingOffsets && (
                                                        <TimingTable
                                                            timing={r.timing}
                                                            offsets={result.timingOffsets}
                                                            start={start}
                                                            end={end}
                                                        />
                                                    )}
                                                    <ExchangeRankingChart
                                                        key={[
                                                            realm,
                                                            league,
                                                            start,
                                                            end,
                                                            r.itemId,
                                                        ].join("/")}
                                                        realm={realm}
                                                        league={result.league}
                                                        hour={start}
                                                        endHour={end}
                                                        itemId={r.itemId}
                                                    />
                                                    <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
                                                        <span>
                                                            {r.passed ? "Passed all checks · " : ""}
                                                            {marketNumber(r.relative)}× median entry
                                                        </span>
                                                        <span>
                                                            {r.quoteName} · 6h{" "}
                                                            {marketNumber(r.rate)} · 1h{" "}
                                                            {r.lastRate === null
                                                                ? "—"
                                                                : marketNumber(r.lastRate)}
                                                        </span>
                                                        {settled && (
                                                            <span>
                                                                {r.buy && r.sell
                                                                    ? `Replay fills · ${marketNumber(r.buy)} → ${marketNumber(r.sell)} Div`
                                                                    : "No qualifying price at entry or exit"}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            )}
                                        </article>
                                    );
                                })}
                            </div>
                        </section>
                    )}
                </>
            )}
        </>
    );
}
