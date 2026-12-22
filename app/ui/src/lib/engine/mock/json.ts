/** Any JSON value (the same shape as the protocol's generated `JsonValue`). */
export type JsonValue = number | string | boolean | JsonValue[] | { [key: string]: JsonValue } | null;
