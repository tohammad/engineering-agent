import { webcrypto } from "node:crypto";

const scope = globalThis as typeof globalThis & { crypto?: Crypto };
if (!scope.crypto) {
  scope.crypto = webcrypto as Crypto;
}
