// Shared by the app and scripts/license.mjs, so keep this file free of
// Next.js or "@/" imports.

// No 0/O or 1/I/L, so keys are easy to read and type.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** Random key like TN-7KQ2-M9XD-PA4R-WC3N (about 79 bits of randomness). */
export function generateLicenseKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
  return `TN-${chars.match(/.{4}/g)!.join("-")}`;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function normalizeLicenseKey(key: string): string {
  return key.trim().toUpperCase();
}
