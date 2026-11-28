import { seededRandom } from "../app/lib/crafting-engine";
import { catalog, engine } from "./crafting-fixtures";

export const nnnBase = (name: string, level = 86) =>
    engine.createItem(
        Object.entries(catalog.bases).find(([, value]) => value.name === name)![0],
        level,
    );
const rage = catalog.crafting.essences.find((entry) => entry.name === "Screaming Essence of Rage")!;
const strength = rage.mods["Body Armour"]!;
export const nnnDonor = () =>
    engine.addStartingMod(nnnBase("Necrotic Armour"), strength, seededRandom(1), "essence");
