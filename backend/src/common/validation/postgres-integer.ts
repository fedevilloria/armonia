export const POSTGRES_INTEGER_MAX = 2147483647;
export function isPostgresPositiveInteger(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= POSTGRES_INTEGER_MAX
  );
}
export function isPostgresIntegerIdParam(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !/[^0-9]/.test(value) &&
    isPostgresPositiveInteger(Number(value))
  );
}
