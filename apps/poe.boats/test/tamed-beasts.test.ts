import { describe, expect, it } from "vite-plus/test";
import { listTamedBeasts } from "~/lib/tamed-beasts";
import manifest from "../../../packages/poe-2-data/manifest.json";

describe("PoE 2 companion reservations", () => {
    const { build, beasts } = listTamedBeasts();
    it("combines name, area, act, rarity and variant budget filters", () => {
        const input = { q: "deshar", act: "2", rarity: "Rare", maxSpirit: 26.7 } as const;
        const rasp = listTamedBeasts(input).beasts.find((b) => b.name === "Rasp Scavenger");
        expect(rasp?.areas).toContainEqual({ name: "Deshar", act: 2, level: 28, wiki: false });
        expect(listTamedBeasts({ ...input, maxSpirit: 26.6 }).beasts).not.toContain(rasp);
        expect(listTamedBeasts({ ...input, act: "1" }).beasts).toEqual([]);
        expect(listTamedBeasts({ q: "Rathbreaker" }).beasts[0]?.portrait).toContain(
            "/images/thumb/0/00/Rathbreaker.jpg/128px-Rathbreaker.jpg",
        );
        expect(
            beasts.flatMap((b) => b.areas).every((a) => !/^(NULL|Design |\[DNT)/.test(a.name)),
        ).toBe(true);
    });
    it("finds map encounters when the client supplies no fixed world area", () => {
        expect(listTamedBeasts({ q: "Cleansed maps" }).beasts.map((b) => b.name)).toEqual([
            "Fettered Spider",
            "Fettered Writher",
        ]);
        expect(listTamedBeasts({ q: "Domain of the Chimera" }).beasts[0]?.name).toBe(
            "Xilozoma, the Maw-Beast",
        );
    });
    it("keeps unknown costs last in both directions and leaves the catalog order intact", () => {
        const ascending = listTamedBeasts({ sort: "spirit" }).beasts;
        const descending = listTamedBeasts({ sort: "spirit", order: "desc" }).beasts;
        expect(ascending.at(-1)?.name).toBe("The Vermin Lord");
        expect(descending.at(-1)?.name).toBe("The Vermin Lord");
        expect(descending[0]?.baseSpiritPercent[0]).toBe(ascending.at(-2)?.baseSpiritPercent[0]);
        expect(listTamedBeasts().beasts).toEqual(beasts);
    });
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
