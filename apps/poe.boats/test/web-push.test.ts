import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
    base64UrlBytes,
    bytesBase64Url,
    encryptPushPayload,
    sendWebPush,
    vapidAuthorization,
    vapidPublicKey,
    type WebPushConfig,
} from "~/lib/web-push.server";

// RFC 8291 Appendix A; whitespace in the RFC's wrapped values is removed.
const rfc = {
    plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
    asPublic:
        "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
    asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
    uaPublic:
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
    salt: "DGv6ra1nlYgDCS1FRnbzlw",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
    header: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
    ciphertext: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};
const subscription = {
    endpoint: "https://push.example/sub/1",
    keys: { p256dh: rfc.uaPublic, auth: rfc.auth },
};
const ecdh = { name: "ECDH", namedCurve: "P-256" } as const;

function pointJwk(publicKey: string, d: string) {
    const point = base64UrlBytes(publicKey);
    return {
        kty: "EC",
        crv: "P-256",
        x: bytesBase64Url(point.slice(1, 33)),
        y: bytesBase64Url(point.slice(33)),
        d,
    };
}

/** The browser's side of RFC 8291, to check messages built with a random salt and key. */
async function decryptAsBrowser(body: Uint8Array) {
    const salt = body.slice(0, 16);
    const idLength = body[20]!;
    const asPublic = body.slice(21, 21 + idLength);
    const uaKey = await crypto.subtle.importKey(
        "jwk",
        pointJwk(rfc.uaPublic, rfc.uaPrivate),
        ecdh,
        false,
        ["deriveBits"],
    );
    const asKey = await crypto.subtle.importKey("raw", asPublic, ecdh, false, []);
    const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, uaKey, 256);
    const derive = async (s: BufferSource, ikm: BufferSource, info: BufferSource, n: number) =>
        crypto.subtle.deriveBits(
            { name: "HKDF", hash: "SHA-256", salt: s, info },
            await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]),
            n * 8,
        );
    const text = new TextEncoder();
    const ikm = await derive(
        base64UrlBytes(rfc.auth),
        secret,
        new Uint8Array([
            ...text.encode("WebPush: info\0"),
            ...base64UrlBytes(rfc.uaPublic),
            ...asPublic,
        ]),
        32,
    );
    const cek = await derive(salt, ikm, text.encode("Content-Encoding: aes128gcm\0"), 16);
    const nonce = await derive(salt, ikm, text.encode("Content-Encoding: nonce\0"), 12);
    const plain = new Uint8Array(
        await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: new Uint8Array(nonce) },
            await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]),
            body.slice(21 + idLength),
        ),
    );
    expect(plain.at(-1)).toBe(2);
    return new TextDecoder().decode(plain.slice(0, -1));
}

async function vapidConfig(): Promise<WebPushConfig> {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
    ]);
    const { x, y, d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
    return {
        privateJwk: { kty: "EC", crv: "P-256", x: x!, y: y!, d: d! },
        contact: "https://poe.boats",
    };
}

afterEach(() => vi.unstubAllGlobals());

describe("web push", () => {
    it("matches RFC 8291's encrypted message for its keys and salt", async () => {
        const serverKeys = {
            publicKey: await crypto.subtle.importKey(
                "raw",
                base64UrlBytes(rfc.asPublic),
                ecdh,
                true,
                [],
            ),
            privateKey: await crypto.subtle.importKey(
                "jwk",
                pointJwk(rfc.asPublic, rfc.asPrivate),
                ecdh,
                false,
                ["deriveBits"],
            ),
        };
        const body = await encryptPushPayload(
            base64UrlBytes(rfc.plaintext),
            subscription,
            base64UrlBytes(rfc.salt),
            serverKeys,
        );
        expect(bytesBase64Url(body)).toBe(
            bytesBase64Url(
                new Uint8Array([...base64UrlBytes(rfc.header), ...base64UrlBytes(rfc.ciphertext)]),
            ),
        );
    });

    it("refuses malformed subscription keys", async () => {
        const plaintext = new Uint8Array([1]);
        await expect(
            encryptPushPayload(plaintext, {
                ...subscription,
                keys: { ...subscription.keys, auth: "AAAA" },
            }),
        ).rejects.toThrow("Invalid push subscription keys.");
        await expect(encryptPushPayload(new Uint8Array(4000), subscription)).rejects.toThrow(
            "Push payload is too large.",
        );
    });

    it("signs a VAPID token for the push service's origin", async () => {
        const config = await vapidConfig();
        const now = Date.UTC(2026, 11, 3);
        const header = await vapidAuthorization("https://push.example:8443/sub/1?x=1", config, now);
        const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
        expect(match).not.toBeNull();
        const [, head, claims, signature, k] = match!;
        const json = (part: string) => JSON.parse(new TextDecoder().decode(base64UrlBytes(part)));
        expect(json(head!)).toEqual({ typ: "JWT", alg: "ES256" });
        expect(json(claims!)).toEqual({
            aud: "https://push.example:8443",
            exp: now / 1000 + 12 * 60 * 60,
            sub: "https://poe.boats",
        });
        expect(k).toBe(vapidPublicKey(config.privateJwk));
        const publicKey = await crypto.subtle.importKey(
            "raw",
            base64UrlBytes(k!),
            { name: "ECDSA", namedCurve: "P-256" },
            false,
            ["verify"],
        );
        expect(
            await crypto.subtle.verify(
                { name: "ECDSA", hash: "SHA-256" },
                publicKey,
                base64UrlBytes(signature!),
                new TextEncoder().encode(`${head}.${claims}`),
            ),
        ).toBe(true);
    });

    it("posts an encrypted message the browser can read and reports expired subscriptions", async () => {
        const config = await vapidConfig();
        const fetch = vi.fn(
            async (_url: string, _init: RequestInit) => new Response(null, { status: 201 }),
        );
        vi.stubGlobal("fetch", fetch);
        const payload = {
            title: "Shaper rota above 100c per kill",
            body: "Covens",
            url: "/1/boss-rota",
        };
        expect(await sendWebPush(config, subscription, payload, "boss-rota")).toBe("sent");
        const [url, init] = fetch.mock.calls[0]!;
        expect(url).toBe(subscription.endpoint);
        expect(init.method).toBe("POST");
        expect(init.headers).toMatchObject({
            "content-encoding": "aes128gcm",
            "content-type": "application/octet-stream",
            ttl: "3600",
            urgency: "normal",
            topic: "boss-rota",
        });
        expect(JSON.parse(await decryptAsBrowser(init.body as Uint8Array))).toEqual(payload);
        for (const [status, outcome] of [
            [404, "gone"],
            [410, "gone"],
            [429, "failed"],
            [500, "failed"],
        ] as const) {
            fetch.mockResolvedValueOnce(new Response(null, { status }));
            expect(await sendWebPush(config, subscription, payload)).toBe(outcome);
        }
    });
});
