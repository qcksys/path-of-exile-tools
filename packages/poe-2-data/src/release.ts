import { z } from "zod";
import { dataPackageManifestSchema } from "./schemas.js";

export const game = "poe2";
export const version = "1.0.1-build.2.2";
export const clientBuild = "1.0.1.2.2";
export const manifestSchema = dataPackageManifestSchema.safeExtend({
    game: z.literal(game),
    version: z.literal(version),
    client_build: z.literal(clientBuild),
});
export type Manifest = z.infer<typeof manifestSchema>;
