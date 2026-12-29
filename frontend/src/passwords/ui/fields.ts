// What every kind of entry is called, and what can be filled in for it.
import type { ItemBody, ItemKind } from "../core/model";

export const KIND_LABEL: Record<string, string> = {
  login: "Login",
  note: "Note",
  card: "Card",
  identity: "Name and address",
  totp: "One-time code",
  passkey: "Passkey",
  apikey: "API key",
  wifi: "Wi-Fi",
  ssh: "SSH key",
  bank: "Bank account",
  document: "Licence or ID",
};

/** The first four are what nearly everybody adds; the rest are under More. */
export const CREATABLE: ItemKind[] = ["login", "card", "document", "note", "wifi", "bank", "identity", "totp", "apikey", "ssh"];

export type FieldDef = { key: keyof ItemBody; label: string; secret?: boolean; area?: boolean; type?: string; hint?: string; mode?: "numeric"; half?: boolean };

export const FIELDS: Partial<Record<ItemKind, FieldDef[]>> = {
  card: [
    { key: "cardNumber", label: "Card number", secret: true, mode: "numeric" },
    { key: "cardExpMonth", label: "Expiry month", mode: "numeric", half: true },
    { key: "cardExpYear", label: "Expiry year", mode: "numeric", half: true },
    { key: "cardCvv", label: "Security code", secret: true, mode: "numeric" },
    { key: "cardholder", label: "Name on card" },
    { key: "cardBrand", label: "Brand" },
  ],
  identity: [
    { key: "firstName", label: "First name", half: true },
    { key: "lastName", label: "Last name", half: true },
    { key: "middleName", label: "Middle name" },
    { key: "email", label: "Email", type: "email" },
    { key: "phone", label: "Phone", type: "tel" },
    { key: "company", label: "Company" },
    { key: "address1", label: "Address" },
    { key: "address2", label: "Address line 2" },
    { key: "city", label: "City", half: true },
    { key: "postcode", label: "Postcode", half: true },
    { key: "state", label: "State", half: true },
    { key: "country", label: "Country", half: true },
  ],
  apikey: [
    { key: "apiKey", label: "Key", secret: true },
    { key: "apiSecret", label: "Secret", secret: true },
  ],
  wifi: [
    { key: "ssid", label: "Network name" },
    { key: "wifiPassword", label: "Password", secret: true },
  ],
  ssh: [
    { key: "sshPublic", label: "Public key", area: true },
    { key: "sshPrivate", label: "Private key", area: true, secret: true },
    { key: "sshFingerprint", label: "Fingerprint" },
  ],
  bank: [
    { key: "bankName", label: "Bank" },
    { key: "accountName", label: "Account name" },
    { key: "accountNumber", label: "Account number", secret: true },
    { key: "routingNumber", label: "BSB or routing number" },
    { key: "iban", label: "IBAN", secret: true },
    { key: "swift", label: "SWIFT" },
  ],
  document: [
    { key: "documentType", label: "Type", hint: "Passport, driver's licence…" },
    { key: "documentNumber", label: "Number", secret: true },
    { key: "expiresOn", label: "Runs out", type: "date" },
  ],
};
