import { isForbiddenJewelLevel } from "@poe-tools/market";
import {
    BOSS_ENCOUNTERS,
    type BossEncounter,
    type BossId,
    type BossItem,
} from "~/data/boss-encounters";
import type { DropPool } from "~/schemas/boss-rota";

/** Edited per-kill drop chances as fractions, by boss id and then drop label. */
export type DropChances = Record<string, Record<string, number>>;

/** Pools that roll one outcome per kill, so their chances cannot add up to more than 100%. */
export const EXCLUSIVE_POOLS = ["Guaranteed", "Unique Pool", "Awakened Gems"] as const;

export function bossItemLabel([name, , market]: BossItem) {
    if (isForbiddenJewelLevel(market)) return `Unidentified ${name} (${market})`;
    return market === "unidentified" ? `Unidentified ${name}` : name;
}

/**
 * A boss's drops with their Perandus Ledger chance per kill. Additional drops leave out the
 * invitation quantity bonus, which `calculateBossRota` applies.
 */
export function bossDropRows(id: BossId) {
    const boss: BossEncounter = BOSS_ENCOUNTERS[id];
    const rows: { label: string; pool: DropPool; chance: number }[] = [];
    const add = (items: readonly BossItem[] | undefined, pool: DropPool) => {
        for (const item of items ?? [])
            rows.push({ label: bossItemLabel(item), pool, chance: item[1] / 100 });
    };
    add(boss.guaranteedDrops, "Guaranteed");
    add(boss.drops, "Unique Pool");
    add(boss.extraDrops, "Additional Drops");
    if (boss.gemPool) {
        const { chance, weights } = boss.gemPool;
        const total = weights.reduce((sum, [, weight]) => sum + weight, 0);
        for (const item of weights)
            rows.push({
                label: bossItemLabel(item),
                pool: "Awakened Gems",
                chance: (chance / 100) * (item[1] / total),
            });
    }
    return rows;
}

function isBossId(id: string): id is BossId {
    return Object.hasOwn(BOSS_ENCOUNTERS, id);
}

/**
 * Reads `boss:Drop label=percent` entries separated by `;`. Returns the edits as fractions and a
 * message for each entry that names an unknown boss or drop or is not a percentage from 0 to 100,
 * and for each pool whose chances, edited or not, add up to more than 100%.
 */
export function parseDropChances(text: string) {
    const chances: DropChances = {};
    const issues: string[] = [];
    for (const entry of text.split(";")) {
        if (!entry.trim()) continue;
        const match = /^([^:=]+):([^=]+)=([^=]+)$/.exec(entry.trim());
        const percent = match ? Number(match[3]) : Number.NaN;
        if (!match || !Number.isFinite(percent) || percent < 0 || percent > 100) {
            issues.push(`"${entry}" is not a boss:drop=percent chance from 0 to 100.`);
            continue;
        }
        const id = match[1]!.trim();
        const label = match[2]!.trim();
        if (!isBossId(id) || !bossDropRows(id).some((row) => row.label === label)) {
            issues.push(`${label} is not a drop of boss ${id}.`);
            continue;
        }
        chances[id] = { ...chances[id], [label]: percent / 100 };
    }
    for (const [id, edits] of Object.entries(chances)) {
        const rows = bossDropRows(id as BossId);
        for (const pool of EXCLUSIVE_POOLS) {
            const total = rows
                .filter((row) => row.pool === pool)
                .reduce((sum, row) => sum + (edits[row.label] ?? row.chance), 0);
            if (total > 1 + 1e-9)
                issues.push(
                    `${BOSS_ENCOUNTERS[id as BossId].name}'s ${pool} chances add up to ${Number((total * 100).toFixed(4))}%, more than 100%.`,
                );
        }
    }
    return { chances, issues };
}

/** Writes edits in `parseDropChances`' format, sorted so equal edits give equal URLs. */
export function formatDropChances(chances: DropChances) {
    return Object.entries(chances)
        .flatMap(([id, edits]) =>
            Object.entries(edits).map(
                ([label, chance]) => `${id}:${label}=${Number((chance * 100).toPrecision(10))}`,
            ),
        )
        .sort()
        .join(";");
}
