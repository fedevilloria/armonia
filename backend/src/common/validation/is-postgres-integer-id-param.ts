import { ValidateBy, type ValidationOptions } from 'class-validator';
import { isPostgresIntegerIdParam } from './postgres-integer';
export function IsPostgresIntegerIdParam(
  options?: ValidationOptions,
): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isPostgresIntegerIdParam',
      validator: { validate: isPostgresIntegerIdParam },
    },
    options,
  );
}
