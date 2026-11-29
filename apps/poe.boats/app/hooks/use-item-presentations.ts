import { useItemGame } from "~/context/item-game";
import { itemPresentationsSchema } from "~/lib/item-presentation";
import { gameCatalog } from "./use-game-catalog";

const useCatalog = gameCatalog("items", itemPresentationsSchema, {});

export function useItemPresentations(game?: "poe1" | "poe2") {
    return useCatalog(useItemGame(game));
}
