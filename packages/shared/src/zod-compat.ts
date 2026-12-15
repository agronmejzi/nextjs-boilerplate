import { z } from 'zod';

/**
 * PATCH schema from a create schema: every field optional and no defaults applied.
 * Zod 4 applies `.default()` values inside `.partial()`, which would silently reset
 * fields the client did not send (Zod 3 left them out). Use this instead of `.partial()`
 * for update inputs.
 */
export function patchOf<T extends z.ZodObject>(schema: T): ReturnType<T['partial']> {
  const shape: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(schema.shape as Record<string, z.ZodType>)) {
    let inner: z.ZodType = field;
    while (inner instanceof z.ZodDefault) inner = inner.removeDefault() as z.ZodType;
    shape[key] = inner.optional();
  }
  return z.object(shape) as unknown as ReturnType<T['partial']>;
}
