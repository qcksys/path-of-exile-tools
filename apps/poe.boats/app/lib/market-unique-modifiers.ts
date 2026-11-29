import { z } from "zod";

export const uniqueRollsSchema = z.object({
    base: z.string(),
    variant: z.string(),
    multipleSlots: z.boolean().optional(),
    jewelSockets: z.number().int().positive().optional(),
    implicit: z.array(z.string()),
    explicit: z.array(z.string()),
});
export type UniqueRolls = z.infer<typeof uniqueRollsSchema>;

export function uniqueNameKey(name: string) {
    return name.trim().replace(/[’‘]/g, "'").toLowerCase();
}

export function uniqueModifierLines(
    definitions: UniqueRolls[],
    base: string | undefined,
    signature: string | undefined,
    corrupted: boolean,
) {
    const bases = definitions.filter(
        (definition) => !base || !definition.base || definition.base === base,
    );
    const labels = signature ? signature.split(" / ") : [];
    const selected = labels.map((label) => bases.filter((entry) => entry.variant === label));
    const matched = selected.length > 0 && selected.every((group) => group.length);
    const groups = matched ? selected : [bases];
    const additional = matched
        ? bases.filter((entry) => entry.multipleSlots && !entry.variant)
        : [];
    const possible = new Set<string>();
    function shared(kind: "implicit" | "explicit") {
        const always = new Set<string>();
        for (const variants of groups) {
            for (const line of variants.flatMap((entry) => entry[kind])) {
                if (variants.every((entry) => entry[kind].includes(line))) always.add(line);
                else possible.add(line);
            }
        }
        for (const entry of additional) for (const line of entry[kind]) possible.add(line);
        for (const line of always) possible.delete(line);
        return [...always];
    }
    const jewelSockets = bases[0]?.jewelSockets;
    return {
        ...(jewelSockets && bases.every((entry) => entry.jewelSockets === jewelSockets)
            ? { jewelSockets }
            : {}),
        implicit: corrupted ? [] : shared("implicit"),
        explicit: shared("explicit"),
        possible: [...possible],
    };
}
