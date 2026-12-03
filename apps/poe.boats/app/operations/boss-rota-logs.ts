import { z } from "zod";
import {
    accountRotaSchema,
    accountRotasSchema,
    deleteRotaInputSchema,
    listRotasInputSchema,
    saveRotaInputSchema,
} from "~/schemas/boss-rota-logs";
import { deleteBossRotaLog, listBossRotaLogs, saveBossRotaLog } from "./boss-rota-logs.server";
import { defineOperation, OkSchema } from "./operation";

const common = {
    family: "boss-rota",
    ui: "/1/boss-rota",
    access: "account",
    method: "post",
    readOnly: false,
} as const;

export const bossRotaLogOperations = [
    defineOperation({
        ...common,
        path: "/logs",
        name: "list_boss_rota_logs",
        method: "get",
        readOnly: true,
        description:
            "List the authenticated account's tracked PoE 1 boss rotas in a league, newest first, optionally for one boss. Each rota keeps its kill count, each drop's chance, starting unit price and recorded count, the entry cost per kill and the Divine Orb rate when it started. Pass a rota's `log` to analyze_boss_rota_log to value it.",
        input: listRotasInputSchema,
        output: accountRotasSchema,
        execute: (input, context) => listBossRotaLogs(context, input),
    }),
    defineOperation({
        ...common,
        path: "/logs/save",
        name: "save_boss_rota_log",
        description:
            "Create or replace a tracked boss rota on the authenticated account by its id. Each drop's count is limited by the kill count: a pool that drops once per kill cannot exceed it. An id that belongs to another account is refused as not found. An account keeps up to 1000 rotas.",
        input: saveRotaInputSchema,
        output: z.object({ rota: accountRotaSchema }),
        execute: (input, context) => saveBossRotaLog(context, input),
    }),
    defineOperation({
        ...common,
        path: "/logs/delete",
        name: "delete_boss_rota_log",
        description:
            "Delete one of the authenticated account's tracked boss rotas. An id the account does not own changes nothing.",
        input: deleteRotaInputSchema,
        output: OkSchema,
        execute: ({ id }, context) => deleteBossRotaLog(context, id),
    }),
];
