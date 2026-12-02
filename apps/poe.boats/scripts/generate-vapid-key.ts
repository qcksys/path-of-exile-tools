// Prints a new VAPID private key as the JWK that VAPID_PRIVATE_JWK holds. Store it in the
// environment's 1Password item; it is a secret. Replacing it invalidates every browser's
// push subscription, so players re-enable notifications afterwards.
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
]);
const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
process.stdout.write(`${JSON.stringify({ kty, crv, x, y, d })}\n`);

export {};
