import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { scopedApplications, withApplicationScope } from "../src/platform/auth/application-scope.js";
import zlib from "node:zlib";
import { SignedXml } from "xml-crypto";
import { Auth, safeNext } from "../src/platform/auth/index.js";
import { createSamlClient, identityFromProfile, isAllowed } from "../src/platform/auth/saml.js";
import { parseCookies, sessionCookie, signSession, verifySession } from "../src/platform/auth/session.js";
import { normalizeSso, ssoOff, type SsoSettings } from "../src/platform/auth/settings.js";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sso-"));
const secret = "x".repeat(40);

/** A signing identity like Entra's: a key and a self-signed certificate, written as PEM and as the DER "Raw" download. */
function identityProvider(dir: string, name: string, days = 30) {
  const key = path.join(dir, `${name}.key`);
  const pem = path.join(dir, `${name}.pem`);
  const der = path.join(dir, `${name}.cer`);
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", pem, "-subj", `/CN=Test ${name}`, "-days", String(days)], { stdio: "ignore" });
  execFileSync("openssl", ["x509", "-in", pem, "-outform", "DER", "-out", der], { stdio: "ignore" });
  return { key: fs.readFileSync(key, "utf8"), pem: fs.readFileSync(pem, "utf8"), keyFile: key, pemFile: pem, derFile: der };
}

const raw = (overrides: Record<string, unknown> = {}) => ({
  enabled: true,
  entity_id: "https://agent.example.com/sp",
  callback_url: "http://localhost:8788/auth/saml/callback",
  idp_entity_id: "https://sts.windows.net/tenant-1/",
  idp_login_url: "https://login.microsoftonline.com/tenant-1/saml2",
  allowed_domains: ["acme.com"],
  ...overrides,
});
const env = { SSO_SESSION_SECRET: secret };

test("single sign-on is off unless asked for, and then every setting is checked", () => {
  const dir = temp();
  const idp = identityProvider(dir, "main");
  assert.equal(normalizeSso(undefined, dir, env), ssoOff);
  assert.equal(normalizeSso({ enabled: false }, dir, env), ssoOff);
  const good = normalizeSso(raw({ idp_certs: [path.basename(idp.derFile)] }), dir, env);
  assert.equal(good.enabled, true);
  assert.match(good.idpCerts[0], /BEGIN CERTIFICATE/, "a DER (Raw) certificate is read and kept as PEM");
  assert.equal(good.allowToken, true);
  assert.equal(good.cookieSecure, false, "plain http on localhost");
  assert.ok(good.warnings.some((item) => /plain http/.test(item)));
  const withPem = normalizeSso(raw({ idp_certs: [path.basename(idp.pemFile)], callback_url: "https://agent.example.com/auth/saml/callback" }), dir, env);
  assert.equal(withPem.cookieSecure, true, "https means a Secure cookie");

  const bad = (overrides: Record<string, unknown>, pattern: RegExp, settings: NodeJS.ProcessEnv = env) => assert.throws(() => normalizeSso(raw({ idp_certs: [path.basename(idp.derFile)], ...overrides }), dir, settings), pattern);
  bad({ entity_id: "" }, /entity_id is empty/);
  bad({ idp_login_url: "http://login.example.com" }, /https/);
  bad({ callback_url: "http://agent.example.com/auth/saml/callback" }, /Plain http is allowed only for localhost/);
  bad({ callback_url: "https://agent.example.com/somewhere" }, /must end with \/auth\/saml\/callback/);
  bad({ allowed_domains: [], allowed_emails: [] }, /needs allowed_domains or allowed_emails/);
  bad({ allowed_domains: ["not a domain"] }, /not a domain/);
  bad({ allowed_domains: [], allowed_emails: ["nobody"] }, /not an email address/);
  bad({ signed: "nothing" }, /Use assertion, response, or both/);
  bad({ session_hours: 500 }, /1 to 72/);
  bad({}, /SSO_SESSION_SECRET/, {});
  bad({}, /at least 32 characters/, { SSO_SESSION_SECRET: "short" });
  bad({ idp_certs: [] }, /idp_certs is empty/);
  bad({ idp_certs: ["missing.cer"] }, /not a readable certificate/);
  // A private key is not a certificate, so one cannot be configured by mistake.
  bad({ idp_certs: [path.basename(idp.keyFile)] }, /not a readable certificate/);
  const old = identityProvider(dir, "short", 1);
  assert.throws(() => normalizeSso(raw({ idp_certs: [path.basename(old.pemFile)] }), dir, env, Date.now() + 3 * 86_400_000), /expired on/);
  assert.ok(normalizeSso(raw({ idp_certs: [path.basename(old.pemFile)] }), dir, env).warnings.some((item) => /expires on/.test(item)), "a certificate close to its end is said at startup");
});

test("a session is readable only if it was signed with the secret, and only until it expires", () => {
  const now = 1_800_000_000;
  const value = signSession({ email: "a@b.com", name: "A", iat: now, exp: now + 3600 }, secret);
  assert.equal(verifySession(value, secret, now + 10)?.email, "a@b.com");
  const withApp = signSession({ email: "a@b.com", name: "A", iat: now, exp: now + 3600, applicationId: "acme" }, secret);
  assert.equal(verifySession(withApp, secret, now + 10)?.applicationId, "acme");
  const junkApp = signSession({ email: "a@b.com", name: "A", iat: now, exp: now + 3600, applicationId: "../etc" }, secret);
  assert.equal(verifySession(junkApp, secret, now + 10)?.applicationId, undefined, "an application id that is not a name is dropped");
  assert.equal(verifySession(value, secret, now + 3600), null, "expired");
  assert.equal(verifySession(value, "y".repeat(40), now + 10), null, "another secret");
  const [payload, signature] = value.split(".");
  const forged = Buffer.from(JSON.stringify({ email: "boss@b.com", name: "", iat: now, exp: now + 99999 })).toString("base64url");
  assert.equal(verifySession(`${forged}.${signature}`, secret, now + 10), null, "a changed payload keeps the old signature");
  assert.equal(verifySession(`${payload}.${signature}.x`, secret, now + 10), null);
  assert.equal(verifySession(`${payload}.`, secret, now + 10), null);
  assert.equal(verifySession(undefined, secret), null);
  assert.equal(verifySession("not a session", secret), null);
  assert.deepEqual(parseCookies("a=1; ea_session=abc.def; b=2"), { a: "1", ea_session: "abc.def", b: "2" });
});

test("who may sign in: the list, the domain, and nothing else", () => {
  const rules = { allowedDomains: ["acme.com"], allowedEmails: ["guest@partner.com"] };
  assert.equal(isAllowed("Jane.Doe@Acme.com", rules), true);
  assert.equal(isAllowed("guest@partner.com", rules), true);
  assert.equal(isAllowed("other@partner.com", rules), false);
  assert.equal(isAllowed("x@evil-acme.com", rules), false, "a look-alike domain");
  assert.equal(isAllowed("x@acme.com.evil.io", rules), false);
  assert.equal(isAllowed("not an email", rules), false);
  assert.equal(isAllowed("", { allowedDomains: [], allowedEmails: [] }), false);
});

test("the identity is the email claim, then the user principal name, then an address-shaped NameID", () => {
  const email = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress";
  const upn = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn";
  const profile = (extra: Record<string, unknown>) => ({ issuer: "i", nameID: "opaque-id", nameIDFormat: "persistent", ...extra }) as never;
  assert.deepEqual(identityFromProfile(profile({ [email]: "A@B.com", "http://schemas.microsoft.com/identity/claims/displayname": "Ann B" })), { email: "a@b.com", name: "Ann B" });
  assert.equal(identityFromProfile(profile({ [upn]: "u@b.com" }))!.email, "u@b.com");
  assert.equal(identityFromProfile(profile({ attributes: { [email]: ["m@b.com"] } }))!.email, "m@b.com");
  assert.equal(identityFromProfile(profile({ nameID: "n@b.com" }))!.email, "n@b.com");
  assert.equal(identityFromProfile(profile({})), null, "no address at all");
});

test("after signing in a person is sent only to a page on this site", () => {
  assert.equal(safeNext("/#epics"), "/#epics");
  assert.equal(safeNext("/runs?x=1"), "/runs?x=1");
  for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "", null, undefined, "/ok\r\nSet-Cookie: a=b", "/auth/login", `/${"a".repeat(400)}`]) assert.equal(safeNext(bad as string), "/", String(bad));
});

// --- A pretend Microsoft: signs replies the way Entra does, so the real checks run on real signed XML. ---

const entityId = "https://agent.example.com/sp";
const issuer = "https://sts.windows.net/tenant-1/";

function samlReply(options: { requestId: string; callback: string; key: string; cert: string; email?: string; audience?: string; issuer?: string; notOnOrAfter?: Date; sign?: boolean; inResponseTo?: string; extraAssertionText?: string }) {
  const now = new Date();
  const later = options.notOnOrAfter ?? new Date(now.getTime() + 5 * 60_000);
  const email = options.email ?? "jane.doe@acme.com";
  const id = `_${crypto.randomBytes(8).toString("hex")}`;
  const issuerValue = options.issuer ?? issuer;
  const inResponseTo = options.inResponseTo ?? options.requestId;
  const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${id}" Version="2.0" IssueInstant="${now.toISOString()}" Destination="${options.callback}" InResponseTo="${inResponseTo}"><saml:Issuer>${issuerValue}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status><saml:Assertion ID="${id}" Version="2.0" IssueInstant="${now.toISOString()}"><saml:Issuer>${issuerValue}</saml:Issuer><saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${email}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${inResponseTo}" NotOnOrAfter="${later.toISOString()}" Recipient="${options.callback}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${new Date(now.getTime() - 60_000).toISOString()}" NotOnOrAfter="${later.toISOString()}"><saml:AudienceRestriction><saml:Audience>${options.audience ?? entityId}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AttributeStatement><saml:Attribute Name="http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress"><saml:AttributeValue>${email}</saml:AttributeValue></saml:Attribute><saml:Attribute Name="http://schemas.microsoft.com/identity/claims/displayname"><saml:AttributeValue>Jane Doe</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>${options.extraAssertionText ?? ""}<saml:AuthnStatement AuthnInstant="${now.toISOString()}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement></saml:Assertion></samlp:Response>`;
  if (options.sign === false) return Buffer.from(xml).toString("base64");
  const signer = new SignedXml({ privateKey: options.key, publicCert: options.cert, signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256", canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#" });
  signer.addReference({ xpath: "//*[local-name(.)='Assertion']", transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", "http://www.w3.org/2001/10/xml-exc-c14n#"], digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256" });
  signer.computeSignature(xml, { location: { reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']", action: "after" } });
  return Buffer.from(signer.getSignedXml()).toString("base64");
}

interface Harness {
  auth: Auth;
  base: string;
  settings: SsoSettings;
  idp: ReturnType<typeof identityProvider>;
  start: () => Promise<{ requestId: string; state: string }>;
  post: (form: Record<string, string>, cookie?: string) => Promise<{ status: number; body: string; cookies: string[] }>;
  close: () => Promise<void>;
}

async function harness(overrides: Record<string, unknown> = {}, token = "", applications: Array<{ id: string; name: string }> = []): Promise<Harness> {
  const dir = temp();
  const idp = identityProvider(dir, "idp");
  let base = "";
  // The server must be listening to know its port, and the callback names the port, so the settings are made after.
  let auth!: Auth;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    void auth.handle(request, response, url).then((handled) => {
      if (!handled) {
        const result = auth.authorize(request);
        response.writeHead("principal" in result ? 200 : result.status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(result));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  base = `http://localhost:${port}`;
  const settings = normalizeSso(raw({ callback_url: `${base}/auth/saml/callback`, idp_certs: [path.basename(idp.derFile)], entity_id: entityId, idp_entity_id: issuer, ...overrides }), dir, env);
  auth = Auth.create(settings, token, undefined, applications);
  return {
    auth,
    base,
    settings,
    idp,
    async start() {
      const response = await fetch(`${base}/auth/login?next=/%23epics`, { redirect: "manual" });
      assert.equal(response.status, 302);
      const location = new URL(response.headers.get("location")!);
      const request = zlib.inflateRawSync(Buffer.from(location.searchParams.get("SAMLRequest")!, "base64")).toString();
      return { requestId: /ID="([^"]+)"/.exec(request)![1], state: location.searchParams.get("RelayState")! };
    },
    async post(form, cookie) {
      const response = await fetch(`${base}/auth/saml/callback`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...(cookie ? { Cookie: cookie } : {}) }, body: new URLSearchParams(form).toString() });
      return { status: response.status, body: await response.text(), cookies: response.headers.getSetCookie() };
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const cookieOf = (cookies: string[]) => cookies.find((item) => item.startsWith(`${sessionCookie}=`))?.split(";")[0];

test("a person signs in with a reply Microsoft signed, and gets a session that works until it is taken away", async () => {
  const h = await harness();
  try {
    const { requestId, state } = await h.start();
    const reply = samlReply({ requestId, callback: h.settings.callbackUrl, key: h.idp.key, cert: h.idp.pem });
    const done = await h.post({ SAMLResponse: reply, RelayState: state });
    assert.equal(done.status, 200, done.body);
    assert.match(done.body, /Signed in as jane\.doe@acme\.com/);
    assert.match(done.body, /url=\/#epics/, "sent on to where they were going");
    const cookie = cookieOf(done.cookies)!;
    assert.ok(cookie);
    const header = done.cookies.find((item) => item.startsWith(`${sessionCookie}=`))!;
    assert.match(header, /HttpOnly/);
    assert.match(header, /SameSite=Lax/);
    // The session lets them in; without it they are not.
    const result = h.auth.authorize({ headers: { cookie }, method: "GET" } as never);
    assert.deepEqual("principal" in result && result.principal, { id: "jane.doe@acme.com", name: "Jane Doe", via: "sso", admin: false });
    assert.deepEqual(h.auth.authorize({ headers: {}, method: "GET" } as never), { status: 401, error: "Unauthorized" });
    // A cookie from another secret, or edited, is not accepted.
    const forged = `${sessionCookie}=${signSession({ email: "jane.doe@acme.com", name: "", iat: 1, exp: 9_999_999_999 }, "z".repeat(40))}`;
    assert.deepEqual(h.auth.authorize({ headers: { cookie: forged }, method: "GET" } as never), { status: 401, error: "Unauthorized" });
    // A change must come from this site: a page elsewhere cannot use the cookie.
    assert.deepEqual(h.auth.authorize({ headers: { cookie }, method: "POST" } as never), { status: 403, error: "Cross-site request refused." });
    assert.deepEqual(h.auth.authorize({ headers: { cookie, origin: "https://evil.example" }, method: "POST" } as never), { status: 403, error: "Cross-site request refused." });
    assert.ok("principal" in h.auth.authorize({ headers: { cookie, origin: new URL(h.base).origin }, method: "POST" } as never));
    assert.deepEqual(h.auth.authorize({ headers: { cookie, origin: "http://localhost:5174" }, method: "POST" } as never), { status: 403, error: "Cross-site request refused." }, "the dev server is not trusted unless listed");
  } finally {
    await h.close();
  }
});

test("a reply that is not exactly right is refused, and no session is given", async () => {
  const h = await harness();
  try {
    const other = identityProvider(temp(), "other");
    const cases: Array<[string, (requestId: string, callback: string) => string]> = [
      ["signed with another key", (requestId, callback) => samlReply({ requestId, callback, key: other.key, cert: other.pem })],
      ["not signed at all", (requestId, callback) => samlReply({ requestId, callback, key: h.idp.key, cert: h.idp.pem, sign: false })],
      ["for another audience", (requestId, callback) => samlReply({ requestId, callback, key: h.idp.key, cert: h.idp.pem, audience: "https://someone-else.example/sp" })],
      ["from another issuer", (requestId, callback) => samlReply({ requestId, callback, key: h.idp.key, cert: h.idp.pem, issuer: "https://sts.windows.net/another-tenant/" })],
      ["already expired", (requestId, callback) => samlReply({ requestId, callback, key: h.idp.key, cert: h.idp.pem, notOnOrAfter: new Date(Date.now() - 10 * 60_000) })],
      ["answering a login nobody started", (requestId, callback) => samlReply({ requestId, callback, key: h.idp.key, cert: h.idp.pem, inResponseTo: "_someone_elses_request" })],
    ];
    for (const [why, make] of cases) {
      const { requestId, state } = await h.start();
      const done = await h.post({ SAMLResponse: make(requestId, h.settings.callbackUrl), RelayState: state });
      assert.equal(done.status, 401, why);
      assert.equal(cookieOf(done.cookies), undefined, `${why}: no session`);
      assert.doesNotMatch(done.body, /certificate|signature|issuer|audience/i, `${why}: the page does not say what to forge`);
    }
    // Changing the address after it was signed breaks the signature.
    const { requestId, state } = await h.start();
    const signed = Buffer.from(samlReply({ requestId, callback: h.settings.callbackUrl, key: h.idp.key, cert: h.idp.pem, email: "intern@acme.com" }), "base64").toString().replaceAll("intern@acme.com", "boss@acme.com");
    assert.equal((await h.post({ SAMLResponse: Buffer.from(signed).toString("base64"), RelayState: state })).status, 401, "an edited reply");
    // A login that was never started here.
    const unknown = await h.post({ SAMLResponse: samlReply({ requestId, callback: h.settings.callbackUrl, key: h.idp.key, cert: h.idp.pem }), RelayState: "f".repeat(32) });
    assert.equal(unknown.status, 401);
    const empty = await h.post({});
    assert.equal(empty.status, 401);
  } finally {
    await h.close();
  }
});

test("the same signed reply cannot be used twice", async () => {
  const h = await harness();
  try {
    const { requestId, state } = await h.start();
    const reply = samlReply({ requestId, callback: h.settings.callbackUrl, key: h.idp.key, cert: h.idp.pem });
    assert.equal((await h.post({ SAMLResponse: reply, RelayState: state })).status, 200);
    const again = await h.start();
    // Replayed against a new login, with the old reply.
    assert.equal((await h.post({ SAMLResponse: reply, RelayState: again.state })).status, 401);
    // And against its own login, which has been used up.
    assert.equal((await h.post({ SAMLResponse: reply, RelayState: state })).status, 401);
  } finally {
    await h.close();
  }
});

test("someone Microsoft signs in who is not on the list is told so, and gets no session", async () => {
  const h = await harness();
  try {
    const { requestId, state } = await h.start();
    const reply = samlReply({ requestId, callback: h.settings.callbackUrl, key: h.idp.key, cert: h.idp.pem, email: "stranger@elsewhere.com" });
    const done = await h.post({ SAMLResponse: reply, RelayState: state });
    assert.equal(done.status, 403);
    assert.match(done.body, /stranger@elsewhere\.com/);
    // The only cookie is the one that clears any earlier session; it carries no session.
    assert.equal(cookieOf(done.cookies), `${sessionCookie}=`);
    assert.match(done.cookies.find((item) => item.startsWith(`${sessionCookie}=`))!, /Max-Age=0/);
  } finally {
    await h.close();
  }
});

test("a reply can require the signature on the response instead of the assertion", () => {
  const dir = temp();
  const idp = identityProvider(dir, "main");
  const both = createSamlClient(normalizeSso(raw({ idp_certs: [path.basename(idp.derFile)], signed: "both" }), dir, env));
  assert.equal(typeof both.identify, "function");
});

test("a listed site, such as the console's dev server, may make changes with the cookie, and nothing else", async () => {
  const h = await harness({ allowed_origins: "http://localhost:5174, https://console.example.com" });
  try {
    assert.deepEqual(h.settings.allowedOrigins, ["http://localhost:5174", "https://console.example.com"]);
    const { requestId, state } = await h.start();
    const done = await h.post({ SAMLResponse: samlReply({ requestId, callback: h.settings.callbackUrl, key: h.idp.key, cert: h.idp.pem }), RelayState: state });
    const cookie = cookieOf(done.cookies)!;
    assert.ok("principal" in h.auth.authorize({ headers: { cookie, origin: "http://localhost:5174" }, method: "POST" } as never));
    assert.ok("principal" in h.auth.authorize({ headers: { cookie, origin: "https://console.example.com" }, method: "DELETE" } as never));
    assert.deepEqual(h.auth.authorize({ headers: { cookie, origin: "http://localhost:5175" }, method: "POST" } as never), { status: 403, error: "Cross-site request refused." });
  } finally {
    await h.close();
  }
  const dir = temp();
  const idp = identityProvider(dir, "origins");
  const cert = path.basename(idp.derFile);
  assert.throws(() => normalizeSso(raw({ idp_certs: [cert], allowed_origins: ["http://evil.example.com"] }), dir, env), /must be https/);
  assert.throws(() => normalizeSso(raw({ idp_certs: [cert], allowed_origins: ["not a url"] }), dir, env), /not a web address/);
});

test("the bearer token still works for scripts, unless it is switched off, and the server is not open once sign-in is on", async () => {
  const h = await harness({}, "secret-token");
  try {
    const request = (headers: Record<string, string>, method = "GET") => h.auth.authorize({ headers, method } as never);
    assert.deepEqual(request({ authorization: "Bearer secret-token" }), { principal: { id: "token", name: "API token", via: "token", admin: true } });
    assert.deepEqual(request({ authorization: "Bearer wrong-token" }), { status: 401, error: "Unauthorized" });
    assert.deepEqual(request({ authorization: "Bearer " }), { status: 401, error: "Unauthorized" }, "an empty bearer falls through to the session, which is missing");
    assert.deepEqual(h.auth.publicConfig(), { sso: true, google: false, token: true, open: false, applications: [] });
  } finally {
    await h.close();
  }
  const noToken = await harness({ allow_token: false }, "secret-token");
  try {
    assert.deepEqual(noToken.auth.authorize({ headers: { authorization: "Bearer secret-token" }, method: "GET" } as never), { status: 401, error: "Unauthorized" });
    assert.deepEqual(noToken.auth.publicConfig(), { sso: true, google: false, token: false, open: false, applications: [] });
  } finally {
    await noToken.close();
  }
  const noneSet = await harness({}, "");
  try {
    assert.deepEqual(noneSet.auth.authorize({ headers: {}, method: "GET" } as never), { status: 401, error: "Unauthorized" }, "no token and sign-in on is closed, not open");
  } finally {
    await noneSet.close();
  }
});

test("without single sign-on the server behaves as it did: a token, or open", () => {
  const withToken = Auth.create(ssoOff, "t");
  assert.deepEqual(withToken.authorize({ headers: { authorization: "Bearer t" }, method: "POST" } as never), { principal: { id: "token", name: "API token", via: "token", admin: true } });
  assert.deepEqual(withToken.authorize({ headers: {}, method: "GET" } as never), { status: 401, error: "Unauthorized" });
  const open = Auth.create(ssoOff, "");
  assert.deepEqual(open.authorize({ headers: {}, method: "POST" } as never), { principal: { id: "console", name: "Console", via: "open", admin: true } });
  assert.deepEqual(open.publicConfig(), { sso: false, google: false, token: false, open: true, applications: [] });
});

test("the application chosen at sign-in is kept on the session until sign-out, and an unknown one is refused", async () => {
  const apps = [{ id: "acme", name: "Sample product" }, { id: "sample", name: "Sample" }];
  const h = await harness({}, "", apps);
  try {
    assert.deepEqual(h.auth.publicConfig().applications, apps);
    const unknown = await fetch(`${h.base}/auth/login?app=other`, { redirect: "manual" });
    assert.equal(unknown.status, 400);
    const response = await fetch(`${h.base}/auth/login?next=/%23services&app=acme`, { redirect: "manual" });
    assert.equal(response.status, 302);
    const location = new URL(response.headers.get("location")!);
    const request = zlib.inflateRawSync(Buffer.from(location.searchParams.get("SAMLRequest")!, "base64")).toString();
    const requestId = /ID="([^"]+)"/.exec(request)![1];
    const state = location.searchParams.get("RelayState")!;
    const done = await h.post({ SAMLResponse: samlReply({ requestId, callback: h.settings.callbackUrl, key: h.idp.key, cert: h.idp.pem }), RelayState: state });
    assert.equal(done.status, 200, done.body);
    assert.match(done.body, /working in Sample product/);
    const cookie = cookieOf(done.cookies)!;
    const result = h.auth.authorize({ headers: { cookie }, method: "GET" } as never);
    assert.equal("principal" in result && result.principal.applicationId, "acme");
    const choose = (applicationId: string) => fetch(`${h.base}/auth/application`, { method: "POST", headers: { Origin: new URL(h.base).origin, "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ applicationId }) });
    const switched = await choose("sample");
    assert.equal(switched.status, 409, "another application needs a new sign-in");
    assert.match(((await switched.json()) as { error: string }).error, /Sign out/);
    assert.equal((await choose("acme")).status, 200, "choosing the same one again is harmless");
    const after = h.auth.authorize({ headers: { cookie }, method: "GET" } as never);
    assert.equal("principal" in after && after.principal.applicationId, "acme");
    assert.equal("principal" in after && after.principal.id, "jane.doe@acme.com");
  } finally {
    await h.close();
  }
});

test("sign out clears the cookie, and only from this site", async () => {
  const h = await harness();
  try {
    const refused = await fetch(`${h.base}/auth/logout`, { method: "POST", headers: { Origin: "https://evil.example" } });
    assert.equal(refused.status, 403);
    const ok = await fetch(`${h.base}/auth/logout`, { method: "POST", headers: { Origin: new URL(h.base).origin } });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.getSetCookie()[0], /Max-Age=0/);
  } finally {
    await h.close();
  }
});

test("a request sees only the session's application; work outside a request sees them all", async () => {
  const apps = [{ id: "acme" }, { id: "sample" }];
  assert.deepEqual(scopedApplications(apps), apps);
  await withApplicationScope("sample", async () => {
    await Promise.resolve();
    assert.deepEqual(scopedApplications(apps), [{ id: "sample" }], "kept across awaits in the request");
  });
  assert.deepEqual(withApplicationScope(undefined, () => scopedApplications(apps)), apps, "no session application, no limit");
});
