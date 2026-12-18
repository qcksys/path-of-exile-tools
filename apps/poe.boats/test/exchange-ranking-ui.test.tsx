// @vitest-environment jsdom
// biome-ignore-all lint/style/useNamingConvention: React Router fixture components use PascalCase.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRoutesStub } from "react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { ExchangeRankings } from "~/components/exchange-rankings";
import { type RankingResult, rankingInput } from "~/schemas/exchange-ranking";

vi.mock("~/components/market-exchange", () => ({
    ExchangeItemName: ({ name, to }: { name: string; to: string }) => <a href={to}>{name}</a>,
}));
vi.mock("~/components/echart", () => ({
    EChart: ({ label }: { label: string }) => <div>{label}</div>,
}));
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it.each(["pc", "poe2"])(
    "exposes hold, historical checks and exchange detail links for %s",
    async (realm) => {
        const input = rankingInput.parse({ league: "Target", realm, hour: 48, days: "2" });
        const row = {
            itemId: "Metadata/Items/Currency/Gem",
            name: "Gem",
            category: "currency",
            price: 1,
            volume: 130,
            rate: 1,
            lastRate: 1.23,
            quote: "div",
            quoteName: "Divine Orb",
            median: 0.25,
            worst: 0.1,
            relative: 1,
            checks: { history: true, price: true, margin: true },
            samples: [{ league: "Older", entry: 1, exit: 1.1, change: 0.1 }],
            passed: true,
            buy: 1,
            sell: 1.2,
            actual: 0.2,
        };
        const result: RankingResult = {
            seasons: [{ league: "Target", firstHour: 0, latestHour: 990000 }],
            league: "Target",
            at: 47 * 3600,
            comparisons: ["Older", "Old", "Previous"],
            liquid: 2,
            status: "replay",
            settled: true,
            backtests: [],
            rows: [
                row,
                {
                    ...row,
                    itemId: "Metadata/Items/Currency/Old",
                    name: "Excluded",
                    passed: false,
                    checks: { ...row.checks, price: false },
                },
            ],
        };
        const Routes = createRoutesStub([
            { path: "/", Component: () => <ExchangeRankings input={input} result={result} /> },
        ]);
        render(<Routes />);
        expect(screen.getByRole("link", { name: "Gem" }).getAttribute("href")).toContain(
            `/${realm === "pc" ? 1 : 2}/market/exchange/Currency/Gem`,
        );
        const link = screen.getByRole("link", { name: "3 days" }) as HTMLAnchorElement;
        expect(Object.fromEntries(new URL(link.href).searchParams)).toMatchObject({
            hold: "3",
            hour: "48",
            league: "Target",
        });
        expect(
            screen.getByRole("link", { name: "Backtest earlier leagues" }).getAttribute("href"),
        ).toContain("backtest=yes");
        const first = screen.getByRole("spinbutton", { name: "Start hour" }) as HTMLInputElement;
        const last = screen.getByRole("spinbutton", { name: "End hour" }) as HTMLInputElement;
        fireEvent.change(first, { target: { value: "49" } });
        fireEvent.change(last, { target: { value: "49" } });
        expect(last.validity.rangeUnderflow).toBe(true);
        fireEvent.change(last, { target: { value: "80" } });
        expect(last.validity.valid).toBe(true);
        const load = vi.fn(async () =>
            Response.json({
                hours: [48, 96],
                series: [
                    { league: "Target", prices: [1, 1.125] },
                    { league: "Older", prices: [1, 1.1] },
                ],
            }),
        );
        vi.stubGlobal("fetch", load);
        const expand = screen.getByRole("button", { name: "Compare Gem across leagues" });
        expect(screen.queryByText(/Passed all checks/)).toBeNull();
        expect(load).not.toHaveBeenCalled();
        fireEvent.click(expand);
        expect(await screen.findByText("+12.5%")).toBeTruthy();
        const path = String(load.mock.calls[0]?.at(0));
        expect(Object.fromEntries(new URL(path, "https://example.test").searchParams)).toEqual({
            realm,
            league: "Target",
            hour: "48",
            endHour: "96",
            itemId: row.itemId,
        });
        fireEvent.click(screen.getByRole("button", { name: "Change %" }));
        expect(screen.getByText(/change from start/)).toBeTruthy();
        fireEvent.click(expand);
        expect(screen.queryByText(/change from start/)).toBeNull();
        expect(screen.queryByText("Excluded")).toBeNull();
        fireEvent.click(screen.getByRole("checkbox", { name: "Include failed checks" }));
        expect(screen.getByText("Excluded")).toBeTruthy();
        expect(screen.getByText(/Failed price/)).toBeTruthy();
        expect(screen.getAllByText("+16.4%").length).toBeGreaterThan(0);
        expect(screen.getAllByText(/Latest rate \+23.0%/).length).toBeGreaterThan(0);
    },
);
