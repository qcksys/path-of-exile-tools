import { openDatabase } from "../app/db/client";
import { STASH_GAMES } from "../app/db/helpers/stash-game";
import {
    refreshStashMarketPrices,
    relockStashMarketPrices,
} from "../app/db/queries/stash-market-price.queries";

/**
 * Locks the market list prices of a league's market hours stored before ingest locked them, each at
 * its own hour's exchange rates. With --relock, prices locked hours again after the price cell's
 * definition changes: every market's newest listed hour and the price trend's window. Usage:
 * <league> [--relock].
 */
const [league, mode] = process.argv.slice(2);
if (!league) throw new Error("Provide the league.");
if (mode !== undefined && mode !== "--relock") throw new Error(`Unknown option ${mode}.`);
const { DATABASE_URL, DATABASE_DRIVER } = process.env;
if (!DATABASE_URL) throw new Error("DATABASE_URL is not set.");

const { db, close } = await openDatabase(DATABASE_URL, DATABASE_DRIVER);
try {
    for (const game of STASH_GAMES) {
        await (mode ? relockStashMarketPrices : refreshStashMarketPrices)(db, { game, league });
        console.log(`${game}: done`);
    }
} finally {
    await close();
}
