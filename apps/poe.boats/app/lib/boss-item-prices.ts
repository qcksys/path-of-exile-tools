import { BOSS_ENCOUNTERS, type BossId } from "~/data/boss-encounters";
import { bossDropRows, bossItemLabel } from "~/lib/boss-drop-chances";

/** Every entry item and drop label across bosses, which a price edit can name. */
let labels: Set<string> | undefined;
function bossItemLabels() {
    if (!labels) {
        labels = new Set<string>();
        for (const [id, boss] of Object.entries(BOSS_ENCOUNTERS)) {
            for (const item of boss.entries) labels.add(bossItemLabel(item));
            for (const { label } of bossDropRows(id as BossId)) labels.add(label);
        }
    }
    return labels;
}

/**
 * Reads `Item=chaos` entries separated by `;`: the player's own unit price for an entry item or
 * drop, applied to every boss that uses it. Returns the prices and a message for each entry that
 * names no boss item or is not a chaos amount of at least 0.
 */
export function parseItemPrices(text: string) {
    const prices: Record<string, number> = {};
    const issues: string[] = [];
    for (const entry of text.split(";")) {
        if (!entry.trim()) continue;
        const match = /^([^=]+)=([^=]+)$/.exec(entry.trim());
        const chaos = match ? Number(match[2]) : Number.NaN;
        if (!match || !match[2]!.trim() || !Number.isFinite(chaos) || chaos < 0) {
            issues.push(`"${entry}" is not an item=chaos price of at least 0.`);
            continue;
        }
        const label = match[1]!.trim();
        if (!bossItemLabels().has(label)) {
            issues.push(`${label} is not a boss entry item or drop.`);
            continue;
        }
        prices[label] = chaos;
    }
    return { prices, issues };
}

/** Writes prices in `parseItemPrices`' format, sorted so equal prices give equal URLs. */
export function formatItemPrices(prices: Record<string, number>) {
    return Object.entries(prices)
        .map(([label, chaos]) => `${label}=${Number(chaos.toPrecision(10))}`)
        .sort()
        .join(";");
}
