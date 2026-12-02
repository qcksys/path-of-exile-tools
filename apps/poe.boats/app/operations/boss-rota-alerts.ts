import { z } from "zod";
import {
    bossRotaAlertSettingsSchema,
    bossRotaAlertStateSchema,
    pushSubscriptionSchema,
} from "~/schemas/boss-rota-alerts";
import {
    deleteBossRotaAlert,
    getBossRotaAlert,
    saveBossRotaAlert,
    subscribePush,
    unsubscribePush,
} from "./boss-rota-alerts.server";
import { defineOperation, EmptySchema, OkSchema } from "./operation";

const common = {
    family: "boss-rota",
    ui: "/1/boss-rota",
    access: "account",
    method: "post",
    readOnly: false,
} as const;

export const bossRotaAlertOperations = [
    defineOperation({
        ...common,
        path: "/alert/get",
        name: "get_boss_rota_alert",
        method: "get",
        readOnly: true,
        description:
            "Read the authenticated account's boss rota profit alert and how many browsers receive its push notifications.",
        input: EmptySchema,
        output: bossRotaAlertStateSchema,
        execute: (_, context) => getBossRotaAlert(context),
    }),
    defineOperation({
        ...common,
        path: "/alert/save",
        name: "save_boss_rota_alert",
        description:
            "Create or replace the authenticated account's boss rota profit alert. About every 15 minutes, each PoE 1 boss whose net per kill (or per hour, from the supplied kill times) from priced drops reaches the threshold sends one push notification to the account's subscribed browsers. A boss notifies again only after falling below the threshold. Saving resets that state.",
        input: bossRotaAlertSettingsSchema,
        output: bossRotaAlertStateSchema,
        execute: (input, context) => saveBossRotaAlert(context, input),
    }),
    defineOperation({
        ...common,
        path: "/alert/delete",
        name: "delete_boss_rota_alert",
        description:
            "Turn off the authenticated account's boss rota profit alert. Browser push subscriptions remain.",
        input: EmptySchema,
        output: OkSchema,
        execute: (_, context) => deleteBossRotaAlert(context),
    }),
    defineOperation({
        ...common,
        path: "/push/subscribe",
        name: "subscribe_push_notifications",
        description:
            "Register a browser Web Push subscription (PushSubscription.toJSON()) to receive the authenticated account's notifications. An endpoint already registered to another account moves to this one.",
        input: pushSubscriptionSchema,
        output: bossRotaAlertStateSchema,
        execute: (input, context) => subscribePush(context, input),
    }),
    defineOperation({
        ...common,
        path: "/push/unsubscribe",
        name: "unsubscribe_push_notifications",
        description:
            "Stop sending the authenticated account's notifications to a browser push endpoint it registered.",
        input: z.object({ endpoint: pushSubscriptionSchema.shape.endpoint }),
        output: bossRotaAlertStateSchema,
        execute: ({ endpoint }, context) => unsubscribePush(context, endpoint),
    }),
];
