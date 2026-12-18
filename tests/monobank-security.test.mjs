import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, createHmac } from "node:crypto";
import {
  clearMonobankPublicKeyCache,
  getMonobankPublicKey,
  invoiceStatusFor,
  monobankPublicKeyFromBase64,
  monobankStatusMatchesInvoice,
  MONOBANK_PUBKEY_URL,
  verifyMonobankSignature,
  verifyMonobankWebhookSignature,
} from "../lib/monobank.ts";

// Official verification example from https://monobank.ua/api-docs/acquiring/dev/webhooks/verify
// (ECDSA SHA-256, ASN.1 DER signature, X.509 public key delivered as base64-encoded PEM).
const OFFICIAL_PUBKEY_B64 = "LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUZrd0V3WUhLb1pJemowQ0FRWUlLb1pJemowREFRY0RRZ0FFQUc1LzZ3NnZubGJZb0ZmRHlYWE4vS29CbVVjTgo3NWJSUWg4MFBhaEdldnJoanFCQnI3OXNSS0JSbnpHODFUZVQ5OEFOakU1c0R3RmZ5Znhub0ZJcmZBPT0KLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0tCg==";
const OFFICIAL_X_SIGN = "MEUCIQC/mVKhi8FKoayul2Mim3E2oaIOCNJk5dEXxTqbkeJSOQIgOM0hsW0qcP2H8iXy1aQYpmY0SJWEaWur7nQXlKDCFxA=";
const OFFICIAL_BODY = "{\n  \"invoiceId\": \"p2_9ZgpZVsl3\",\n  \"status\": \"created\",\n  \"failureReason\": \"string\",\n  \"amount\": 4200,\n  \"ccy\": 980,\n  \"finalAmount\": 4200,\n  \"createdDate\": \"2019-08-24T14:15:22Z\",\n  \"modifiedDate\": \"2019-08-24T14:15:22Z\",\n  \"reference\": \"84d0070ee4e44667b31371d8f8813947\",\n  \"cancelList\": [\n    {\n      \"status\": \"processing\",\n      \"amount\": 4200,\n      \"ccy\": 980,\n      \"createdDate\": \"2019-08-24T14:15:22Z\",\n      \"modifiedDate\": \"2019-08-24T14:15:22Z\",\n      \"approvalCode\": \"662476\",\n      \"rrn\": \"060189181768\",\n      \"extRef\": \"635ace02599849e981b2cd7a65f417fe\"\n    }\n  ]\n}";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  clearMonobankPublicKeyCache();
});

function rotatedKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = publicKey.export({ type: "spki", format: "pem" });
  return { privateKey, keyBase64: Buffer.from(pem, "utf8").toString("base64") };
}

function stubPubkeyFetch(responses) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), token: init?.headers?.["X-Token"] });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify({ key: next }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return calls;
}

test("official Monobank example: ECDSA X-Sign verifies over the raw body bytes", () => {
  const key = monobankPublicKeyFromBase64(OFFICIAL_PUBKEY_B64);
  assert.equal(key.asymmetricKeyType, "ec");
  assert.equal(verifyMonobankSignature(Buffer.from(OFFICIAL_BODY, "utf8"), OFFICIAL_X_SIGN, key), true);
});

test("official example: tampered body, tampered signature or wrong key is rejected", () => {
  const key = monobankPublicKeyFromBase64(OFFICIAL_PUBKEY_B64);
  const body = Buffer.from(OFFICIAL_BODY, "utf8");
  assert.equal(verifyMonobankSignature(Buffer.from(OFFICIAL_BODY.replace("4200", "4201"), "utf8"), OFFICIAL_X_SIGN, key), false);
  assert.equal(verifyMonobankSignature(Buffer.concat([body, Buffer.from(" ")]), OFFICIAL_X_SIGN, key), false);
  const sig = Buffer.from(OFFICIAL_X_SIGN, "base64");
  const bad = Buffer.from(sig); bad[bad.length - 1] ^= 0x01;
  assert.equal(verifyMonobankSignature(body, bad.toString("base64"), key), false);
  assert.equal(verifyMonobankSignature(body, OFFICIAL_X_SIGN.replace("MEUCIQ", "MEUCIw"), key), false);
  const other = rotatedKeyPair();
  assert.equal(verifyMonobankSignature(body, OFFICIAL_X_SIGN, monobankPublicKeyFromBase64(other.keyBase64)), false);
});

test("missing, malformed and old HMAC-style signatures are rejected", () => {
  const key = monobankPublicKeyFromBase64(OFFICIAL_PUBKEY_B64);
  const body = Buffer.from(OFFICIAL_BODY, "utf8");
  assert.equal(verifyMonobankSignature(body, null, key), false);
  assert.equal(verifyMonobankSignature(body, "", key), false);
  assert.equal(verifyMonobankSignature(body, "not base64 !!", key), false);
  assert.equal(verifyMonobankSignature(body, "AAAA", key), false);
  assert.equal(verifyMonobankSignature(new Uint8Array(), OFFICIAL_X_SIGN, key), false);
  const hmac = createHmac("sha256", "acquiring-token").update(body).digest("base64");
  assert.equal(verifyMonobankSignature(body, hmac, key), false);
});

test("public key is fetched from /api/merchant/pubkey with X-Token and cached", async () => {
  const calls = stubPubkeyFetch([OFFICIAL_PUBKEY_B64]);
  const a = await getMonobankPublicKey("test-token");
  const b = await getMonobankPublicKey("test-token");
  assert.equal(a, b);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, MONOBANK_PUBKEY_URL);
  assert.equal(calls[0].url, "https://api.monobank.ua/api/merchant/pubkey");
  assert.equal(calls[0].token, "test-token");
  await getMonobankPublicKey("test-token", true);
  assert.equal(calls.length, 2);
});

test("webhook verification uses the cached key, refreshes once after rotation, then respects the cooldown", async () => {
  const fresh = rotatedKeyPair();
  const calls = stubPubkeyFetch([OFFICIAL_PUBKEY_B64, fresh.keyBase64]);
  const body = Buffer.from('{"invoiceId":"inv-rotated","status":"success"}', "utf8");
  const goodSign = sign("sha256", body, fresh.privateKey).toString("base64");

  // First call caches Monobank's published example key; a signature from the rotated key needs a refresh.
  assert.equal(await verifyMonobankWebhookSignature(body, goodSign, "token"), true);
  assert.equal(calls.length, 2);
  // The refreshed key is cached now.
  assert.equal(await verifyMonobankWebhookSignature(body, goodSign, "token"), true);
  assert.equal(calls.length, 2);
  // Garbage signatures do not trigger more key fetches (cooldown).
  assert.equal(await verifyMonobankWebhookSignature(body, "MEUCIQD0000000000000000000000000000000000000000000000000000000000", "token"), false);
  assert.equal(await verifyMonobankWebhookSignature(body, null, "token"), false);
  assert.equal(calls.length, 2);
});

test("a failed public key fetch surfaces as an error so the route can answer 503", async () => {
  stubPubkeyFetch([new Error("network down")]);
  await assert.rejects(() => getMonobankPublicKey("token"));
  stubPubkeyFetch(["not-base64-pem"]);
  await assert.rejects(() => getMonobankPublicKey("token", true));
});

test("status read back from Monobank must match the stored invoice (amount, currency, reference)", () => {
  const invoice = { id: "11111111-2222-3333-4444-555555555555", amount: 500, currency: "UAH" };
  const good = { invoiceId: "p2_abc", status: "success", amount: 50000, ccy: 980, reference: invoice.id, failureReason: null };
  assert.equal(monobankStatusMatchesInvoice(invoice, good), true);
  assert.equal(monobankStatusMatchesInvoice(invoice, { ...good, reference: null }), true);
  assert.equal(monobankStatusMatchesInvoice(invoice, { ...good, amount: 49999 }), false);
  assert.equal(monobankStatusMatchesInvoice(invoice, { ...good, ccy: 840 }), false);
  assert.equal(monobankStatusMatchesInvoice(invoice, { ...good, reference: "someone-elses-invoice" }), false);
  assert.equal(monobankStatusMatchesInvoice({ ...invoice, currency: "USD" }, good), false);
  // Missing fields from a broken API response never count as a match.
  assert.equal(monobankStatusMatchesInvoice(invoice, { ...good, amount: Number.NaN, ccy: 0, invoiceId: "" }), false);
});

test("hold is not treated as failure; only terminal failure fails the invoice", () => {
  assert.equal(invoiceStatusFor("hold"), "processing");
  assert.equal(invoiceStatusFor("created"), "processing");
  assert.equal(invoiceStatusFor("failure"), "failure");
  assert.equal(invoiceStatusFor("success"), "success");
  assert.equal(invoiceStatusFor("reversed"), "reversed");
  assert.equal(invoiceStatusFor("expired"), "expired");
});
