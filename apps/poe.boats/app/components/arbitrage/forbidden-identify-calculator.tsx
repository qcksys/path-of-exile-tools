import { UBER_FORBIDDEN_LEVEL } from "@poe-tools/market";
import { Link } from "react-router";
import { CurrencyLabel } from "~/components/currency-label";
import { CatalogItemArt } from "~/components/item-art";
import { ItemText, ItemTooltip } from "~/components/item-tooltip";
import { LocalTime } from "~/components/local-time";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import {
    Table,
    TableBody,
    TableCaption,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import {
    type calculateForbiddenIdentify,
    FORBIDDEN_IDENTIFY_SOURCE,
    forbiddenIdentifyMarketLink,
    HIDDEN_NOTABLE_CHANCE,
} from "~/lib/forbidden-identify";
import { MARKET_IQR_MIN_COUNT } from "~/lib/market-exchange";
import { formatRate } from "~/lib/market-number";
import type { ForbiddenIdentifyResult } from "~/schemas/arbitrage";
import type { ForbiddenIdentifyMarketData } from "~/services/forbidden-identify.server";

const formatNumber = new Intl.NumberFormat("en", { maximumSignificantDigits: 4 });
const formatDivine = new Intl.NumberFormat("en", { maximumSignificantDigits: 3 });
const formatPercent = new Intl.NumberFormat("en", {
    style: "percent",
    maximumSignificantDigits: 2,
});
const formatRoi = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

const BOSSES = {
    "Forbidden Flame": "Searing Exarch",
    "Forbidden Flesh": "Eater of Worlds",
} as const;

function boss({ jewel, level }: Pick<ForbiddenIdentifyResult, "jewel" | "level">) {
    return `${level === UBER_FORBIDDEN_LEVEL ? "Uber " : ""}${BOSSES[jewel]}`;
}

export function ForbiddenIdentifyCalculator({
    data,
    buffer,
    setBuffer,
    validBuffer,
    result,
}: {
    data: ForbiddenIdentifyMarketData;
    buffer: string;
    setBuffer: (buffer: string) => void;
    validBuffer: boolean;
    result: ReturnType<typeof calculateForbiddenIdentify> | null;
}) {
    const { snapshot, error } = data;
    const chaos = <CurrencyLabel currency="chaos" game="poe1" />;
    const value = (amount: number | null) =>
        amount === null ? (
            "—"
        ) : (
            <>
                {formatNumber.format(amount)} {chaos}
            </>
        );
    const inDivines = (amount: number | null) =>
        amount !== null && snapshot?.divine ? (
            <div className="text-xs text-muted-foreground">
                {formatRate(amount / snapshot.divine, formatDivine)}{" "}
                <CurrencyLabel currency="divine" game="poe1" />
            </div>
        ) : null;
    const label = (entry: ForbiddenIdentifyResult) => `${entry.jewel} (${boss(entry)})`;

    return (
        <Card id="forbidden-identify" className="scroll-mt-20">
            <CardHeader>
                <CardTitle>Identify Forbidden Flame and Flesh</CardTitle>
                <CardDescription>
                    Expected value of identifying an unidentified Forbidden jewel, from captured
                    merchant-tab asks: identified jewels at each notable's lowest ask, unidentified
                    jewels at the bottom of their interquartile range · All values in {chaos}
                </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
                <Field className="w-56" data-invalid={!validBuffer}>
                    <FieldLabel htmlFor="forbidden-buffer">Forbidden jewel buffer (%)</FieldLabel>
                    <Input
                        id="forbidden-buffer"
                        type="number"
                        min="0"
                        max="99"
                        step="0.1"
                        value={buffer}
                        onChange={(event) => setBuffer(event.target.value)}
                        aria-invalid={!validBuffer}
                    />
                    <FieldDescription>Enter 0–99.</FieldDescription>
                </Field>
                <div className="flex flex-col gap-1 text-sm text-muted-foreground">
                    <p>
                        Forbidden Flame drops from the Searing Exarch and Forbidden Flesh from the
                        Eater of Worlds, both corrupted, so the notable can't be changed. Jewels
                        from the Uber bosses are item level 87 or more and can instead allocate one
                        of seven hidden notables.{" "}
                        <a
                            href={FORBIDDEN_IDENTIFY_SOURCE}
                            target="_blank"
                            rel="noreferrer"
                            className="underline underline-offset-4"
                        >
                            Wiki
                        </a>
                    </p>
                    <p>
                        Odds are not published. Each class is taken as equally likely, then each of
                        its notables, which fits how often each class appears among listed jewels.
                        Uber jewels allocate a hidden notable{" "}
                        {formatPercent.format(HIDDEN_NOTABLE_CHANCE)} of the time, as measured on
                        listed jewels. A notable with no ask in the last 24 hours counts as worth
                        nothing. Unidentified jewels cost the lower quartile of their asks with more
                        than {MARKET_IQR_MIN_COUNT} listings, else their lowest ask. Identifying
                        takes a Scroll of Wisdom, left out here.
                    </p>
                </div>
                {error ? (
                    <Alert variant="destructive">
                        <AlertTitle>Forbidden jewel prices unavailable</AlertTitle>
                        <AlertDescription>{error}</AlertDescription>
                    </Alert>
                ) : null}
                {result && snapshot ? (
                    <>
                        <Table aria-label="Forbidden jewel identify estimates">
                            <TableCaption>
                                Expected value = the identified jewel's average ask after the
                                buffer, weighted by each notable's chance. Profit compares it with
                                the unidentified jewel's price plus the buffer.
                            </TableCaption>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Unidentified jewel</TableHead>
                                    <TableHead>Buy</TableHead>
                                    <TableHead>Expected value</TableHead>
                                    <TableHead>Profit</TableHead>
                                    <TableHead>ROI</TableHead>
                                    <TableHead>Beats cost</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {result.results.map((entry) => (
                                    <TableRow key={label(entry)}>
                                        <TableCell>
                                            <div className="flex items-center gap-2">
                                                <CatalogItemArt name={entry.jewel} game="poe1" />
                                                <div className="flex flex-col">
                                                    <Link
                                                        to={forbiddenIdentifyMarketLink(
                                                            snapshot.league,
                                                            entry.jewel,
                                                            { level: entry.level },
                                                        )}
                                                        className="font-medium underline underline-offset-4"
                                                    >
                                                        {entry.jewel}
                                                    </Link>
                                                    <span className="text-xs text-muted-foreground">
                                                        {boss(entry)} · {entry.level}
                                                    </span>
                                                </div>
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div>{value(entry.inputPrice)}</div>
                                            {inDivines(entry.inputPrice)}
                                            <div className="text-xs text-muted-foreground">
                                                {entry.inputAsk === null
                                                    ? "No ask"
                                                    : `${entry.inputAsk === "lowest" ? "Lowest ask" : "Lower quartile"} of ${entry.inputListings} listings`}
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div>{value(entry.expectedValue)}</div>
                                            {inDivines(entry.expectedValue)}
                                            <div className="text-xs text-muted-foreground">
                                                {entry.pricedCount} of {entry.outcomeCount} notables
                                                priced ({formatPercent.format(entry.pricedChance)}{" "}
                                                of rolls)
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            {entry.profit === null ? (
                                                "—"
                                            ) : (
                                                <Badge
                                                    variant={
                                                        entry.profit > 0 ? "default" : "secondary"
                                                    }
                                                >
                                                    {value(entry.profit)}
                                                </Badge>
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            {entry.roi === null
                                                ? "—"
                                                : `${formatRoi.format(entry.roi)}%`}
                                        </TableCell>
                                        <TableCell>
                                            {entry.chanceAboveCost === null
                                                ? "—"
                                                : formatPercent.format(entry.chanceAboveCost)}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                        {result.results.map((entry) => (
                            <details key={label(entry)} className="text-sm">
                                <summary className="cursor-pointer">
                                    <ItemText name={entry.jewel} game="poe1" /> notables from the{" "}
                                    {boss(entry)} ({entry.outcomeCount})
                                </summary>
                                <Table aria-label={`${label(entry)} notables`}>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Notable</TableHead>
                                            <TableHead>Class</TableHead>
                                            <TableHead>Chance</TableHead>
                                            <TableHead>Lowest ask</TableHead>
                                            <TableHead>Listings</TableHead>
                                            <TableHead>Share of value</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {entry.outcomes.map((outcome) => (
                                            <TableRow key={outcome.notable}>
                                                <TableCell className="whitespace-normal">
                                                    <ItemTooltip
                                                        game="poe1"
                                                        item={{
                                                            name: entry.jewel,
                                                            signatureValue: outcome.notable,
                                                        }}
                                                    >
                                                        <Link
                                                            to={forbiddenIdentifyMarketLink(
                                                                snapshot.league,
                                                                entry.jewel,
                                                                { notable: outcome.notable },
                                                            )}
                                                            className="underline underline-offset-4"
                                                        >
                                                            {outcome.notable}
                                                        </Link>
                                                    </ItemTooltip>
                                                    {outcome.hidden ? (
                                                        <Badge variant="outline" className="ml-2">
                                                            Uber only
                                                        </Badge>
                                                    ) : null}
                                                </TableCell>
                                                <TableCell>
                                                    {outcome.className} · {outcome.ascendancy}
                                                </TableCell>
                                                <TableCell>
                                                    {formatPercent.format(outcome.chance)}
                                                </TableCell>
                                                <TableCell>
                                                    {outcome.value === null ? (
                                                        "Unpriced"
                                                    ) : (
                                                        <>
                                                            <div>{value(outcome.value)}</div>
                                                            {inDivines(outcome.value)}
                                                        </>
                                                    )}
                                                </TableCell>
                                                <TableCell>{outcome.listingCount}</TableCell>
                                                <TableCell>
                                                    {formatPercent.format(outcome.share)}
                                                </TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </details>
                        ))}
                        {snapshot.fetchedAt ? (
                            <p className="text-xs text-muted-foreground">
                                Newest ask:{" "}
                                <LocalTime at={Date.parse(snapshot.fetchedAt)} seconds />
                            </p>
                        ) : null}
                    </>
                ) : null}
            </CardContent>
        </Card>
    );
}
