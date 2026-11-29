import { createContext, useContext } from "react";

export const ItemGameContext = createContext<"poe1" | "poe2" | undefined>(undefined);

export function useItemGame(game?: "poe1" | "poe2") {
    const routeGame = useContext(ItemGameContext);
    return (
        game ??
        routeGame ??
        (typeof window !== "undefined" && window.location.pathname.startsWith("/2/")
            ? "poe2"
            : "poe1")
    );
}
