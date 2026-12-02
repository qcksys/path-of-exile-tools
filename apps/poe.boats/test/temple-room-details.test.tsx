// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ItemTooltip, ItemTooltipProvider } from "~/components/item-tooltip";
import { withTempleRoomDetails } from "~/components/temple-room-details";
import { templeMarketFields, templeRoomDetails } from "~/lib/temple-rooms";
import poe1 from "../public/game-data/items-poe1.json";

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("temple market fields", () => {
    it.each([
        ["temple-room", "Locus of Corruption (Tier 3)", { room: "Locus of Corruption (Tier 3)" }],
        ["temple-room", "Apex of Atzoatl", { apex: "Any area level" }],
        ["temple-room", "Apex of Atzoatl · Area level 84", { apex: "Area level 84" }],
        [
            "temple-room",
            "Apex of Atzoatl · Area level 83 + Doryani's Institute (Tier 3)",
            { apex: "Area level 83", room: "Doryani's Institute (Tier 3)" },
        ],
        [
            "temple-room",
            "Apex of Atzoatl · Area level 84 · 500%+ increased Soul Core chance",
            { apex: "Area level 84", soulCores: "500%+" },
        ],
        [
            "temple",
            "Doryani's Institute, Locus of Corruption",
            {
                room: "Crafting: Doryani's Institute, Locus of Corruption",
            },
        ],
        ["temple", "", { room: "Crafting: none" }],
        ["unique", "Locus of Corruption (Tier 3)", {}],
    ])("read a %s market %j", (kind, value, fields) => {
        expect(templeMarketFields(kind, value)).toEqual(expect.objectContaining(fields));
        // Fields the market does not split by stay empty.
        for (const field of ["apex", "room", "soulCores"] as const)
            if (!(field in fields)) expect(templeMarketFields(kind, value)[field]).toBeUndefined();
    });
});

describe("temple room details", () => {
    it("describe the Apex by the boss its area level leads to", () => {
        expect(templeRoomDetails("temple-room", "Apex of Atzoatl")).toEqual([
            {
                room: "Apex of Atzoatl",
                lines: ["Area level 83: Atziri", "Area level 84: Uber Atziri"],
            },
        ]);
        expect(
            templeRoomDetails(
                "temple-room",
                "Apex of Atzoatl · Area level 84 + Doryani's Institute (Tier 3)",
            ),
        ).toEqual([
            { room: "Apex of Atzoatl", lines: ["Area level 84: Uber Atziri"] },
            {
                room: "Doryani's Institute (Tier 3)",
                lines: [
                    "Contains chests full of gems and a device that can corrupt gems in a special way.",
                ],
            },
        ]);
    });

    it("describe a crafting room combination's tier 3 rooms and nothing else", () => {
        expect(
            templeRoomDetails("temple", "Doryani's Institute, Locus of Corruption").map(
                ({ room }) => room,
            ),
        ).toEqual(["Doryani's Institute (Tier 3)", "Locus of Corruption (Tier 3)"]);
        expect(templeRoomDetails("temple", "")).toEqual([]);
        expect(templeRoomDetails("temple-room", "Unknown Room (Tier 3)")).toEqual([]);
        expect(templeRoomDetails("map", "Locus of Corruption (Tier 3)")).toEqual([]);
    });

    it("show in a temple market's tooltip", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string) =>
                Response.json(
                    url.endsWith("items-poe1.json")
                        ? poe1
                        : { flavour: {}, skills: {}, uniques: {} },
                ),
            ),
        );
        render(
            <ItemTooltipProvider>
                <ItemTooltip
                    game="poe1"
                    item={withTempleRoomDetails({
                        name: null,
                        itemKey: "Chronicle of Atzoatl",
                        signatureKind: "temple-room",
                        signatureValue:
                            "Apex of Atzoatl · Area level 83 + Locus of Corruption (Tier 3)",
                    })}
                >
                    <a href="/1/market">Locus of Corruption</a>
                </ItemTooltip>
            </ItemTooltipProvider>,
        );
        act(() => screen.getByRole("link").focus());
        const tooltip = await screen.findByRole("tooltip");
        await within(tooltip).findByText(/Contains an Altar of Corruption\./);
        expect(within(tooltip).getByText("Area level 83: Atziri")).toBeTruthy();
    });
});
