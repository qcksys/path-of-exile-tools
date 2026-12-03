import type { z } from "zod";
import * as queries from "~/db/queries/boss-rota-logs.queries";
import type { TBossRotaLogS } from "~/db/schema/boss-rota.log";
import {
    type AccountRota,
    accountRotaSchema,
    MAX_ACCOUNT_ROTAS,
    type saveRotaInputSchema,
} from "~/schemas/boss-rota-logs";
import { OperationError } from "./errors";
import type { OperationContext } from "./operation";

function owner(context: OperationContext) {
    if (!context.caller) throw new OperationError("Authentication required.", 401);
    return context.caller.id;
}

function serialize(row: TBossRotaLogS): AccountRota {
    return accountRotaSchema.parse({
        id: row.id,
        league: row.league,
        boss: row.boss,
        startedAt: row.startedAt.toISOString(),
        divine: row.divine,
        log: row.log,
        updatedAt: row.rowUpdatedAt.toISOString(),
    });
}

export async function listBossRotaLogs(
    context: OperationContext,
    input: { league: string; boss?: string },
) {
    const rows = await queries.listBossRotaLogRows(
        context.db,
        owner(context),
        input.league,
        input.boss,
    );
    return { rotas: rows.map(serialize) };
}

/** Creates a rota or replaces one the caller owns; another account's rota id is refused as missing. */
export async function saveBossRotaLog(
    context: OperationContext,
    { league, boss, rota }: z.infer<typeof saveRotaInputSchema>,
) {
    const userId = owner(context);
    return context.db.transaction(async (db) => {
        const current = await queries.getBossRotaLogRow(db, rota.id, true);
        if (current && current.userId !== userId) throw new OperationError("Rota not found.", 404);
        if (!current && (await queries.countBossRotaLogRows(db, userId)) >= MAX_ACCOUNT_ROTAS)
            throw new OperationError(
                `An account keeps up to ${MAX_ACCOUNT_ROTAS} tracked rotas. Delete old rotas first.`,
                409,
            );
        await queries.upsertBossRotaLogRow(db, {
            id: rota.id,
            userId,
            league,
            boss,
            startedAt: new Date(rota.startedAt),
            divine: rota.divine,
            log: rota.log,
        });
        return { rota: serialize((await queries.getBossRotaLogRow(db, rota.id))!) };
    });
}

export async function deleteBossRotaLog(context: OperationContext, id: string) {
    await queries.deleteBossRotaLogRow(context.db, owner(context), id);
    return { ok: true as const };
}
