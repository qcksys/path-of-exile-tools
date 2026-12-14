import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { digest } from "../../../packages/poe-game-data/src/io";
import { packageDirectory, schemaUrl } from "../../../packages/poe-game-data/src/pipeline";
import { Source } from "../../../packages/poe-game-data/src/source";
import { Tables } from "../../../packages/poe-game-data/src/tables";

const manifest = JSON.parse(
    await readFile(new URL("../../../packages/poe-2-data/manifest.json", import.meta.url), "utf8"),
);
const build: string = manifest.client_build;
const rosterUrl = "https://pathofmuffins.com/companions";
const [schemaResponse, rosterResponse] = await Promise.all(
    [schemaUrl, rosterUrl].map(async (url) => {
        const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
        if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
        return response;
    }),
);
const schema = Buffer.from(await schemaResponse!.arrayBuffer());
if (digest(schema) !== manifest.dat_schema_sha256)
    throw new Error("DAT schema differs from the packaged client schema.");
const { document } = parseHTML(await rosterResponse!.text());
const patch = document.body.textContent?.match(/Game data from patch (\d+\.\d+\.\d+)/)?.[1];
if (patch !== build.split(".").slice(0, 3).join("."))
    throw new Error("Companion roster patch differs from the client.");
const roster = new Map<string, "Rare" | "Unique">();
// Announced in the 1.0 patch notes. The launch client has no Beast category or companion form for this boss.
const announcedBoss = "The Vermin Lord";
roster.set(announcedBoss, "Unique");
for (const rarity of ["Rare", "Unique"] as const) {
    const header = [...document.querySelectorAll("h2")].find((h) =>
        h.textContent?.trim().startsWith(rarity === "Unique" ? "Unique beasts " : "Beasts "),
    );
    const section = header?.closest("section");
    const names = section?.querySelectorAll('tbody tr td:first-child a[href^="/monsters/"]');
    const count = Number(header?.querySelector("span")?.textContent);
    if (!names?.length || names.length !== count)
        throw new Error(`Incomplete ${rarity} beast roster.`);
    for (const link of names) roster.set(link.textContent!.trim(), rarity);
}

const source = await Source.open(
    "poe2",
    { patch: build },
    join(packageDirectory, ".cache/tamed-beasts", build),
    join(packageDirectory, ".cache/bundles"),
);
try {
    const tables = new Tables("poe2", source, JSON.parse(schema.toString()));
    await tables.load([
        "MonsterVarieties",
        "MonsterCategories",
        "MonsterTypes",
        "SpectreOverrides",
        "MonsterPackEntries",
        "MonsterPacks",
        "WorldAreas",
    ]);
    const forms = new Map(
        tables.rows("SpectreOverrides").flatMap((row) => {
            const monster = row.ref("Monster");
            const form = row.ref("Spectre");
            return monster && form ? [[monster.index, form] as const] : [];
        }),
    );
    const encounters = new Set([
        ...tables
            .rows("MonsterPackEntries")
            .flatMap((r) => r.ref("MonsterVarietiesKey")?.index ?? []),
        ...tables
            .rows("MonsterPacks")
            .flatMap((r) =>
                [...r.refs("BossMonsters"), ...r.refs("AdditionalMonsters")].map((m) => m.index),
            ),
        ...tables
            .rows("WorldAreas")
            .flatMap((r) => r.refs("Monsters_MonsterVarietiesKeys").map((m) => m.index)),
    ]);
    const varieties = tables
        .rows("MonsterVarieties")
        .filter(
            (monster) =>
                monster.ref("MonsterCategory")?.string("Name") === "Beast" &&
                !monster.ref("MonsterType")?.boolean("IsSummoned") &&
                monster.string("Name") &&
                !monster.string("Name").startsWith("[DNT"),
        );
    for (const monster of varieties) {
        const form = forms.get(monster.index);
        const name = monster.string("Name");
        if (!roster.has(name)) {
            if (
                monster.boolean("BossHealthBar") &&
                form &&
                /Minion/i.test(form.id()) &&
                form.string("Name") === name
            )
                roster.set(name, "Unique");
            else if (
                encounters.has(monster.index) &&
                !monster.boolean("NotSpectre") &&
                !monster.boolean("BossHealthBar")
            )
                roster.set(name, "Rare");
        }
    }
    const costs = new Map<string, Set<number>>();
    const summonedForms = new Set([...forms.values()].map((form) => form.index));
    for (const monster of varieties) {
        const name = monster.string("Name");
        if (!roster.has(name)) continue;
        if (
            roster.get(name) === "Unique" &&
            !forms.has(monster.index) &&
            !summonedForms.has(monster.index)
        )
            continue;
        const companion = forms.get(monster.index) ?? monster;
        const xp = companion.number("ExperienceMultiplier");
        if (xp <= 0) throw new Error(`Missing experience multiplier for ${companion.id()}`);
        // Path of Building's companion formula truncates the square root before applying the 30% base.
        const percent = (Math.floor(Math.sqrt(xp * 100)) * 3) / 10;
        const values = costs.get(name) ?? new Set<number>();
        values.add(percent);
        costs.set(name, values);
    }
    if (!costs.has(announcedBoss)) costs.set(announcedBoss, new Set());
    for (const name of roster.keys())
        if (!costs.has(name)) throw new Error(`No client reservation for ${name}`);
    const beasts = [...costs]
        .sort(([a], [b]) => a.localeCompare(b, "en"))
        .map(([name, values]) => ({
            name,
            rarity: roster.get(name),
            baseSpiritPercent: [...values].sort((a, b) => a - b),
        }));
    await writeFile(
        new URL("../app/data/tamed-beasts-poe2.json", import.meta.url),
        `${JSON.stringify({ build, beasts }, null, 4)}\n`,
    );
    console.log(`PoE2 ${build}: ${beasts.length} companion types`);
} finally {
    await source.close();
}
