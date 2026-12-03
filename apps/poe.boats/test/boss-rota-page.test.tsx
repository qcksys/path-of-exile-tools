// @vitest-environment jsdom
// biome-ignore-all lint/style/useNamingConvention: React Router components use PascalCase.
import {
    act,
    cleanup,
    fireEvent,
    render,
    renderHook,
    screen,
    within,
} from "@testing-library/react";
import { createRoutesStub, RouterContextProvider, useLoaderData } from "react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useBossPace } from "~/components/boss-rota-tracker";
import { dbContext, envContext } from "~/context";
import { createDbConnection } from "~/db/client";
import { findBossStashQuotes } from "~/db/queries/boss-rota.queries";
import { getMarketExchangePrices, getMarketSeasons } from "~/db/queries/market.queries";
import BossRotaPage, { loader } from "~/routes/boss-rota";

vi.mock("~/components/route-error", () => ({ RouteError: () => null }));
vi.mock("~/db/queries/boss-rota.queries", () => ({
    findBossStashQuotes: vi.fn(),
    findBossItemArt: vi.fn().mockResolvedValue(new Map()),
    findBossLeagues: vi.fn().mockResolvedValue([]),
}));
vi.mock("~/db/queries/market.queries", () => ({
    getMarketSeasons: vi.fn(),
    getMarketExchangePrices: vi.fn(),
}));
const session = vi.hoisted(() => ({
    current: { data: null as { user: { id: string } } | null, isPending: false },
}));
vi.mock("~/lib/auth.client", () => ({ authClient: { useSession: () => session.current } }));
afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    session.current = { data: null, isPending: false };
});

const vapidJwk = JSON.stringify({
    kty: "EC",
    crv: "P-256",
    x: "A".repeat(43),
    y: "A".repeat(43),
    d: "A".repeat(43),
});
function stubPush() {
    const subscribe = vi.fn(async () => ({
        toJSON: () => ({
            endpoint: "https://push.example/1",
            keys: { p256dh: "key", auth: "secret" },
        }),
    }));
    vi.stubGlobal("PushManager", class {});
    vi.stubGlobal("Notification", { requestPermission: vi.fn(async () => "granted") });
    vi.stubGlobal("navigator", {
        ...navigator,
        serviceWorker: {
            register: vi.fn(async () => ({})),
            ready: Promise.resolve({ pushManager: { subscribe } }),
            getRegistration: vi.fn(async () => undefined),
        },
    });
    return subscribe;
}

it("inherits each boss's most recent saved time and keeps league overrides and clears after reload", () => {
    localStorage.setItem("boss-rota:pace:Standard", JSON.stringify({ atziri: 75, shaper: 150 }));
    localStorage.setItem("boss-rota:pace:Older", JSON.stringify({ shaper: 120, maven: 60 }));
    localStorage.setItem("boss-rota:pace:Previous", JSON.stringify({ shaper: 90 }));
    localStorage.setItem("boss-rota:pace:Damaged", "invalid");
    localStorage.setItem("boss-rota:pace:Current", JSON.stringify({ elder: 70 }));
    const prior = ["Damaged", "Previous", "Older", "Standard"];
    const current = renderHook(() => useBossPace("Current", prior));
    expect(current.result.current[0]).toEqual({ shaper: 90, maven: 60, atziri: 75, elder: 70 });
    act(() => current.result.current[1]("shaper", 45));
    act(() => current.result.current[1]("maven", null));
    current.unmount();
    expect(JSON.parse(localStorage.getItem("boss-rota:pace:Previous")!)).toEqual({ shaper: 90 });
    const next = renderHook(() => useBossPace("Next", ["Current", ...prior]));
    expect(next.result.current[0]).toEqual({ shaper: 45, maven: null, atziri: 75, elder: 70 });
    act(() => {
        localStorage.setItem(
            "boss-rota:pace:Current",
            JSON.stringify({ shaper: 55, maven: null, elder: 70 }),
        );
        window.dispatchEvent(new Event("storage"));
    });
    expect(next.result.current[0].shaper).toBe(55);
});

function setupRoutes(vapidJwk = "") {
    vi.mocked(getMarketSeasons).mockResolvedValue({
        seasons: [
            { league: "Standard", firstHour: 3600, latestHour: 3600 },
            { league: "New season", firstHour: 7200, latestHour: 7200 },
        ],
        exchangeSeasons: [],
    });
    vi.mocked(getMarketExchangePrices).mockImplementation(async (_, { itemIds }) => ({
        latestHour: 3600,
        unit: "chaos",
        prices: new Map(
            itemIds.map((id) => [id, { price: 2, latestPrice: 2, hour: 3600, units24h: 48 }]),
        ),
    }));
    vi.mocked(findBossStashQuotes).mockResolvedValue(new Map());
    const context = new RouterContextProvider();
    context.set(dbContext, createDbConnection("mysql://user:pass@example.invalid/test"));
    context.set(envContext, { VAPID_PRIVATE_JWK: vapidJwk } as CloudflareBindings);
    const path = "/1/boss-rota/:boss?";
    const Component = () => <BossRotaPage loaderData={useLoaderData()} />;
    return createRoutesStub([
        {
            path,
            loader: ({ request, params }) =>
                loader({
                    request,
                    context,
                    params: { boss: params.boss },
                    pattern: path,
                    url: new URL(request.url),
                }),
            Component,
        },
    ]);
}

it("applies, shares and clears a saved invitation quantity per boss", async () => {
    const Routes = setupRoutes();
    const path = "/1/boss-rota/eater-of-worlds?league=Standard";
    render(<Routes initialEntries={[path]} />);
    const field = await screen.findByRole("spinbutton", { name: "Invitation quantity (%)" });
    expect(field.getAttribute("placeholder")).toBe("Default 70");
    fireEvent.change(field, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
    await screen.findByText(/Additional drop chances use 0%/);
    expect(screen.getByRole("link", { name: "All bosses" }).getAttribute("href")).toContain(
        "eaterQuantity=0",
    );
    cleanup();
    render(<Routes initialEntries={[path]} />);
    await screen.findByText(/Additional drop chances use 0%/);
    fireEvent.change(screen.getByLabelText("Invitation quantity (%)"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
    await screen.findByText(/Additional drop chances use 70%/);
    expect(localStorage.getItem("boss-rota:eaterQuantity")).toBeNull();
    cleanup();
    render(<Routes initialEntries={["/1/boss-rota/uber-eater-of-worlds?league=Standard"]} />);
    await screen.findByText("Uber Eater rota");
    expect(screen.queryByLabelText("Invitation quantity (%)")).toBeNull();
});

it("edits, shares, remembers and resets a boss's drop chances", async () => {
    const Routes = setupRoutes();
    const path = "/1/boss-rota/shaper?league=Standard";
    render(<Routes initialEntries={[path]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit drop chances" }));
    const dyingSun = screen.getByRole("spinbutton", { name: "Dying Sun chance per kill (%)" });
    expect((dyingSun as HTMLInputElement).value).toBe("2");
    // The other Unique Pool drops already take 98%.
    fireEvent.change(dyingSun, { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply chances" }));
    expect(screen.getByRole("button", { name: "Apply chances" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "All bosses" }).getAttribute("href")).not.toContain(
        "chances",
    );
    fireEvent.change(
        screen.getByRole("spinbutton", { name: "Shaper's Touch chance per kill (%)" }),
        {
            target: { value: "52" },
        },
    );
    fireEvent.click(screen.getByRole("button", { name: "Apply chances" }));
    expect(await screen.findByText("Edited · Ledger 2%")).toBeTruthy();
    expect(screen.getByText("Edited · Ledger 55%")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(
        "Edited drop chances apply to Shaper.",
    );
    const href = screen.getByRole("link", { name: "All bosses" }).getAttribute("href")!;
    expect(new URL(href, "https://poe.boats").searchParams.get("chances")).toBe(
        "shaper:Dying Sun=5;shaper:Shaper's Touch=52",
    );
    cleanup();
    render(<Routes initialEntries={[path]} />);
    expect(await screen.findByText("Edited · Ledger 2%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset to Perandus Ledger chances" }));
    await vi.waitFor(() => expect(screen.queryByText("Edited · Ledger 2%")).toBeNull());
    expect(localStorage.getItem("boss-rota:chances")).toBeNull();
});

it("prices entry items and drops at your own prices, shares them and resets them", async () => {
    const Routes = setupRoutes();
    const path = "/1/boss-rota/shaper?league=Standard";
    render(<Routes initialEntries={[path]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit prices" }));
    const hydra = screen.getByRole("spinbutton", {
        name: "Fragment of the Hydra unit price (chaos)",
    });
    const dyingSun = screen.getByRole("spinbutton", { name: "Dying Sun unit price (chaos)" });
    expect((hydra as HTMLInputElement).value).toBe("2");
    expect((dyingSun as HTMLInputElement).value).toBe("");
    fireEvent.change(hydra, { target: { value: "10" } });
    fireEvent.change(dyingSun, { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply prices" }));
    expect(
        await screen.findByText(
            /Your prices replace market quotes for Dying Sun, Fragment of the Hydra\./,
        ),
    ).toBeTruthy();
    expect(screen.getByText("Market 2c")).toBeTruthy();
    expect(screen.getByText("No market price")).toBeTruthy();
    const href = screen.getByRole("link", { name: "All bosses" }).getAttribute("href")!;
    expect(new URL(href, "https://poe.boats").searchParams.get("prices")).toBe(
        "Dying Sun=50;Fragment of the Hydra=10",
    );
    cleanup();
    render(<Routes initialEntries={[path]} />);
    expect(await screen.findByText("Market 2c")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset all to market prices" }));
    await vi.waitFor(() => expect(screen.queryByText("Market 2c")).toBeNull());
    expect(localStorage.getItem("boss-rota:prices")).toBeNull();
});

it("opens a boss breakdown and reprices the requested number of solo kills", async () => {
    const Routes = setupRoutes();
    render(<Routes initialEntries={["/1/boss-rota"]} />);
    const filter = await screen.findByRole("searchbox", { name: "Filter bosses" });
    const shaperTime = screen.getByRole("spinbutton", { name: "Seconds per kill for Shaper" });
    fireEvent.change(shaperTime, { target: { value: "72" } });
    expect(within(screen.getByRole("row", { name: /^Shaper / })).getByText("/hour")).toBeTruthy();
    expect(
        (screen.getByLabelText("Seconds per kill for Uber Shaper") as HTMLInputElement).value,
    ).toBe("");
    fireEvent.change(filter, { target: { value: "Shaper" } });
    fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
    await vi.waitFor(() => expect(screen.queryByRole("link", { name: "Maven" })).toBeNull());
    fireEvent.click(screen.getByRole("link", { name: "Sort by Boss" }));
    await vi.waitFor(() =>
        expect(
            screen.getByRole("columnheader", { name: "Sort by Boss" }).getAttribute("aria-sort"),
        ).toBe("ascending"),
    );
    expect(screen.getByRole("link", { name: "Sort by 100 runs" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("link", { name: "Shaper" }));
    expect(await screen.findByRole("heading", { name: "Shaper rota" })).toBeTruthy();
    expect((screen.getByLabelText("Seconds per kill") as HTMLInputElement).value).toBe("72");
    const unknown = screen.getByRole("row", { name: /Dying Sun/ });
    expect(within(unknown).getByText("2%").style.color).toContain("--chart-5");
    expect(within(unknown).getByText("Unpriced").style.color).toBe("");
    expect(screen.getByRole("heading", { name: "Unique Pool" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Guaranteed" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Additional Drops" })).toBeTruthy();
    const pool = within(screen.getByRole("table", { name: "Unique Pool" }));
    fireEvent.change(pool.getByRole("textbox", { name: "Filter Item" }), {
        target: { value: "Dying" },
    });
    expect(pool.queryByRole("link", { name: "Voidwalker" })).toBeNull();
    expect(pool.getByRole("link", { name: "Dying Sun" })).toBeTruthy();
    expect(
        screen.getByRole("link", { name: "Fragment of the Hydra" }).getAttribute("href"),
    ).toContain("/1/market/exchange/MapFragments/CurrencyShaperFragment4");
    expect(
        screen
            .getByRole("link", { name: "Fragment of the Hydra" })
            .querySelector("[data-item-art]"),
    ).toBeTruthy();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Kills" }), {
        target: { value: "10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
    expect(
        await screen.findByRole("heading", { name: "Expected return for 10 kills" }),
    ).toBeTruthy();
    const summary = screen.getByRole("row", { name: /^Shaper / });
    expect(within(summary).getByTitle("Average net for 10 runs").textContent).toContain("≥ -28.5");
    expect(summary.querySelector('[data-currency="divine"]')).toBeTruthy();
    expect(screen.getAllByText("2 units/h · 48 traded / 24h").length).toBeGreaterThan(0);
    const seconds = screen.getByRole("spinbutton", { name: "Seconds per kill" });
    fireEvent.change(seconds, { target: { value: "90" } });
    fireEvent.blur(seconds);
    fireEvent.click(screen.getByRole("button", { name: "Start a rota" }));
    const add = await screen.findByRole("button", { name: "Add one Fragment of Shape" });
    // A new rota has no kills, so nothing can drop until a kill is logged.
    expect(add.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Log a kill" }));
    fireEvent.click(add);
    expect(screen.getByRole("button", { name: "Remove a kill" }).hasAttribute("disabled")).toBe(
        true,
    );
    const kills = screen.getByRole("spinbutton", { name: "Rota kills" });
    fireEvent.change(kills, { target: { value: "10" } });
    fireEvent.blur(kills);
    expect((kills as HTMLInputElement).value).toBe("10");
    fireEvent.click(add);
    const row = within(screen.getByRole("table", { name: "Recorded drops" })).getByRole("row", {
        name: /Fragment of Shape/,
    });
    expect(within(row).getByText("3 below")).toBeTruthy();
    expect(within(row).getByText("3 below").style.color).toContain("--chart-5");
    expect(within(row).getAllByRole("cell")[1]?.textContent).toContain("2");
    expect(screen.getByText("Logged net").nextElementSibling?.textContent).toContain("-38");
    cleanup();
    render(<Routes initialEntries={["/1/boss-rota/shaper?league=Standard&runs=10&q=Shaper"]} />);
    expect(
        await screen.findByRole("button", { name: "Remove one Fragment of Shape" }),
    ).toBeTruthy();
    expect((screen.getByLabelText("Seconds per kill") as HTMLInputElement).value).toBe("90");
    expect(screen.getByText("Logged net per hour").nextElementSibling?.textContent).toContain(
        "-152",
    );
    expect(screen.getByRole("link", { name: "All bosses" }).getAttribute("href")).toContain(
        "q=Shaper",
    );
    fireEvent.click(screen.getByRole("link", { name: "All bosses" }));
    const saved = await screen.findByLabelText("Seconds per kill for Shaper");
    const tracked = within(screen.getByRole("table", { name: "Tracked rotas" }));
    const shaperRota = tracked.getByRole("row", { name: /Shaper/ });
    expect(within(shaperRota).getAllByRole("cell")[2]?.textContent).toBe("10");
    expect(tracked.getByRole("link", { name: "Shaper" }).getAttribute("href")).toContain(
        "/1/boss-rota/shaper?",
    );
    expect((saved as HTMLInputElement).value).toBe("90");
    fireEvent.change(saved, { target: { value: "0" } });
    fireEvent.blur(saved);
    expect((saved as HTMLInputElement).value).toBe("90");
    fireEvent.change(saved, { target: { value: "" } });
    expect(within(screen.getByRole("row", { name: /^Shaper / })).queryByText("/hour")).toBeNull();
    fireEvent.change(saved, { target: { value: "64" } });
    cleanup();
    render(<Routes initialEntries={["/1/boss-rota/shaper?league=New+season"]} />);
    expect(((await screen.findByLabelText("Seconds per kill")) as HTMLInputElement).value).toBe(
        "64",
    );
    expect(screen.queryByRole("table", { name: "Recorded drops" })).toBeNull();
});

it("hides profit notifications without a server key and asks signed-out players to sign in", async () => {
    stubPush();
    const Unconfigured = setupRoutes();
    render(<Unconfigured initialEntries={["/1/boss-rota?league=Standard"]} />);
    expect(await screen.findByRole("heading", { name: "Boss rota profits" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Profit notifications" })).toBeNull();
    cleanup();
    const Routes = setupRoutes(vapidJwk);
    render(<Routes initialEntries={["/1/boss-rota?league=Standard"]} />);
    const section = await screen.findByRole("region", { name: "Profit notifications" });
    expect(within(section).getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe(
        "/login",
    );
});

it("subscribes this browser and saves the alert with the page's league and quantities", async () => {
    session.current = { data: { user: { id: "owner" } }, isPending: false };
    const subscribe = stubPush();
    const requests: [string, unknown][] = [];
    let state: unknown = { alert: null, devices: 0 };
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
            const body = init?.body ? JSON.parse(String(init.body)) : undefined;
            // The overview lists the signed-in account's tracked rotas.
            if (url.startsWith("/api/v1/boss-rota/logs?")) return Response.json({ rotas: [] });
            if (url.startsWith("/api/")) requests.push([url, body]);
            if (url.endsWith("/alert/save"))
                state = {
                    alert: {
                        ...body,
                        aboveBosses: [],
                        updatedAt: "2026-12-03T00:00:00.000Z",
                    },
                    devices: 1,
                };
            return Response.json(
                url.endsWith("/push/subscribe") ? { alert: null, devices: 1 } : state,
            );
        }),
    );
    const Routes = setupRoutes(vapidJwk);
    render(<Routes initialEntries={["/1/boss-rota?league=Standard&exarchQuantity=80"]} />);
    const section = await screen.findByRole("region", { name: "Profit notifications" });
    expect(await within(section).findByText(/No alert is set/)).toBeTruthy();
    fireEvent.change(within(section).getByLabelText("At least (chaos)"), {
        target: { value: "250" },
    });
    fireEvent.click(within(section).getByRole("button", { name: "Notify me" }));
    expect(
        await within(section).findByText(
            /Notifying when any boss reaches 250c net per kill in Standard\. 1 browser receives it, including this one\./,
        ),
    ).toBeTruthy();
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(requests).toEqual([
        ["/api/v1/boss-rota/alert/get", undefined],
        [
            "/api/v1/boss-rota/push/subscribe",
            { endpoint: "https://push.example/1", keys: { p256dh: "key", auth: "secret" } },
        ],
        [
            "/api/v1/boss-rota/alert/save",
            {
                league: "Standard",
                metric: "perKill",
                thresholdChaos: 250,
                secondsPerKill: {},
                quantities: { exarchQuantity: 80 },
            },
        ],
    ]);
    expect(within(section).getByRole("button", { name: "Update alert" })).toBeTruthy();
});
