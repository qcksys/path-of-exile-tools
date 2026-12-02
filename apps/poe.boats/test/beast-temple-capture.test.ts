// biome-ignore-all lint/style/useNamingConvention: Fixtures preserve upstream field names.
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vite-plus/test";
import { createClient } from "../../../packages/poe-api-client/src/client";
import type { Item, ItemProperty } from "../../../packages/poe-api-client/src/types";
import { readArchivedPage } from "../../../packages/poe-stash-ingest/src/ps/archive-payload";
import { ingestPs } from "../../../packages/poe-stash-ingest/src/ps/ingest";
import { rollupPs } from "../../../packages/poe-stash-ingest/src/ps/rollup";
import { shouldCapture } from "../../../packages/poe-stash-ingest/src/shared/capture";
import { openDb, queryAll } from "../../../packages/poe-stash-ingest/src/shared/db";
import { itemKey } from "../../../packages/poe-stash-ingest/src/shared/item-key";
import {
    extractModSignature,
    signatureValue,
} from "../../../packages/poe-stash-ingest/src/shared/mod-extractors/index";
import type { UniqueHourlyPayload } from "../../../packages/poe-stash-ingest/src/shared/remote/types";

vi.mock("../../../packages/poe-stash-ingest/src/shared/auth", () => ({ REALM: undefined }));

const BESTIARY_ICON =
    "https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQmVzdGlhcnlPcmJGdWxsIiwidyI6MSwiaCI6MSwic2NhbGUiOjF9XQ/3214b44360/BestiaryOrbFull.png";

/** A captured beast as the trade API returned one on 2026-10-29. */
function beast(overrides: Partial<Item> = {}): Item {
    return {
        id: "vulture",
        verified: true,
        w: 1,
        h: 1,
        icon: BESTIARY_ICON,
        name: "Marrowclaws",
        typeLine: "Vivid Vulture",
        baseType: "Vivid Vulture",
        rarity: "Rare",
        frameType: 2,
        identified: true,
        ilvl: 83,
        properties: [
            { name: "Genus", values: [["Vultures", 0]], displayMode: 0, type: 21 },
            { name: "Group", values: [["Avians", 0]], displayMode: 0, type: 22 },
            { name: "Family", values: [["The Sands", 0]], displayMode: 0, type: 23 },
        ],
        explicitMods: ["Putrid Flight", "Saqawine Presence"],
        note: "~price 2 chaos",
        ...overrides,
    } as Item;
}

const room = (text: string, colour = 0): ItemProperty => ({
    name: "",
    values: [[text, colour]],
    displayMode: 0,
    type: 49,
});

/** A Chronicle of Atzoatl with these open and obstructed rooms. */
function chronicle(open: string[], obstructed: string[] = [], overrides: Partial<Item> = {}) {
    return {
        id: "chronicle",
        verified: true,
        w: 1,
        h: 1,
        icon: "https://example.invalid/TempleMap.png",
        name: "",
        typeLine: "Chronicle of Atzoatl",
        baseType: "Chronicle of Atzoatl",
        frameType: 5,
        identified: true,
        ilvl: 0,
        properties: [{ name: "Area Level", values: [["83", 0]], displayMode: 0, type: 34 }],
        additionalProperties: [
            { name: "Open Rooms:", values: [], displayMode: 0 },
            ...open.map((text) => room(text)),
            { name: "Obstructed Rooms:", values: [], displayMode: 0 },
            ...obstructed.map((text) => room(text, 15)),
        ],
        note: "~price 1 chaos",
        ...overrides,
    } as Item;
}

describe("captured beasts", () => {
    it("captures rare beasts by species with a value-less beast signature", () => {
        const item = beast();
        expect(shouldCapture(item)).toBe(true);
        expect(itemKey(item)).toBe("Vivid Vulture");
        expect(extractModSignature(item)).toEqual({ kind: "beast" });
        expect(signatureValue(extractModSignature(item))).toBe("");
    });
    it("leaves other rares uncaptured and spirit beasts in their unique market", () => {
        expect(shouldCapture(beast({ properties: [] }))).toBe(false);
        const spirit = beast({
            name: "",
            typeLine: "Farrul, First of the Plains",
            baseType: "Farrul, First of the Plains",
            rarity: "Unique",
            frameType: 3,
        });
        expect(shouldCapture(spirit)).toBe(true);
        expect(extractModSignature(spirit)).toBeNull();
    });
});

describe("Chronicle of Atzoatl signature", () => {
    it.each([
        [["Locus of Corruption (Tier 3)", "Hall of Lords (Tier 2)"], [], "Locus of Corruption"],
        [
            ["Locus of Corruption (Tier 3)", "Doryani's Institute (Tier 3)"],
            [],
            "Doryani's Institute, Locus of Corruption",
        ],
        [["Locus of Corruption (Tier 2)", "Museum of Artefacts (Tier 3)"], [], ""],
        [["Apex of Atzoatl"], ["Locus of Corruption (Tier 3)"], ""],
    ])("open rooms %j and obstructed %j trade as %j", (open, obstructed, value) => {
        const item = chronicle(open, obstructed);
        expect(shouldCapture(item)).toBe(true);
        expect(itemKey(item)).toBe("Chronicle of Atzoatl");
        expect(extractModSignature(item)?.kind).toBe("temple");
        expect(signatureValue(extractModSignature(item))).toBe(value);
    });

    const level = (areaLevel: string): Partial<Item> => ({
        properties: [{ name: "Area Level", values: [[areaLevel, 0]], displayMode: 0, type: 34 }],
    });
    const soulCoreMarkets = (item: Item) =>
        ((extractModSignature(item)?.roomMarkets ?? []) as string[]).filter((market) =>
            market.endsWith("Soul Core chance"),
        );

    it.each([
        // 100 + 225: the Sadist's Den's two possessing mods.
        [
            ["Apex of Atzoatl", "Locus of Corruption (Tier 3)", "Sadist's Den (Tier 3)"],
            "83",
            "Apex of Atzoatl · Area level 83 · 300–399% increased Soul Core chance",
        ],
        [
            [
                "Apex of Atzoatl",
                "Cradle of Creation (Tier 3)",
                "Factory (Tier 3)",
                "Temple Nexus (Tier 3)",
                "Hybridisation Chamber (Tier 3)",
                "Locus of Corruption (Tier 3)",
            ],
            "84",
            "Apex of Atzoatl · Area level 84 · 400–499% increased Soul Core chance",
        ],
        [
            [
                "Apex of Atzoatl",
                "Factory (Tier 3)",
                "Temple Nexus (Tier 3)",
                "Locus of Corruption (Tier 3)",
                "Sadist's Den (Tier 3)",
            ],
            "84",
            "Apex of Atzoatl · Area level 84 · 500%+ increased Soul Core chance",
        ],
        [
            ["Apex of Atzoatl", "Corruption Chamber (Tier 1)", "Trap Workshop (Tier 1)"],
            "83",
            "Apex of Atzoatl · Area level 83 · 0–99% increased Soul Core chance",
        ],
    ])("an open Apex with rooms %j at area level %s trades as %j", (open, areaLevel, market) => {
        expect(soulCoreMarkets(chronicle(open, [], level(areaLevel)))).toEqual([market]);
    });

    it("leaves temples without an open Apex at area level 83 or 84 out of Soul Core markets", () => {
        const rooms = ["Locus of Corruption (Tier 3)", "Sadist's Den (Tier 3)"];
        expect(soulCoreMarkets(chronicle(rooms, ["Apex of Atzoatl"]))).toEqual([]);
        expect(soulCoreMarkets(chronicle(["Apex of Atzoatl", ...rooms], [], level("82")))).toEqual(
            [],
        );
    });

    it("counts only open rooms toward the Soul Core chance", () => {
        expect(
            soulCoreMarkets(
                chronicle(
                    ["Apex of Atzoatl", "Locus of Corruption (Tier 3)"],
                    ["Sadist's Den (Tier 3)"],
                ),
            ),
        ).toEqual(["Apex of Atzoatl · Area level 83 · 100–199% increased Soul Core chance"]);
    });
});

describe("beast and temple rollup", () => {
    let db: Awaited<ReturnType<typeof openDb>>;
    const client = createClient({ userAgent: "beast-capture-test", token: "inert" });
    let upstream: MockInstance<typeof client.public.stashTabs>;
    const deliveries: UniqueHourlyPayload[] = [];

    beforeEach(async () => {
        deliveries.length = 0;
        upstream = vi.spyOn(client.public, "stashTabs");
        vi.stubEnv("POE_BOATS_INGEST_URL", "https://example.invalid/ingest");
        vi.stubEnv("POE_BOATS_INGEST_TOKEN", "inert");
        vi.stubGlobal(
            "fetch",
            vi.fn(async (_url, init) => {
                const payload = JSON.parse(String(init?.body)) as UniqueHourlyPayload;
                deliveries.push(payload);
                return Response.json({ written: payload.rows.length });
            }),
        );
        db = await openDb(":memory:");
    });
    afterEach(async () => {
        await db.close();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    });

    it("prices each accessible room once and separates Apex access by area level", async () => {
        const apex = "Apex of Atzoatl";
        const room = "Hall of Lords (Tier 2)";
        const items = [
            chronicle([apex, room, room]),
            chronicle([apex], [room], {
                id: "uber",
                note: "~price 9 chaos",
                ilvl: 83,
                properties: [{ name: "Area Level", values: [["84", 0]], displayMode: 0 }],
            }),
            chronicle([room], [apex], { id: "blocked", note: "~price 3 chaos" }),
            chronicle([apex], [], { id: "unknown-level", ilvl: 84, properties: [] }),
        ];
        upstream.mockResolvedValueOnce({
            next_change_id: "temples",
            stashes: [
                {
                    id: "temples",
                    public: true,
                    accountName: "seller",
                    league: "Standard",
                    stash: "",
                    stashType: "TradeStash",
                    items,
                },
            ],
        });
        await ingestPs(db.conn, client, { pages: 1, league: "Standard" });
        const [{ hour }] = await queryAll<{ hour: number }>(
            db.conn,
            "SELECT MAX(observed_hour)::DOUBLE AS hour FROM ps_listing_hour",
        );
        await rollupPs(db.conn, { hour, league: "Standard" });
        const markets = deliveries.flatMap((delivery) => delivery.rows);
        expect(markets.filter((row) => row.signatureKind === "temple")).toHaveLength(1);
        expect(markets.find((row) => row.signatureKind === "temple")?.listingCount).toBe(4);
        expect(
            Object.fromEntries(
                markets
                    .filter((row) => row.signatureKind === "temple-room")
                    .map((row) => [
                        row.signatureValue,
                        [row.listingCount, row.prices.chaos?.median],
                    ]),
            ),
        ).toEqual({
            [room]: [2, 2],
            [apex]: [3, 1],
            [`${apex} · Area level 83`]: [1, 1],
            [`${apex} · Area level 84`]: [1, 9],
            // Hall of Lords is a pre-3.30 name, so these temples add no Soul Core chance.
            [`${apex} · Area level 83 · 0–99% increased Soul Core chance`]: [1, 1],
            [`${apex} · Area level 84 · 0–99% increased Soul Core chance`]: [1, 9],
        });
    });

    it("prices an open Apex with each open tier 3 room at its area level", async () => {
        const apex = "Apex of Atzoatl";
        const locus = "Locus of Corruption (Tier 3)";
        const doryani = "Doryani's Institute (Tier 3)";
        const items = [
            chronicle([apex, locus, "Hall of Lords (Tier 2)"], [], { note: "~price 5 chaos" }),
            chronicle([apex, locus, doryani], [], {
                id: "uber",
                note: "~price 20 chaos",
                properties: [{ name: "Area Level", values: [["84", 0]], displayMode: 0 }],
            }),
            chronicle([locus], [apex], { id: "blocked", note: "~price 2 chaos" }),
        ];
        upstream.mockResolvedValueOnce({
            next_change_id: "temples",
            stashes: [
                {
                    id: "temples",
                    public: true,
                    accountName: "seller",
                    league: "Standard",
                    stash: "",
                    stashType: "TradeStash",
                    items,
                },
            ],
        });
        await ingestPs(db.conn, client, { pages: 1, league: "Standard" });
        const [{ hour }] = await queryAll<{ hour: number }>(
            db.conn,
            "SELECT MAX(observed_hour)::DOUBLE AS hour FROM ps_listing_hour",
        );
        await rollupPs(db.conn, { hour, league: "Standard" });
        const combined = Object.fromEntries(
            deliveries
                .flatMap((delivery) => delivery.rows)
                .filter((row) => row.signatureKind === "temple-room")
                .filter((row) => row.signatureValue.includes(" + "))
                .map((row) => [row.signatureValue, [row.listingCount, row.prices.chaos?.median]]),
        );
        expect(combined).toEqual({
            [`${apex} · Area level 83 + ${locus}`]: [1, 5],
            [`${apex} · Area level 84 + ${locus}`]: [1, 20],
            [`${apex} · Area level 84 + ${doryani}`]: [1, 20],
        });
    });

    it("retains tradable eldritch invitations and splits unidentified Foulborn from shared art", async () => {
        const base = beast({
            properties: [],
            baseType: "Polaric Invitation",
            name: "Rare name",
            rarity: "Rare",
            frameType: 2,
        });
        const names = [
            "Polaric Invitation",
            "Incandescent Invitation",
            "Screaming Invitation",
            "Writhing Invitation",
        ];
        const invitations = names.map((baseType, i) => ({
            ...base,
            id: baseType,
            baseType,
            identified: i !== 0,
        }));
        expect(shouldCapture({ ...base, frameType: 7, rarity: undefined })).toBe(false);
        expect(shouldCapture({ ...base, frameType: 7, rarity: "Normal" })).toBe(false);
        expect(shouldCapture({ ...base, lockedToAccount: true })).toBe(false);
        const bow = beast({
            baseType: "Citadel Bow",
            typeLine: "Citadel Bow",
            properties: [],
            rarity: "Unique",
            frameType: 3,
        });
        const items = [
            ...invitations,
            { ...bow, id: "known", name: "Xoph's Inception" },
            { ...bow, id: "ordinary", name: "", identified: false, note: "~price 1 chaos" },
            {
                ...bow,
                id: "mutated",
                name: "",
                identified: false,
                mutated: true,
                note: "~price 7 chaos",
            },
        ];
        upstream.mockResolvedValueOnce({
            next_change_id: "entries",
            stashes: [
                {
                    id: "entries",
                    public: true,
                    accountName: "seller",
                    league: "Standard",
                    stash: "",
                    stashType: "TradeStash",
                    items,
                },
            ],
        });
        await ingestPs(db.conn, client, { pages: 1, league: "Standard" });
        const [{ hour }] = await queryAll<{ hour: number }>(
            db.conn,
            "SELECT MAX(observed_hour)::DOUBLE AS hour FROM ps_listing_hour",
        );
        await rollupPs(db.conn, { hour, league: "Standard" });
        const rows = deliveries.flatMap((delivery) => delivery.rows);
        for (const name of names)
            expect(rows.find((row) => row.itemKey === name)?.listingCount).toBe(1);
        expect(rows.find((row) => row.signatureKind === "foulborn")).toMatchObject({
            identified: false,
            name: "Foulborn Xoph's Inception",
            listingCount: 1,
            prices: { chaos: { median: 7 } },
        });
        expect(
            rows.find(
                (row) => !row.identified && row.itemKey.startsWith("unid:") && !row.signatureKind,
            ),
        ).toMatchObject({ listingCount: 1, prices: { chaos: { median: 1 } } });
    });

    it("drops a rare beast's random name even after a spirit beast teaches the shared icon", async () => {
        upstream.mockResolvedValueOnce({
            next_change_id: "fixture-1",
            stashes: [
                {
                    id: "fixture-stash",
                    public: true,
                    accountName: "fixture-seller",
                    league: "Standard",
                    stash: "",
                    stashType: "TradeStash",
                    items: [
                        beast({
                            id: "spirit",
                            name: "Farrul, First of the Plains",
                            typeLine: "Farrul, First of the Plains",
                            baseType: "Farrul, First of the Plains",
                            rarity: "Unique",
                            frameType: 3,
                            note: "~price 50 chaos",
                        }),
                        beast(),
                        beast({ id: "vulture-2", name: "Gutcrusher", note: "~price 4 chaos" }),
                        chronicle(["Locus of Corruption (Tier 3)"]),
                    ],
                },
            ],
        });
        await ingestPs(db.conn, client, { pages: 1, league: "Standard" });
        const [page] = await queryAll<{ hash: string }>(
            db.conn,
            "SELECT response_hash AS hash FROM ps_capture_page",
        );
        // Replays read the archive, so it must keep every captured beast.
        expect(
            (await readArchivedPage(db.conn, page!.hash)).stashes[0]!.items.map((item) => item.id),
        ).toEqual(["spirit", "vulture", "vulture-2", "chronicle"]);
        const [{ hour }] = await queryAll<{ hour: number }>(
            db.conn,
            "SELECT MAX(observed_hour)::DOUBLE AS hour FROM ps_listing_hour",
        );
        await rollupPs(db.conn, { hour, league: "Standard" });
        const rows = deliveries.flatMap((delivery) => delivery.rows);
        expect(rows.find((row) => row.itemKey === "Vivid Vulture")).toMatchObject({
            name: null,
            signatureKind: "beast",
            signatureValue: "",
            listingCount: 2,
            prices: { chaos: { count: 2, median: 3 } },
        });
        expect(rows.find((row) => row.itemKey === "Chronicle of Atzoatl")).toMatchObject({
            signatureKind: "temple",
            signatureValue: "Locus of Corruption",
            listingCount: 1,
        });
    });
});
