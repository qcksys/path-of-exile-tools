function preferenceKey(realm: string) {
    return `market-league-${realm}`;
}

export function rememberLeague(realm: string, league: string) {
    // biome-ignore lint/suspicious/noDocumentCookie: The navigation immediately following this selection must see the new preference.
    document.cookie = `${preferenceKey(realm)}=${encodeURIComponent(league)}; Path=/; SameSite=Lax; Max-Age=${league ? 31536000 : 0}`;
}

/** Explicit links take precedence. An unavailable remembered league falls back to the season default. */
export async function withLeaguePreference<T>(
    request: Request,
    realm: string,
    load: (league: string) => Promise<T>,
    available: (result: T, league: string) => boolean,
) {
    const explicit = new URL(request.url).searchParams.get("league");
    if (explicit && explicit.length <= 100) return load(explicit);
    const key = `${preferenceKey(realm)}=`;
    const saved = request.headers
        .get("cookie")
        ?.split(/;\s*/)
        .find((part) => part.startsWith(key));
    if (saved) {
        let league: string;
        try {
            league = decodeURIComponent(saved.slice(key.length));
        } catch {
            return load("");
        }
        if (league && league.length <= 100) {
            const result = await load(league);
            if (available(result, league)) return result;
        }
    }
    return load("");
}
