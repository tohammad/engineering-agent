import { SAML, ValidateInResponseTo, type Profile } from "@node-saml/node-saml";

import type { SsoSettings } from "./settings.js";

export interface Identity {
  email: string;
  name: string;
}

const claim = {
  email: "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress",
  upn: "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn",
  name: "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name",
  displayName: "http://schemas.microsoft.com/identity/claims/displayname",
  given: "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname",
  surname: "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname",
};

const emailShape = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function first(value: unknown): string {
  if (Array.isArray(value)) return first(value[0]);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Who the signed assertion says this is. The email is the email claim, then the user principal name, then the NameID if
 * that looks like an address. Only the verified assertion is read.
 */
export function identityFromProfile(profile: Profile): Identity | null {
  const attributes = (profile.attributes ?? {}) as Record<string, unknown>;
  const pick = (key: string) => first(profile[key]) || first(attributes[key]);
  const candidates = [pick(claim.email), pick("email"), pick("mail"), pick(claim.upn), first(profile.nameID)];
  const email = candidates.map((item) => item.toLowerCase()).find((item) => emailShape.test(item));
  if (!email) return null;
  const name = pick(claim.displayName) || pick(claim.name) || [pick(claim.given), pick(claim.surname)].filter(Boolean).join(" ");
  return { email, name: name && name.toLowerCase() !== email ? name : email.split("@")[0] };
}

/** Whether this address may sign in: it is on the list, its domain is, or it is an administrator. An empty answer is a no. */
export function isAllowed(email: string, settings: Pick<SsoSettings, "allowedDomains" | "allowedEmails"> & { admins?: string[] }) {
  const address = email.trim().toLowerCase();
  if (!emailShape.test(address)) return false;
  return settings.allowedEmails.includes(address) || (settings.admins ?? []).includes(address) || settings.allowedDomains.includes(address.slice(address.lastIndexOf("@") + 1));
}

export interface SamlClient {
  /** The address to send a person to, to sign in. relayState comes back unchanged. */
  loginUrl(relayState: string): Promise<string>;
  /** The identity in a signed reply. Throws when the signature, issuer, audience, time or the request it answers is wrong. */
  identify(form: Record<string, string>): Promise<Identity>;
}

/**
 * The part that checks Microsoft's reply is the node-saml library: XML signatures are not something to write by hand.
 * It is set to require a valid signature from one of the configured certificates, the configured issuer and audience,
 * a reply to a login this server started (so a copied or replayed reply is refused), and a time window.
 */
export function createSamlClient(settings: SsoSettings): SamlClient {
  const saml = new SAML({
    callbackUrl: settings.callbackUrl,
    entryPoint: settings.idpLoginUrl,
    issuer: settings.entityId,
    audience: settings.entityId,
    idpIssuer: settings.idpEntityId,
    idpCert: settings.idpCerts,
    wantAssertionsSigned: settings.signed === "assertion" || settings.signed === "both",
    wantAuthnResponseSigned: settings.signed === "response" || settings.signed === "both",
    validateInResponseTo: ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: 10 * 60_000,
    acceptedClockSkewMs: 60_000,
    maxAssertionAgeMs: 10 * 60_000,
    // Entra answers with the context it used, so asking for a particular one only produces refusals.
    disableRequestedAuthnContext: true,
    identifierFormat: null,
    rejectReplayedAssertions: true,
  } as ConstructorParameters<typeof SAML>[0]);
  return {
    loginUrl: (relayState) => saml.getAuthorizeUrlAsync(relayState, undefined, {}),
    async identify(form) {
      const { profile, loggedOut } = await saml.validatePostResponseAsync(form);
      if (loggedOut || !profile) throw new Error("The reply did not sign anyone in.");
      const identity = identityFromProfile(profile);
      if (!identity) throw new Error("The reply did not include an email address. In Entra, add the email claim (user.mail) to the application's attributes and claims.");
      return identity;
    },
  };
}
