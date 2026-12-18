import type { TDatabase } from "~/db/client";
import { withLeaguePreference } from "~/lib/market-league";
import { getExchangeRankings } from "~/operations/exchange-ranking.server";
import { rankingInput } from "~/schemas/exchange-ranking";

export async function loadRankingPage(db: TDatabase, request: Request, poe2: boolean) {
    const query = new URL(request.url).searchParams;
    const parsed = rankingInput.safeParse({
        ...Object.fromEntries(query),
        days: query.get("hold") ?? undefined,
        hour: query.get("hour") || undefined,
        timing: query.get("timing") || undefined,
        endHour: query.get("endHour") || undefined,
        realm: poe2 ? "poe2" : (query.get("realm") ?? "pc"),
    });
    if (!parsed.success || (!poe2 && parsed.data.realm === "poe2"))
        throw new Response("Invalid ranking settings", { status: 400 });
    const input = parsed.data;
    const result = await withLeaguePreference(
        request,
        input.realm,
        (league) => getExchangeRankings(db, { ...input, league }),
        (data, league) => data.seasons.some((s) => s.league === league),
    );
    return { input: { ...input, league: result.league }, result };
}
