import {
    type ExchangeSnapshot,
    exchangeCurrencyId,
    exchangeSnapshotSchema,
    listingCurrencyId,
    marketObservationRange,
    quoteExchangeWindow,
} from "@poe-tools/market";
import { collectorItems } from "@poe-tools/market/collector-items";
import { z } from "zod";
import type { TDatabase } from "~/db/client";
import { findCollectorHours } from "~/db/queries/collector-items.queries";
import { marketRateSnapshots } from "~/db/queries/market-rates.queries";

const collectorRarity = z.enum(["unique", "nonunique"]);
export const collectorFilters = z
    .object({
        q: z.string().trim().max(100).default(""),
        collection: z.enum(["all", "alternate", "demigod", "base"]).default("all"),
        rarity: z.enum(["unique", "nonunique", "all"]).default("unique"),
        sort: z.enum(["name", "price-asc", "price-desc"]).default("name"),
    })
    .overwrite((filters) =>
        // Older links selected non-unique items with collection=base.
        filters.collection === "base"
            ? { ...filters, collection: "all", rarity: "nonunique" }
            : filters,
    );

const collectorItem = z.object({
    name: z.string(),
    baseType: z.string(),
    group: z.enum(["base", "unique", "demigod"]),
    artworks: z.array(
        z.object({
            labels: z.array(z.string()).min(1),
            icon: z.url(),
            asset: z.string(),
            historicalAsk: z
                .object({ date: z.iso.date(), mirrors: z.number().positive() })
                .optional(),
        }),
    ),
});

const artworkMarket = z.object({
    ask: z
        .object({
            hour: z.number(),
            prices: z.array(z.object({ currency: z.string(), amount: z.number() })),
        })
        .nullable(),
    likelySales30d: z.number().int().nonnegative(),
});

export const collectorResult = z.object({
    provenanceNote: z.string(),
    latestHour: z.number(),
    marketAvailable: z.boolean(),
    mirrorRate: z.object({ divines: z.number().positive(), hour: z.number() }).nullable(),
    items: z.array(
        collectorItem.extend({
            rarity: collectorRarity,
            lowestAsk: z
                .object({ amount: z.number().positive(), currency: z.enum(["divine", "mirror"]) })
                .nullable(),
            artworks: z.array(
                collectorItem.shape.artworks.element.extend({ market: artworkMarket.nullable() }),
            ),
            wikiUrl: z.url(),
            alternateListings: z.url().nullable(),
            originalListings: z.url().nullable(),
        }),
    ),
});

const items = collectorItem.array().parse(collectorItems);
const provenanceNote =
    "CIS Race Season Reward, SG Race Season Reward and TH Race Season Reward identify copies from the former Garena realms. Listing searches include all three origins.";

function standardListings(item: z.infer<typeof collectorItem>, alternate: boolean) {
    const isBase = item.group === "base";
    const search = {
        query: {
            status: { option: "any" },
            ...(isBase ? { type: item.baseType } : { name: item.name }),
            filters: {
                // biome-ignore lint/style/useNamingConvention: Official trade API filter names.
                type_filters: { filters: { rarity: { option: isBase ? "nonunique" : "unique" } } },
                // biome-ignore lint/style/useNamingConvention: Official trade API filter names.
                misc_filters: {
                    filters: {
                        // biome-ignore lint/style/useNamingConvention: Official trade API filter names.
                        alternate_art: { option: String(alternate) },
                    },
                },
            },
        },
        sort: { price: "asc" },
    };
    return `https://www.pathofexile.com/trade/search/Standard?q=${encodeURIComponent(JSON.stringify(search))}`;
}

export function listCollectorItems({
    q,
    collection,
    rarity: selectedRarity,
}: z.output<typeof collectorFilters>) {
    const search = q.toLowerCase();
    return {
        provenanceNote,
        items: items.flatMap((item) => {
            const rarity: z.infer<typeof collectorRarity> =
                item.group === "base" ? "nonunique" : "unique";
            if (selectedRarity !== "all" && selectedRarity !== rarity) return [];
            if (collection === "demigod" && item.group !== collection) return [];
            const matchesName = [item.name, item.baseType].some((name) =>
                name.toLowerCase().includes(search),
            );
            const artworks = item.artworks.filter(
                ({ labels }) =>
                    (collection !== "alternate" || !labels.includes("Original")) &&
                    (matchesName || labels.some((label) => label.toLowerCase().includes(search))),
            );
            if (!artworks.length) return [];
            return [
                {
                    ...item,
                    rarity,
                    artworks,
                    wikiUrl: `https://www.poewiki.net/wiki/${encodeURIComponent(item.name.replaceAll(" ", "_"))}`,
                    alternateListings: artworks.some((art) => !art.labels.includes("Original"))
                        ? standardListings(item, true)
                        : null,
                    originalListings: artworks.some((art) => art.labels.includes("Original"))
                        ? standardListings(item, false)
                        : null,
                },
            ];
        }),
    };
}

type Hour = {
    asset: string;
    hour: number;
    prices: Record<string, { min: number }> | null;
    likelySales: number;
};

export function collectorMarkets(hours: readonly Hour[]) {
    const markets = new Map<string, z.infer<typeof artworkMarket>>();
    for (const row of hours) {
        const market = markets.get(row.asset) ?? { ask: null, likelySales30d: 0 };
        markets.set(row.asset, market);
        market.likelySales30d += row.likelySales;
        if (market.ask && row.hour < market.ask.hour) continue;
        for (const [currency, { min }] of Object.entries(row.prices ?? {})) {
            if (!Number.isFinite(min) || min <= 0) continue;
            if (market.ask?.hour !== row.hour) market.ask = { hour: row.hour, prices: [] };
            const price = market.ask.prices.find((price) => price.currency === currency);
            if (price) price.amount = Math.min(price.amount, min);
            else market.ask.prices.push({ currency, amount: min });
        }
    }
    for (const market of markets.values())
        market.ask?.prices.sort((a, b) => a.currency.localeCompare(b.currency));
    return markets;
}

const standard = { realm: "pc", league: "Standard" } as const;
const divineId = exchangeCurrencyId("divine")!;
type DivineRate = { divines: number; hour: number };

async function collectorDivineRates(db: TDatabase, currencies: string[], latestHour: number) {
    const rates = new Map<string, DivineRate>();
    let snapshots: ExchangeSnapshot[];
    try {
        const rows = await marketRateSnapshots(db, standard, currencies, [latestHour]);
        snapshots = rows.map((row) => exchangeSnapshotSchema.parse(row));
    } catch (error) {
        console.warn(
            "Collector exchange rates unavailable",
            error instanceof Error ? error.name : "query failed",
        );
        return rates;
    }
    const hours = Map.groupBy(snapshots, (row) => row.hour);
    for (const hour of [...hours.keys()].sort((a, b) => b - a)) {
        for (const currency of currencies) {
            if (rates.has(currency)) continue;
            const itemId = listingCurrencyId(currency, "poe1");
            if (!itemId || itemId === divineId) continue;
            const quote = quoteExchangeWindow(
                hours.get(hour)!,
                { ...standard, itemId, quoteId: divineId },
                hour,
            );
            if (quote) rates.set(currency, { divines: quote.amount, hour });
        }
    }
    return rates;
}

type LowestAsk = z.infer<typeof collectorResult>["items"][number]["lowestAsk"];

function compareAsks(a: LowestAsk, b: LowestAsk, descending = false) {
    if (!a || !b) return Number(!a) - Number(!b);
    if (a.currency !== b.currency) return a.currency === "divine" ? -1 : 1;
    return descending ? b.amount - a.amount : a.amount - b.amount;
}

function lowestArtworkAsk(
    artworks: z.infer<typeof collectorResult>["items"][number]["artworks"],
    rates: Map<string, DivineRate>,
) {
    let lowest: LowestAsk = null;
    for (const art of artworks) {
        const prices =
            art.market?.ask?.prices ??
            (art.historicalAsk ? [{ currency: "mirror", amount: art.historicalAsk.mirrors }] : []);
        for (const { currency, amount } of prices) {
            const rate = currency === "divine" ? 1 : rates.get(currency)?.divines;
            const ask: LowestAsk = rate
                ? { currency: "divine", amount: amount * rate }
                : currency === "mirror"
                  ? { currency, amount }
                  : null;
            if (compareAsks(ask, lowest) < 0) lowest = ask;
        }
    }
    return lowest;
}

export async function loadCollectorGallery(
    db: TDatabase,
    filters: z.output<typeof collectorFilters>,
) {
    const gallery = listCollectorItems(filters);
    const { latestHour } = marketObservationRange();
    const assets = gallery.items.flatMap((item) => item.artworks.map((art) => art.asset));
    const [hours, rates] = assets.length
        ? await Promise.all([
              findCollectorHours(db, assets, latestHour).catch((error: unknown) => {
                  console.warn(
                      "Collector market observations unavailable",
                      error instanceof Error ? error.name : "query failed",
                  );
                  return null;
              }),
              collectorDivineRates(db, ["mirror", "chaos"], latestHour),
          ])
        : ([[], new Map<string, DivineRate>()] as const);
    const markets = collectorMarkets(hours ?? []);
    const otherCurrencies = new Set<string>();
    for (const { ask } of markets.values())
        for (const { currency } of ask?.prices ?? [])
            if (currency !== "divine" && currency !== "mirror" && currency !== "chaos")
                otherCurrencies.add(currency);
    if (otherCurrencies.size)
        for (const [currency, rate] of await collectorDivineRates(
            db,
            [...otherCurrencies],
            latestHour,
        ))
            rates.set(currency, rate);
    const items = gallery.items.map((item) => {
        const artworks = item.artworks.map((art) => ({
            ...art,
            market: markets.get(art.asset) ?? null,
        }));
        return { ...item, artworks, lowestAsk: lowestArtworkAsk(artworks, rates) };
    });
    if (filters.sort !== "name") {
        items.sort(
            (a, b) =>
                compareAsks(a.lowestAsk, b.lowestAsk, filters.sort === "price-desc") ||
                a.name.localeCompare(b.name),
        );
    }
    return {
        ...gallery,
        latestHour,
        marketAvailable: hours !== null,
        mirrorRate: rates.get("mirror") ?? null,
        items,
    };
}
