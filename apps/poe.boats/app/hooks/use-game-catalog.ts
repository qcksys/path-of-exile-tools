import { useEffect, useState } from "react";

type Game = "poe1" | "poe2";

export function gameCatalog<T>(file: string, schema: { parse: (data: unknown) => T }, empty: T) {
    const catalogs = new Map<Game, Promise<T>>();
    return function useGameCatalog(game: Game) {
        const [loaded, setLoaded] = useState<{ game: Game; data: T }>();
        useEffect(() => {
            let active = true;
            let pending = catalogs.get(game);
            if (!pending) {
                pending = fetch(`/game-data/${file}-${game}.json`)
                    .then(async (response) => {
                        if (!response.ok) throw new Error(`Could not load ${file}`);
                        return schema.parse(await response.json());
                    })
                    .catch(() => {
                        catalogs.delete(game);
                        return empty;
                    });
                catalogs.set(game, pending);
            }
            pending.then((data) => {
                if (active) setLoaded({ game, data });
            });
            return () => {
                active = false;
            };
        }, [game]);
        return loaded?.game === game ? loaded.data : empty;
    };
}
