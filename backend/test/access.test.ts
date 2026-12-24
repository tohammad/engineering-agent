import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { assertVisible, isAdminOnlyRoute, ownerFilter, requireAdmin, visibleTo } from "../src/platform/auth/access.js";
import type { Principal } from "../src/platform/auth/index.js";
import { Auth } from "../src/platform/auth/index.js";
import { isAllowed } from "../src/platform/auth/saml.js";
import { sessionCookie, signSession } from "../src/platform/auth/session.js";
import { normalizeSso, ssoOff } from "../src/platform/auth/settings.js";

const person = (id: string, admin = false): Principal => ({ id, name: id, via: "sso", admin });
const ana = person("ana@example.com");
const ben = person("ben@example.com");
const chief = person("chief@example.com", true);

test("a person sees what they own, and an administrator sees everything", () => {
  assert.equal(visibleTo(ana, "ana@example.com"), true);
  assert.equal(visibleTo(ana, "ANA@Example.com"), true, "the email is compared without case");
  assert.equal(visibleTo(ana, "ben@example.com"), false);
  assert.equal(visibleTo(chief, "ben@example.com"), true);
  assert.equal(visibleTo(chief, undefined), true);
});

test("a record with no owner is for administrators only", () => {
  for (const owner of [undefined, null, "", "  "]) assert.equal(visibleTo(ana, owner), false, `owner ${JSON.stringify(owner)}`);
  assert.equal(visibleTo(chief, ""), true);
});

test("a list is filtered by the caller's own id, and not at all for an administrator", () => {
  assert.equal(ownerFilter(ana), "ana@example.com");
  assert.equal(ownerFilter(chief), undefined);
});

test("someone else's record answers not found, and an admin-only action answers forbidden", () => {
  assert.throws(() => assertVisible(ana, "ben@example.com", "run"), (error: { status: number; message: string }) => error.status === 404 && /No such run/.test(error.message));
  assert.doesNotThrow(() => assertVisible(ben, "ben@example.com"));
  assert.doesNotThrow(() => assertVisible(chief, "ben@example.com"));
  assert.throws(() => requireAdmin(ana), (error: { status: number }) => error.status === 403);
  assert.doesNotThrow(() => requireAdmin(chief));
});

test("the machine-level pages are for administrators; reading the shared settings is open", () => {
  for (const [method, route] of [["GET", "/api/services"], ["POST", "/api/services/start"], ["GET", "/api/services/logs"], ["GET", "/api/workspaces"], ["POST", "/api/workspaces/purge"], ["PUT", "/api/privacy"], ["POST", "/api/stage-models"], ["POST", "/api/intake/pause"]]) {
    assert.equal(isAdminOnlyRoute(method, route), true, `${method} ${route}`);
  }
  for (const [method, route] of [["GET", "/api/privacy"], ["GET", "/api/stage-models"], ["GET", "/api/intake"], ["GET", "/api/runs"], ["POST", "/api/runs"], ["GET", "/api/me"], ["GET", "/api/config"]]) {
    assert.equal(isAdminOnlyRoute(method, route), false, `${method} ${route}`);
  }
});

test("administrators are read from server.sso, lowercased, and need no entry in the allowed lists", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sso-admins-"));
  try {
    // Reuse the certificate the SSO tests make with openssl.
    
    const pem = path.join(dir, "idp.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, "k.key"), "-out", pem, "-subj", "/CN=t", "-days", "30"], { stdio: "ignore" });
    const base = { enabled: true, entity_id: "https://a.example.com/sp", callback_url: "http://localhost:8788/auth/saml/callback", idp_entity_id: "https://sts.windows.net/t/", idp_login_url: "https://login.microsoftonline.com/t/saml2", idp_certs: ["idp.pem"] };
    const env = { SSO_SESSION_SECRET: "x".repeat(40) };
    const settings = normalizeSso({ ...base, allowed_domains: ["example.com"], admins: "Boss@Example.com, other@else.com" }, dir, env);
    assert.deepEqual(settings.admins, ["boss@example.com", "other@else.com"]);
    assert.equal(isAllowed("other@else.com", settings), true, "an administrator is allowed in without being on the lists");
    assert.equal(isAllowed("stranger@else.com", settings), false);
    assert.deepEqual(normalizeSso({ ...base, allowed_domains: ["example.com"], admins: "" }, dir, env).admins, []);
    assert.throws(() => normalizeSso({ ...base, allowed_domains: ["example.com"], admins: ["not-an-email"] }, dir, env), /admins has "not-an-email"/);
    // Only administrators and nobody else listed is still a usable setup.
    assert.deepEqual(normalizeSso({ ...base, admins: ["boss@example.com"] }, dir, env).admins, ["boss@example.com"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a signed-in person is an administrator only when listed, the token and an open server are administrators, and an unauthorized request is nobody", () => {
  const settings = { ...ssoOff, enabled: true, callbackUrl: "http://localhost:8788/auth/saml/callback", sessionSecret: "s".repeat(40), allowedDomains: ["example.com"], admins: ["chief@example.com"] };
  const auth = new Auth(settings, "tok", undefined);
  const cookieFor = (email: string) => `${sessionCookie}=${signSession({ email, name: email, iat: 1, exp: 9_999_999_999 }, settings.sessionSecret)}`;
  const who = (email: string) => {
    const result = auth.authorize({ headers: { cookie: cookieFor(email) }, method: "GET" } as never);
    return "principal" in result ? result.principal : undefined;
  };
  assert.equal(who("chief@example.com")?.admin, true);
  assert.equal(who("Chief@Example.com")?.admin, true, "listed without regard to case");
  assert.equal(who("ana@example.com")?.admin, false);
  const token = auth.authorize({ headers: { authorization: "Bearer tok" }, method: "GET" } as never);
  assert.equal("principal" in token && token.principal.admin, true);
  const open = new Auth(ssoOff, "", undefined).authorize({ headers: {}, method: "GET" } as never);
  assert.equal("principal" in open && open.principal.admin, true);
});
