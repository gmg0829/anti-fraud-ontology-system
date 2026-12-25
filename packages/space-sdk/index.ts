// Minimal standalone replacement for the Muse space runtime SDK surface
// this app uses: defineAction + zod re-export + action context types.
// The standalone server (server/src/standalone.ts) supplies ctx at runtime.
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { z } from "zod";

export { z };

export type ActionDb<TSchema extends Record<string, unknown>> =
  BunSQLiteDatabase<TSchema> & {
    batch(queries: PromiseLike<unknown>[]): Promise<unknown[]>;
  };

export interface ActionContext {
  // Returns the Drizzle database handle bound to the app schema.
  db<TSchema extends Record<string, unknown>>(): ActionDb<TSchema>;
  // In the hosted runtime this invalidates client queries server-side.
  // Standalone clients invalidate explicitly after mutations, so this is a no-op.
  invalidateQueries(): void;
}

export interface ActionDefinition<TRequest extends z.ZodType, TResponse extends z.ZodType> {
  description: string;
  request: TRequest;
  response: TResponse;
  handler: (ctx: ActionContext, args: z.infer<TRequest>) => Promise<z.infer<TResponse>>;
}

export type ActionsModule = Record<string, ActionDefinition<any, any>>;

export function defineAction<TRequest extends z.ZodType, TResponse extends z.ZodType>(
  def: ActionDefinition<TRequest, TResponse>,
): ActionDefinition<TRequest, TResponse> {
  return def;
}
