import type { z } from 'zod';

export class HttpError extends Error {
  constructor(public statusCode: number, message: string, public details?: string[]) {
    super(message);
  }
}

/** Parse a request body with zod; turn the first problem into a readable 400. */
export function parse<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body);
  if (!r.success) {
    const i = r.error.issues[0];
    const field = i.path.join('.');
    throw new HttpError(400, field ? `${field} ${i.message}` : i.message);
  }
  return r.data;
}
