/** JSON helpers that never throw on BigInt (gate amountBaseUnits, etc.). */

export function jsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

export function jsonStringifySafe(value: unknown, space: number | string = 2): string {
  return JSON.stringify(value, jsonReplacer, space);
}
