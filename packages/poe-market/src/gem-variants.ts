import gemLists from "../data/gems-poe1.json" with { type: "json" };

/**
 * PoE 1 skill gem markets: one per gem, level band, quality band and corruption state. A gem's
 * level bands are below its maximum level, its maximum, and above it (corrupted); band tokens are
 * named after a normal gem's levels.
 */
export const GEM_LEVEL_BANDS = ["1-19", "20", "21"] as const;
export const GEM_QUALITY_BANDS = ["0-19", "20", "21-23"] as const;
export type GemLevelBand = (typeof GEM_LEVEL_BANDS)[number];
export type GemQualityBand = (typeof GEM_QUALITY_BANDS)[number];

export const GEM_TIERS = {
    normal: { maxLevel: 20, levels: ["1–19", "20", "21"] },
    exceptional: { maxLevel: 3, levels: ["1–2", "3", "4"] },
    /** Awakened Empower, Enhance and Enlighten. */
    "awakened-exceptional": { maxLevel: 4, levels: ["1–3", "4", "5"] },
    awakened: { maxLevel: 5, levels: ["1–4", "5", "6"] },
} as const;
export type GemTier = keyof typeof GEM_TIERS;

/** Each level band relative to the gem's own maximum level, so one filter fits every tier. */
export const GEM_LEVEL_LABELS = ["Under Max", "Max", "Over Max"] as const;
export const GEM_QUALITY_LABELS = ["0–19%", "20%", "21–23%"] as const;

/**
 * Uncorrupted, corrupted once, and twice corrupted. The market's `corrupted` column holds
 * whether a gem is corrupted; its `signatureValue` ends in `· Twice corrupted` when twice.
 */
export const GEM_CORRUPTION_BANDS = ["none", "once", "twice"] as const;
export const GEM_CORRUPTION_LABELS = ["Not corrupted", "Corrupted", "Twice corrupted"] as const;
export type GemCorruptionBand = (typeof GEM_CORRUPTION_BANDS)[number];
const TWICE_CORRUPTED = "Twice corrupted";

/**
 * Transfigured gems' market keys, from the trade site (`vp run game-data:gems`):
 * `Kinetic Bolt of Fragmentation`, or `Vaal Arc (Arc of Surging)` for a Vaal gem whose skill is
 * transfigured. Regenerate when a league adds transfigured gems.
 */
export const TRANSFIGURED_GEMS: readonly string[] = Object.keys(gemLists.transfigured);
const transfigured = new Set(TRANSFIGURED_GEMS);

/**
 * Vaal gems' market keys: base items tagged `vaal_gem` in the game data, and their transfigured
 * forms. Vaal Sacrifice and Vaal Temptation supports are not Vaal gems.
 */
export const VAAL_GEMS: readonly string[] = gemLists.vaal;

/**
 * A gem's market key: its type line, which names a transfigured gem apart from its base gem, or
 * for a Vaal gem whose skill is transfigured, the type line with that skill as the trade site
 * names it, since the Vaal gem's type line is its base gem's.
 */
export function gemMarketKey(gem: { typeLine: string; hybridName?: string }) {
    const vaal = gem.hybridName ? `${gem.typeLine} (${gem.hybridName})` : undefined;
    return vaal && transfigured.has(vaal) ? vaal : gem.typeLine;
}

/** Exceptional gems carry the Exceptional gem tag; awakened gems are named for it. */
export function gemTier(gem: { name: string; tags: readonly string[] }): GemTier {
    const exceptional = gem.tags.includes("Exceptional");
    if (gem.name.startsWith("Awakened ")) return exceptional ? "awakened-exceptional" : "awakened";
    return exceptional ? "exceptional" : "normal";
}

function band(value: number, max: number) {
    return value < max ? 0 : value === max ? 1 : 2;
}

export function gemLevelBand(level: number, tier: GemTier): GemLevelBand {
    return GEM_LEVEL_BANDS[band(level, GEM_TIERS[tier].maxLevel)];
}

export function gemQualityBand(quality: number): GemQualityBand {
    return GEM_QUALITY_BANDS[band(quality, 20)];
}

/**
 * The market's `signatureValue`, e.g. `Level 1–19 · Quality 20%`, or `Level 3 (max) · …` for an
 * exceptional gem, ending in `· Twice corrupted` for a twice corrupted gem. Marking the max band
 * keeps each tier's bands apart: an exceptional gem's corrupted level 4 is not an awakened
 * exceptional gem's max level 4.
 */
export function gemVariantValue(
    tier: GemTier,
    level: GemLevelBand,
    quality: GemQualityBand,
    twiceCorrupted = false,
) {
    const levelLabel = GEM_TIERS[tier].levels[GEM_LEVEL_BANDS.indexOf(level)];
    const max = level === "20" ? " (max)" : "";
    const twice = twiceCorrupted ? ` · ${TWICE_CORRUPTED}` : "";
    return `Level ${levelLabel}${max} · Quality ${GEM_QUALITY_LABELS[GEM_QUALITY_BANDS.indexOf(quality)]}${twice}`;
}

/** A gem market's level (e.g. `20 (max)`), quality and corruption, for the list's columns. */
export function gemVariantFields(value: string, corrupted: boolean) {
    const match = /^Level (.+?) · Quality (.+?)( · Twice corrupted)?$/.exec(value);
    if (!match) return undefined;
    const corruption: GemCorruptionBand = match[3] ? "twice" : corrupted ? "once" : "none";
    return {
        level: match[1]!,
        quality: match[2]!,
        corruption: GEM_CORRUPTION_LABELS[GEM_CORRUPTION_BANDS.indexOf(corruption)],
    };
}

export type GemBandState = "include" | "exclude";

/**
 * A tri-state band filter in a URL: comma-separated band tokens to include, each prefixed with `-`
 * to exclude instead, e.g. `20,-21`. Unlisted bands are neither.
 */
export function parseGemBandFilter<Band extends string>(value: string, bands: readonly Band[]) {
    const include = new Set<Band>();
    const exclude = new Set<Band>();
    for (const token of value.split(",").filter(Boolean)) {
        const excluded = token.startsWith("-");
        const name = (excluded ? token.slice(1) : token) as Band;
        if (!bands.includes(name)) return null;
        (excluded ? exclude : include).add(name);
    }
    return { include, exclude };
}

export function formatGemBandFilter<Band extends string>(
    states: Partial<Record<Band, GemBandState>>,
) {
    return Object.entries(states)
        .flatMap(([name, state]) =>
            state === "include" ? [name] : state === "exclude" ? [`-${name}`] : [],
        )
        .join(",");
}

/** Bands passing a filter: the included ones (every band when none are), less the excluded ones. */
function allowedBands<Band extends string>(value: string, bands: readonly Band[]) {
    const filter = parseGemBandFilter(value, bands);
    if (!filter) return [];
    return bands.filter(
        (name) => (!filter.include.size || filter.include.has(name)) && !filter.exclude.has(name),
    );
}

/**
 * Every gem `signatureValue` passing level and quality band filters, across gem tiers, or
 * undefined when neither filter is set. Values of twice corrupted gems when `twiceCorrupted`.
 */
export function gemVariantValues(
    filters: { gemLevel: string; gemQuality: string },
    twiceCorrupted = false,
) {
    if (!filters.gemLevel && !filters.gemQuality) return undefined;
    return bandValues(filters, twiceCorrupted);
}

function bandValues(filters: { gemLevel: string; gemQuality: string }, twiceCorrupted: boolean) {
    const levels = allowedBands(filters.gemLevel, GEM_LEVEL_BANDS);
    const qualities = allowedBands(filters.gemQuality, GEM_QUALITY_BANDS);
    return (Object.keys(GEM_TIERS) as GemTier[]).flatMap((tier) =>
        levels.flatMap((level) =>
            qualities.map((quality) => gemVariantValue(tier, level, quality, twiceCorrupted)),
        ),
    );
}

/**
 * The gem markets passing level, quality and corruption band filters: each alternative lists the
 * `signatureValue`s it allows and the `corrupted` it needs (undefined for either). Undefined when
 * no filter is set; empty when no market passes.
 */
export function gemVariantMatches(filters: {
    gemLevel: string;
    gemQuality: string;
    gemCorruption: string;
}) {
    if (!filters.gemLevel && !filters.gemQuality && !filters.gemCorruption) return undefined;
    const corruption = allowedBands(filters.gemCorruption, GEM_CORRUPTION_BANDS);
    const none = corruption.includes("none");
    const once = corruption.includes("once");
    const matches: { values: string[]; corrupted?: boolean }[] = [];
    if (none || once)
        matches.push({
            values: bandValues(filters, false),
            ...(none && once ? {} : { corrupted: once }),
        });
    if (corruption.includes("twice"))
        matches.push({ values: bandValues(filters, true), corrupted: true });
    return matches.filter(({ values }) => values.length);
}
