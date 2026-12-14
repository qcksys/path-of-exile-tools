import { describe, expect, it } from "vite-plus/test";
import { listTamedBeasts } from "~/lib/tamed-beasts";
import manifest from "../../../packages/poe-2-data/manifest.json";

describe("PoE 2 companion reservations", () => {
    const { build, beasts } = listTamedBeasts();
    it("matches the packaged client and groups the sorted costs for each beast", () => {
        expect(build).toBe(manifest.client_build);
        const names = beasts.map((beast) => beast.name);
        expect(names).toEqual([...new Set(names)].sort((a, b) => a.localeCompare(b, "en")));
        for (const { baseSpiritPercent } of beasts)
            expect(baseSpiritPercent).toEqual(
                [...new Set(baseSpiritPercent)].sort((a, b) => a - b),
            );
        expect(beasts.find((beast) => beast.name === "Rasp Scavenger")).toMatchObject({
            rarity: "Rare",
            baseSpiritPercent: [26.7, 30, 32.7],
        });
        expect(beasts.find((beast) => beast.name === "Siro, the Tortured Beast")).toMatchObject({
            rarity: "Unique",
            baseSpiritPercent: [47.4],
        });
        // Rathbreaker's encounter has a different multiplier from its captured form.
        expect(beasts.find((beast) => beast.name === "Rathbreaker")?.baseSpiritPercent).toEqual([
            47.4,
        ]);
        expect(
            beasts.filter((beast) => !beast.baseSpiritPercent.length).map((beast) => beast.name),
        ).toEqual(["The Vermin Lord"]);
    });
});
