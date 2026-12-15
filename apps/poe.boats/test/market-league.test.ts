import { expect, it } from "vite-plus/test";
import { activeFirst } from "~/db/queries/market.queries";
import { withLeaguePreference } from "~/lib/market-league";

it("prefers the current softcore challenge in both games and keeps past leagues selectable", () => {
    const seasons = [
        "Standard",
        "Early Access",
        "HC Season",
        "Private (PL123)",
        "Hard",
        "Event",
        "Upcoming",
        "Old",
        "Season",
    ].map((league) => ({ league }));
    const calendar = new Map(
        seasons.map(({ league }) => [
            league,
            {
                league,
                category: league === "Event" ? "event" : "challenge",
                startAt: league === "Upcoming" ? 9e9 : league === "Season" ? 10 : 20,
                endedAt: league === "Old" ? 30 : null,
                rules: league === "Hard" ? ["Hardcore"] : [],
            },
        ]),
    );
    expect(activeFirst(seasons, calendar).map((s) => s.league)).toEqual([
        "Season",
        "Standard",
        "Early Access",
        "HC Season",
        "Hard",
        "Event",
        "Upcoming",
        "Old",
    ]);
    expect(activeFirst(seasons.slice(0, 3), new Map())[0]?.league).toBe("Standard");
    expect(
        activeFirst([...seasons.slice(0, 3), { league: "Challenge" }], new Map())[0]?.league,
    ).toBe("Challenge");
});

it("honours links ahead of each realm's selection and recovers from stale or invalid cookies", async () => {
    const saved = "market-league-pc=Standard; market-league-poe2=Season%20Two";
    function resolve(realm: string, query = "", cookie = saved) {
        const request = new Request(`https://example.test/market${query}`, { headers: { cookie } });
        return withLeaguePreference(
            request,
            realm,
            async (league) => league || "Current",
            (_, league) => ["Standard", "Season Two"].includes(league),
        );
    }
    expect(await resolve("poe2")).toBe("Season Two");
    expect(await resolve("pc")).toBe("Standard");
    expect(await resolve("poe2", "?league=Linked")).toBe("Linked");
    expect(await resolve("xbox")).toBe("Current");
    expect(await resolve("pc", "", "market-league-pc=Missing")).toBe("Current");
    expect(await resolve("pc", "", "market-league-pc=%XX")).toBe("Current");
});
