import { z } from "zod";
import { BOSS_ENCOUNTERS, type BossId } from "~/data/boss-encounters";
import { rotaLogSchema } from "~/lib/boss-rota-log";

/** The most tracked rotas one account keeps. */
export const MAX_ACCOUNT_ROTAS = 1000;

export const rotaBossSchema = z.enum(Object.keys(BOSS_ENCOUNTERS) as [BossId, ...BossId[]]);

export const savedRotaSchema = z.object({
    id: z.uuid(),
    startedAt: z.iso.datetime(),
    divine: z.number().positive().nullable().describe("Chaos per Divine Orb when the rota started"),
    log: rotaLogSchema,
});
export type SavedRota = z.infer<typeof savedRotaSchema>;

export const accountRotaSchema = savedRotaSchema.extend({
    league: z.string().max(100),
    boss: rotaBossSchema,
    updatedAt: z.iso.datetime(),
});
export type AccountRota = z.infer<typeof accountRotaSchema>;

export const listRotasInputSchema = z.object({
    league: z.string().min(1).max(100),
    boss: rotaBossSchema.optional().describe("Only this boss's rotas; every boss when omitted"),
});
export const accountRotasSchema = z.object({
    rotas: z.array(accountRotaSchema).describe("Newest started first"),
});
export const saveRotaInputSchema = z.object({
    league: z.string().min(1).max(100),
    boss: rotaBossSchema,
    rota: savedRotaSchema,
});
export const deleteRotaInputSchema = z.object({ id: z.uuid() });
