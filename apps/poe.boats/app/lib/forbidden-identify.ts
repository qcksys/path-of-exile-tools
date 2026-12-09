import {
    FORBIDDEN_JEWEL_ICONS,
    FORBIDDEN_JEWEL_LEVEL_KIND,
    UBER_FORBIDDEN_LEVEL,
} from "@poe-tools/market";
import ascendancyNotables from "~/data/ascendancy-notables-poe1.json";
import { ASCENDANCY_CLASSES, FORBIDDEN_JEWEL_KIND } from "~/lib/forbidden-jewels";
import {
    type ForbiddenIdentifyOptions,
    ForbiddenIdentifyOptionsSchema,
    type ForbiddenIdentifyResult,
    type ForbiddenIdentifySnapshot,
    ForbiddenIdentifySnapshotSchema,
    type ForbiddenJewelLevel,
    ForbiddenJewelLevelSchema,
    type ForbiddenJewelName,
    ForbiddenJewelNameSchema,
} from "~/schemas/arbitrage";
import { marketFiltersSchema, marketLink } from "~/schemas/market";

export const FORBIDDEN_IDENTIFY_SOURCE = "https://www.poewiki.net/wiki/Forbidden_Flame";

/** Ascendancies whose notables Forbidden jewels never allocate (poewiki). */
const EXCLUDED_ASCENDANCIES = new Set(["Reliquarian", "Luminary"]);

/**
 * Passive tree notables no Forbidden jewel rolls: none of the 13,300 regular identified Covens
 * jewels in 26 hours of public stash pages (2026-12-08 08:00 to 12-09 09:00 UTC) allocated one.
 */
const UNROLLED_NOTABLES = new Set(["Assassination Style"]);

/** The notables only jewels from the Uber Searing Exarch and Eater of Worlds roll (poewiki). */
export const HIDDEN_NOTABLES = [
    { notable: "Unleashed Potential", className: "Scion", ascendancy: "Ascendant" },
    { notable: "Indomitable Resolve", className: "Marauder", ascendancy: "Berserker" },
    { notable: "Fury of Nature", className: "Ranger", ascendancy: "Warden" },
    { notable: "Nine Lives", className: "Witch", ascendancy: "Necromancer" },
    { notable: "Fatal Flourish", className: "Duelist", ascendancy: "Champion" },
    { notable: "Searing Purity", className: "Templar", ascendancy: "Guardian" },
    { notable: "Harness the Void", className: "Shadow", ascendancy: "Trickster" },
] as const;

/**
 * Chance an Uber boss's jewel allocates a hidden notable, which is not published: 6.2% of the
 * identified item level 87+ Forbidden Flame and 6.1% of the Forbidden Flesh in the same sample.
 */
export const HIDDEN_NOTABLE_CHANCE = 0.06;

export type ForbiddenNotableChance = {
    notable: string;
    className: string;
    ascendancy: string;
    hidden: boolean;
    chance: number;
};

const notables: Record<string, string> = ascendancyNotables.notables;
const ascendancyNames = new Set(Object.values(ASCENDANCY_CLASSES).flat());
const notablesByAscendancy = Map.groupBy(Object.entries(notables), ([, ascendancy]) => ascendancy);

/**
 * Each notable a jewel from `level`'s boss can allocate, with its chance. Odds are not published;
 * every class is taken as equally likely and then every notable of that class, which fits the
 * classes' counts among listed jewels far better than equal odds per notable. The Scion's jewels
 * allocate the Ascendant's choices named after another class's ascendancy.
 */
function notableChances(level: ForbiddenJewelLevel): ForbiddenNotableChance[] {
    const classes = Object.entries(ASCENDANCY_CLASSES);
    const hiddenChance = level === UBER_FORBIDDEN_LEVEL ? HIDDEN_NOTABLE_CHANCE : 0;
    return classes.flatMap(([className, ascendancies]) => {
        const regular = ascendancies
            .filter((ascendancy) => !EXCLUDED_ASCENDANCIES.has(ascendancy))
            .flatMap((ascendancy) =>
                (notablesByAscendancy.get(ascendancy) ?? [])
                    .map(([notable]) => notable)
                    .filter(
                        (notable) =>
                            !UNROLLED_NOTABLES.has(notable) &&
                            (ascendancy !== "Ascendant" || ascendancyNames.has(notable)),
                    )
                    .map((notable) => ({ notable, className, ascendancy, hidden: false })),
            );
        const chance = (1 - hiddenChance) / classes.length / regular.length;
        const hidden = hiddenChance
            ? HIDDEN_NOTABLES.filter((entry) => entry.className === className).map((entry) => ({
                  ...entry,
                  hidden: true,
                  chance: hiddenChance / classes.length,
              }))
            : [];
        return [...regular.map((entry) => ({ ...entry, chance })), ...hidden];
    });
}

export const FORBIDDEN_NOTABLE_CHANCES = Object.fromEntries(
    ForbiddenJewelLevelSchema.options.map((level) => [level, notableChances(level)]),
) as Record<ForbiddenJewelLevel, ForbiddenNotableChance[]>;

/** Every notable any Forbidden jewel can allocate, to price. */
export const FORBIDDEN_IDENTIFY_NOTABLES = [
    ...new Set(
        Object.values(FORBIDDEN_NOTABLE_CHANCES).flatMap((odds) =>
            odds.map((entry) => entry.notable),
        ),
    ),
];

/** A Forbidden jewel market's identity: an unidentified item level band or an allocated notable. */
export function forbiddenIdentifyMarket(
    jewel: ForbiddenJewelName,
    market: { level: ForbiddenJewelLevel } | { notable: string },
) {
    // Forbidden jewels always drop corrupted.
    return "level" in market
        ? {
              itemKey: `unid:${FORBIDDEN_JEWEL_ICONS[jewel]}`,
              identified: false,
              corrupted: true,
              signatureKind: FORBIDDEN_JEWEL_LEVEL_KIND,
              signatureValue: market.level,
          }
        : {
              itemKey: jewel,
              identified: true,
              corrupted: true,
              signatureKind: FORBIDDEN_JEWEL_KIND,
              signatureValue: market.notable,
          };
}

/** The season market page of a Forbidden jewel market. */
export function forbiddenIdentifyMarketLink(
    league: string,
    jewel: ForbiddenJewelName,
    market: Parameters<typeof forbiddenIdentifyMarket>[1],
) {
    const filters = marketFiltersSchema.parse({
        league,
        currency: "divine",
        category: "forbidden",
        corruption: "all",
    });
    return marketLink(filters, forbiddenIdentifyMarket(jewel, market));
}

/**
 * The expected value of identifying each unidentified Forbidden jewel market, from the odds in
 * FORBIDDEN_NOTABLE_CHANCES. Identified jewels sell at their lowest ask and unpriced notables
 * count as worth nothing. The unidentified jewel costs its lower-quartile ask, or its lowest ask
 * when it has too few listings for one. Sale values lose the buffer and costs gain it.
 */
export function calculateForbiddenIdentify(
    snapshot: ForbiddenIdentifySnapshot,
    options: ForbiddenIdentifyOptions,
): { results: ForbiddenIdentifyResult[] } {
    const { jewels } = ForbiddenIdentifySnapshotSchema.parse(snapshot);
    const { buffer } = ForbiddenIdentifyOptionsSchema.parse(options);
    const sale = 1 - buffer / 100;
    const purchase = 1 + buffer / 100;

    const results = ForbiddenJewelNameSchema.options.flatMap((jewel) =>
        ForbiddenJewelLevelSchema.options.map((level) => {
            const quotes = jewels[jewel];
            const priced = FORBIDDEN_NOTABLE_CHANCES[level].map((entry) => ({
                ...entry,
                value: quotes.identified[entry.notable]?.value ?? null,
                listingCount: quotes.identified[entry.notable]?.listingCount ?? 0,
            }));
            const total = priced.reduce((sum, entry) => sum + entry.chance * (entry.value ?? 0), 0);
            const expectedValue = total * sale;
            const unidentified = quotes.unidentified[level];
            const inputPrice = unidentified ? (unidentified.input ?? unidentified.value) : null;
            const cost = inputPrice === null ? null : inputPrice * purchase;
            const profit = cost === null ? null : expectedValue - cost;
            const pricedOutcomes = priced.filter((entry) => entry.value !== null);
            return {
                jewel,
                level,
                outcomeCount: priced.length,
                pricedCount: pricedOutcomes.length,
                pricedChance: pricedOutcomes.reduce((sum, entry) => sum + entry.chance, 0),
                expectedValue,
                inputPrice,
                inputAsk: unidentified
                    ? unidentified.input === undefined
                        ? ("lowest" as const)
                        : ("lower-quartile" as const)
                    : null,
                inputListings: unidentified?.listingCount ?? 0,
                cost,
                profit,
                roi: cost === null || profit === null ? null : (profit / cost) * 100,
                chanceAboveCost:
                    cost === null
                        ? null
                        : priced
                              .filter((entry) => (entry.value ?? 0) * sale >= cost)
                              .reduce((sum, entry) => sum + entry.chance, 0),
                outcomes: priced
                    .map((entry) => ({
                        ...entry,
                        share: total ? (entry.chance * (entry.value ?? 0)) / total : 0,
                    }))
                    .sort(
                        (a, b) =>
                            (b.value ?? 0) - (a.value ?? 0) || a.notable.localeCompare(b.notable),
                    ),
            };
        }),
    );
    return { results };
}
