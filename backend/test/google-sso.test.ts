import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { Auth } from "../src/platform/auth/index.js";
import { verifyGoogleIdToken } from "../src/platform/auth/google.js";
import { normalizeSso, ssoOff, type SsoSettings } from "../src/platform/auth/settings.js";
import { parseCookies, sessionCookie } from "../src/platform/auth/session.js";

const secret = "g".repeat(40);
const now = 1_800_000_000;

function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }) as crypto.JsonWebKey & { kid?: string; alg?: string };
  jwk.kid = "test-key";
  jwk.alg = "RS256";
  return { privateKey, jwk };
}

function sign(payload: Record<string, unknown>, key: crypto.KeyObject, kid = "test-key", alg = "RS256") {
  const header = Buffer.from(JSON.stringify({ alg, kid, typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const data = `${header}.${body}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(data), key).toString("base64url");
  return `${data}.${signature}`;
}

const claims = (over: Record<string, unknown> = {}) => ({
  iss: "https://accounts.google.com",
  aud: "client-id",
  exp: now + 600,
  iat: now,
  nonce: "nonce-1",
  email: "me@gmail.com",
  email_verified: true,
  name: "Me",
  ...over,
});

test("a Google identity token is accepted only when Google signed it for this sign-in", () => {
  const { privateKey, jwk } = keyPair();
  const good = verifyGoogleIdToken(sign(claims(), privateKey), { clientId: "client-id", nonce: "nonce-1", certs: [jwk], now });
  assert.deepEqual(good, { email: "me@gmail.com", name: "Me" });

  const refuse = (payload: Record<string, unknown>, pattern: RegExp, token = sign(claims(payload), privateKey)) =>
    assert.throws(() => verifyGoogleIdToken(token, { clientId: "client-id", nonce: "nonce-1", certs: [jwk], now }), pattern);
  refuse({ nonce: "other" }, /different sign-in/);
  refuse({ aud: "someone-else" }, /different application/);
  refuse({ iss: "https://evil.example" }, /not from Google/);
  refuse({ exp: now - 120 }, /expired/);
  refuse({ email_verified: false }, /not verified/);
  refuse({ email: "not-an-email" }, /did not include an email/);
  const none = sign(claims(), privateKey, "test-key", "none").split(".");
  refuse({}, /not signed the way Google/, `${none[0]}.${none[1]}.`);
  const other = keyPair();
  assert.throws(() => verifyGoogleIdToken(sign(claims(), other.privateKey), { clientId: "client-id", nonce: "nonce-1", certs: [jwk], now }), /signature is not valid/);
});

test("Google sign-in can be on by itself, and a Gmail address is the one it allows", () => {
  const settings = normalizeSso({
    enabled: false,
    google: { enabled: true, client_id: "client-id", client_secret_env: "GOOGLE_CLIENT_SECRET", callback_url: "http://localhost:8788/auth/google/callback" },
  }, process.cwd(), { GOOGLE_CLIENT_SECRET: "secret-value", SSO_SESSION_SECRET: secret });
  assert.equal(settings.enabled, true);
  assert.equal(settings.saml, false);
  assert.deepEqual(settings.google?.allowedDomains, ["gmail.com", "googlemail.com"]);
  assert.throws(() => normalizeSso({ enabled: false, google: { enabled: true, client_id: "", callback_url: "http://localhost:8788/auth/google/callback" } }, process.cwd(), { SSO_SESSION_SECRET: secret, GOOGLE_CLIENT_SECRET: "secret-value" }), /client_id is empty/);
  assert.throws(() => normalizeSso({ enabled: false, google: { enabled: true, client_id: "client-id", callback_url: "https://agent.example.com/wrong" } }, process.cwd(), { SSO_SESSION_SECRET: secret, GOOGLE_CLIENT_SECRET: "secret-value" }), /must end with \/auth\/google\/callback/);
  assert.equal(normalizeSso({ enabled: false, google: { enabled: false } }, process.cwd(), {}), ssoOff);
});

test("a person signs in with Google and the application they chose is kept on the session", async () => {
  const settings: SsoSettings = {
    ...ssoOff,
    enabled: true,
    saml: false,
    google: { clientId: "client-id", clientSecret: "secret-value", callbackUrl: "http://localhost:9/auth/google/callback", allowedDomains: ["gmail.com"] },
    sessionSecret: secret,
    sessionHours: 8,
  };
  let email = "me@gmail.com";
  const google = {
    loginUrl: (state: string, nonce: string) => `https://accounts.google.com/o/oauth2/v2/auth?state=${state}&nonce=${nonce}`,
    identify: async (code: string) => {
      assert.equal(code, "the-code");
      return { email, name: "Me" };
    },
  };
  let auth!: Auth;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    void auth.handle(request, response, url);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  settings.google = { ...settings.google!, callbackUrl: `http://localhost:${port}/auth/google/callback` };
  auth = new Auth(settings, "", undefined, () => {}, [{ id: "acme", name: "Sample product" }], google);
  try {
    const start = await fetch(`http://127.0.0.1:${port}/auth/google/login?app=acme&next=/%23services`, { redirect: "manual" });
    assert.equal(start.status, 302);
    const location = new URL(start.headers.get("location")!);
    assert.equal(location.origin, "https://accounts.google.com");
    const state = location.searchParams.get("state")!;
    const done = await fetch(`http://127.0.0.1:${port}/auth/google/callback?code=the-code&state=${state}`);
    assert.equal(done.status, 200, await done.clone().text());
    assert.match(await done.text(), /me@gmail\.com/);
    assert.match(done.headers.getSetCookie().join("\n"), new RegExp(`${sessionCookie}=`));
    const cookie = done.headers.getSetCookie().find((item) => item.startsWith(`${sessionCookie}=`))!.split(";")[0];
    const result = auth.authorize({ headers: { cookie }, method: "GET" } as never);
    assert.equal("principal" in result && result.principal.id, "me@gmail.com");
    assert.equal("principal" in result && result.principal.via, "sso");
    assert.equal("principal" in result && result.principal.applicationId, "acme");

    const refused = await fetch(`http://127.0.0.1:${port}/auth/google/login?next=/`, { redirect: "manual" });
    const refusedState = new URL(refused.headers.get("location")!).searchParams.get("state")!;
    email = "other@elsewhere.com";
    const blocked = await fetch(`http://127.0.0.1:${port}/auth/google/callback?code=the-code&state=${refusedState}`);
    assert.equal(blocked.status, 403);
    assert.equal(parseCookies(blocked.headers.getSetCookie().find((item) => item.startsWith(`${sessionCookie}=`)))[sessionCookie], "");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
