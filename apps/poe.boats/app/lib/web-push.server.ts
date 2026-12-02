// Web Push sending with Web Crypto only: payload encryption per RFC 8291 (aes128gcm,
// RFC 8188) and the VAPID signed token per RFC 8292.
import { z } from "zod";
import type { WebPushSubscription } from "~/schemas/boss-rota-alerts";

const vapidJwkSchema = z.object({
    kty: z.literal("EC"),
    crv: z.literal("P-256"),
    x: z.string().min(1),
    y: z.string().min(1),
    d: z.string().min(1),
});
export type VapidJwk = z.infer<typeof vapidJwkSchema>;
export interface WebPushConfig {
    privateJwk: VapidJwk;
    contact: string;
}
export type WebPushOutcome = "sent" | "gone" | "failed";

const RECORD_SIZE = 4096;
const VAPID_LIFETIME_SECONDS = 12 * 60 * 60;
const text = new TextEncoder();

export function parseVapidJwk(value: string | undefined | null): VapidJwk | null {
    if (!value) return null;
    try {
        const parsed = vapidJwkSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export function base64UrlBytes(value: string) {
    const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
    return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (c) =>
        c.charCodeAt(0),
    );
}
export function bytesBase64Url(bytes: Uint8Array) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
function concat(...parts: Uint8Array[]) {
    const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}

/** The uncompressed P-256 point browsers take as `applicationServerKey`. */
export function vapidPublicKey(jwk: Pick<VapidJwk, "x" | "y">) {
    return bytesBase64Url(
        concat(new Uint8Array([4]), base64UrlBytes(jwk.x), base64UrlBytes(jwk.y)),
    );
}

type Bytes = Uint8Array<ArrayBuffer>;

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, bytes: number) {
    const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
    return new Uint8Array(
        await crypto.subtle.deriveBits(
            { name: "HKDF", hash: "SHA-256", salt, info },
            key,
            bytes * 8,
        ),
    );
}

/**
 * Encrypts one push message as a single aes128gcm record (RFC 8291 section 3.4).
 * `salt` and `serverKeys` exist for the RFC's test vector; production calls generate both.
 */
export async function encryptPushPayload(
    plaintext: Bytes,
    subscription: WebPushSubscription,
    salt: Bytes = crypto.getRandomValues(new Uint8Array(16)),
    serverKeys?: CryptoKeyPair,
) {
    const uaPublic = base64UrlBytes(subscription.keys.p256dh);
    const authSecret = base64UrlBytes(subscription.keys.auth);
    if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length !== 16)
        throw new Error("Invalid push subscription keys.");
    if (plaintext.length > RECORD_SIZE - 103) throw new Error("Push payload is too large.");
    const keys =
        serverKeys ??
        ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
            "deriveBits",
        ])) as CryptoKeyPair);
    const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
    const uaKey = await crypto.subtle.importKey(
        "raw",
        uaPublic,
        { name: "ECDH", namedCurve: "P-256" },
        false,
        [],
    );
    const ecdhSecret = new Uint8Array(
        await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, keys.privateKey, 256),
    );
    const keyInfo = concat(text.encode("WebPush: info\0"), uaPublic, asPublic);
    const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
    const cek = await hkdf(salt, ikm, text.encode("Content-Encoding: aes128gcm\0"), 16);
    const nonce = await hkdf(salt, ikm, text.encode("Content-Encoding: nonce\0"), 12);
    const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
    // 0x02 marks the last record, with no padding after it.
    const ciphertext = new Uint8Array(
        await crypto.subtle.encrypt(
            { name: "AES-GCM", iv: nonce },
            aesKey,
            concat(plaintext, new Uint8Array([2])),
        ),
    );
    const header = new Uint8Array(21);
    header.set(salt, 0);
    new DataView(header.buffer).setUint32(16, RECORD_SIZE);
    header[20] = asPublic.length;
    return concat(header, asPublic, ciphertext);
}

/** The `Authorization: vapid t=…, k=…` value for one push service (RFC 8292). */
export async function vapidAuthorization(
    endpoint: string,
    config: WebPushConfig,
    now = Date.now(),
) {
    const encode = (value: unknown) => bytesBase64Url(text.encode(JSON.stringify(value)));
    const unsigned = `${encode({ typ: "JWT", alg: "ES256" })}.${encode({
        aud: new URL(endpoint).origin,
        exp: Math.floor(now / 1000) + VAPID_LIFETIME_SECONDS,
        sub: config.contact,
    })}`;
    const { kty, crv, x, y, d } = config.privateJwk;
    const key = await crypto.subtle.importKey(
        "jwk",
        { kty, crv, x, y, d },
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"],
    );
    // Web Crypto returns the raw r || s signature that JWS ES256 uses.
    const signature = new Uint8Array(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, text.encode(unsigned)),
    );
    return `vapid t=${unsigned}.${bytesBase64Url(signature)}, k=${vapidPublicKey(config.privateJwk)}`;
}

export async function sendWebPush(
    config: WebPushConfig,
    subscription: WebPushSubscription,
    payload: { title: string; body: string; url: string },
    topic?: string,
): Promise<WebPushOutcome> {
    const response = await fetch(subscription.endpoint, {
        method: "POST",
        headers: {
            authorization: await vapidAuthorization(subscription.endpoint, config),
            "content-encoding": "aes128gcm",
            "content-type": "application/octet-stream",
            ttl: "3600",
            urgency: "normal",
            ...(topic && { topic }),
        },
        body: await encryptPushPayload(text.encode(JSON.stringify(payload)), subscription),
    });
    if (response.ok) return "sent";
    // 404 and 410 mean the browser unsubscribed or the subscription expired.
    return response.status === 404 || response.status === 410 ? "gone" : "failed";
}
