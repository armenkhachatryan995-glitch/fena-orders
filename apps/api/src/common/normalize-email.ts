import { Transform } from 'class-transformer';

/** Emails are stored lowercase; compare them the same way. */
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

/** DTO property decorator: trims and lowercases the value before validation. */
export const NormalizeEmail = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  );
