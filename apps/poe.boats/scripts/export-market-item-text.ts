import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gameSchema } from "../../../packages/poe-game-data/src/config";
import { digest, writeJson } from "../../../packages/poe-game-data/src/io";
import { packageDirectory, schemaUrl } from "../../../packages/poe-game-data/src/pipeline";
import { Source } from "../../../packages/poe-game-data/src/source";
import { Tables } from "../../../packages/poe-game-data/src/tables";
import { itemDisplayText } from "../app/lib/item-presentation";

const game = gameSchema.parse(process.argv[2]);
const manifest = JSON.parse(
    await readFile(
        new URL(`../../../packages/poe-${game.slice(-1)}-data/manifest.json`, import.meta.url),
        "utf8",
    ),
);
const response = await fetch(schemaUrl);
if (!response.ok) throw new Error(`DAT schema download failed (${response.status})`);
const schema = Buffer.from(await response.arrayBuffer());
const source = await Source.open(
    game,
    { patch: manifest.client_build },
    join(packageDirectory, ".cache/market-text", game, manifest.client_build),
    join(packageDirectory, ".cache/bundles"),
);
try {
    const tables = new Tables(game, source, JSON.parse(schema.toString()));
    await tables.load([
        "BaseItemTypes",
        "FlavourText",
        "SkillGems",
        "GemEffects",
        "GrantedEffects",
        "ActiveSkills",
    ]);
    const flavour: Record<string, string> = {};
    const uniques: Record<string, string | null> = {};
    const skills: Record<string, string> = {};
    const poe1 = game === "poe1";
    for (const base of tables.rows("BaseItemTypes")) {
        const text = base.ref(poe1 ? "FlavourTextKey" : "FlavourText")?.string("Text");
        if (text && base.string("Name")) flavour[base.string("Name")] = itemDisplayText(text);
    }
    for (const gem of tables.rows("SkillGems")) {
        const base = gem.ref(poe1 ? "BaseItemTypesKey" : "BaseItemType");
        if (!base) continue;
        for (const [index, effect] of gem.refs(poe1 ? "GemVariants" : "GemEffects").entries()) {
            const text =
                effect.string("SupportText") ||
                effect.ref("GrantedEffect")?.ref("ActiveSkill")?.string("Description");
            const name = index === 0 ? base.string("Name") : effect.string("Name");
            if (text && name) skills[name] = itemDisplayText(text);
        }
    }
    // Standard unique art and its flavour text share a client ID for many items in both games.
    await tables.load(["UniqueStashLayout", "ItemVisualIdentity", "Words"]);
    const textById = new Map(
        tables.rows("FlavourText").map((row) => [row.id(), row.string("Text")]),
    );
    const poe2Flavour = new Map<string, string | null>();
    if (!poe1)
        for (const [id, text] of textById) {
            const stem = id.replace(/_+$/, "");
            poe2Flavour.set(
                stem,
                !poe2Flavour.has(stem) || poe2Flavour.get(stem) === text ? text : null,
            );
        }
    for (const unique of tables.rows("UniqueStashLayout")) {
        if (unique.boolean("IsAlternateArt")) continue;
        const art = unique.ref("ItemVisualIdentityKey");
        const name = unique.ref("WordsKey")?.string("Text");
        // Some PoE 2 art IDs have an extra trailing underscore. Only use unambiguous text.
        const text =
            art && (textById.get(art.id()) ?? poe2Flavour.get(art.id().replace(/_+$/, "")));
        if (name) uniques[name] = (text && itemDisplayText(text)) || uniques[name] || null;
    }
    if (poe1) {
        await tables.load(["UniqueMaps"]);
        for (const map of tables.rows("UniqueMaps")) {
            const name = map.ref("WordsKey")?.string("Text");
            const text = map.ref("FlavourTextKey")?.string("Text");
            if (name && text) uniques[name] = itemDisplayText(text);
        }
    }
    await writeJson(
        fileURLToPath(new URL(`../public/game-data/market-text-${game}.json`, import.meta.url)),
        { build: manifest.client_build, schemaSha256: digest(schema), skills, flavour, uniques },
    );
} finally {
    await source.close();
}
