import { readFile, writeFile } from "node:fs/promises";
import type { Poe2ExchangeCategory } from "../app/lib/market-categories";
import { basesSchema, readTradeStatic, tradeEntryBaseId, tradeStaticUrl } from "./trade-static";

/** The PoE 2 category of each trade site bulk exchange group. */
const GROUPS: Record<string, Poe2ExchangeCategory> = {
    Currency: "currency",
    Fragments: "fragments",
    Essences: "essences",
    Runes: "runes",
    Abyss: "abyssal-bones",
    Vaal: "vaal",
    Verisium: "verisium",
    Forgemarks: "forgemarks",
    UncutGems: "uncut-gems",
    LineageSupportGems: "lineage-gems",
    Ritual: "ritual",
    Delirium: "delirium",
    Breach: "breach",
    Expedition: "expedition",
};
/** Groups whose items the currency exchange does not trade. */
const IGNORED = new Set(["Waystones", "Misc"]);

const url = tradeStaticUrl("poe2");
const groups = await readTradeStatic(url, "poe.boats exchange category generator");
const unknown = groups.filter(
    (group) => !Object.hasOwn(GROUPS, group.id) && !IGNORED.has(group.id) && group.entries.length,
);
if (unknown.length)
    throw new Error(`${url}: unmapped groups ${unknown.map((group) => group.id).join(", ")}`);
const bases = Object.entries(
    basesSchema.parse(
        JSON.parse(
            await readFile(
                new URL("../../../packages/poe-2-data/data/base_items.json", import.meta.url),
                "utf8",
            ),
        ),
    ),
);
const items: Record<string, Poe2ExchangeCategory> = {};
// poe2db's CDN lacks art for some exchange items (runes, soul cores), so the market shows the trade site's.
const images: Record<string, string> = {};
const unresolved: string[] = [];
for (const group of groups) {
    const category = GROUPS[group.id];
    if (!category) continue;
    for (const entry of group.entries) {
        if (entry.id === "sep" || !entry.text) continue;
        const id = tradeEntryBaseId(entry, bases);
        // Bases sharing a name and art (e.g. Kulemak's Invitation) are the same item to a trader.
        const ids = id
            ? [id]
            : bases.flatMap(([base, { name }]) => (name === entry.text ? base : []));
        for (const base of ids) {
            items[base] = category;
            if (entry.image) images[base] = new URL(entry.image, "https://web.poecdn.com").href;
        }
        // Group headings such as "Uncut Support Gems" name no base item.
        if (!ids.length) unresolved.push(entry.text);
    }
}
// The trade site's LineageSupportGems group can be empty. Ordinary supports use different art.
for (const [id, base] of bases) {
    const path = id.slice("Metadata/Items/".length);
    if (/^Currency\/Conquerors(?:\/|Bloodmoon)/.test(path)) items[id] = "conquerors";
    else if (!items[id]) {
        if (base.visual_identity?.dds_file.includes("/NewSupport/Lineage/"))
            items[id] = "lineage-gems";
        else if (/^(SoulCores\/Idol|Currency\/Omen)/.test(path)) items[id] = "ritual";
        else if (path.startsWith("Currency/Delirium/")) items[id] = "delirium";
        else if (
            /^(Expedition\/|Currency\/(Expedition\/|CurrencySetKalguuranSkillGemLevel))/.test(path)
        )
            items[id] = "expedition";
    }
}
console.log(
    `poe2: ${Object.keys(items).length} exchange items in ${new Set(Object.values(items)).size} categories`,
);
if (unresolved.length) console.log(`poe2: no single base item for ${unresolved.join(", ")}`);
await writeFile(
    new URL("../app/data/exchange-categories-poe2.json", import.meta.url),
    `${JSON.stringify({ fetchedAt: new Date().toISOString(), source: url, items, images }, null, 4)}\n`,
);
