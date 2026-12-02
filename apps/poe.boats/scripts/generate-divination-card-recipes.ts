import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import exchangeItems from "../public/game-data/market-exchange-items-poe1.json";
import { readTradeStatic, tradeStaticUrl } from "./trade-static";

/**
 * Writes `app/data/divination-card-recipes.json`: each released PoE 1 divination card whose full
 * set pays a fixed amount of one currency exchange item (`<currencyitem>{3x Exalted Orb}`), with
 * the card and reward as trade site exchange IDs. Random rewards (`Currency`, `Fossil`) and names
 * the exchange catalog holds more than once (the Ruthless-only `Delirium Orb`) are left out, as the
 * arbitrage page could not price them.
 */
const cardsSchema = z.record(
    z.string(),
    z.object({
        name: z.string(),
        release_state: z.string(),
        properties: z.object({
            stack_size: z.number().int().nullable(),
            description: z.string().nullable(),
        }),
    }),
);

const cards = cardsSchema.parse(
    JSON.parse(
        await readFile(
            new URL(
                "../../../packages/poe-1-data/data/base_items/DivinationCard.json",
                import.meta.url,
            ),
            "utf8",
        ),
    ),
);
const catalogCounts = new Map<string, number>();
for (const name of Object.values(exchangeItems))
    catalogCounts.set(name, (catalogCounts.get(name) ?? 0) + 1);

const url = tradeStaticUrl("poe1");
const groups = await readTradeStatic(url, "poe.boats divination card recipe generator");
const tradeIds = (cardsGroup: boolean) =>
    new Map(
        groups
            .filter((group) => (group.id === "Cards") === cardsGroup)
            .flatMap((group) => group.entries)
            .filter((entry) => entry.id !== "sep")
            .map((entry) => [entry.text, entry.id]),
    );
const cardIds = tradeIds(true);
const currencyIds = tradeIds(false);
const priced = (name: string) => catalogCounts.get(name) === 1;

const recipes = Object.values(cards)
    .filter((card) => card.release_state === "released")
    .flatMap((card) => {
        const tags = [...(card.properties.description ?? "").matchAll(/<([a-zA-Z]+)>\{([^}]*)\}/g)];
        const stack = card.properties.stack_size;
        const id = cardIds.get(card.name);
        if (tags.length !== 1 || tags[0]![1] !== "currencyitem" || !stack || !id) return [];
        const [, count, name] = tags[0]![2]!.trim().match(/^(?:(\d+)x )?(.+)$/)!;
        const rewardId = currencyIds.get(name!);
        if (!rewardId || !priced(card.name) || !priced(name!)) return [];
        return [
            {
                id,
                name: card.name,
                stack,
                reward: { id: rewardId, name: name!, quantity: Number(count ?? 1) },
            },
        ];
    })
    .sort((a, b) => a.name.localeCompare(b.name));

await writeFile(
    new URL("../app/data/divination-card-recipes.json", import.meta.url),
    `${JSON.stringify(
        {
            sources: ["packages/poe-1-data/data/base_items/DivinationCard.json", url],
            cards: recipes,
        },
        null,
        4,
    )}\n`,
);
console.log(`${recipes.length} cards pay a fixed amount of one currency exchange item`);
