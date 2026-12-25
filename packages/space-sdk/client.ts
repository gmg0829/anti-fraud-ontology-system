// Minimal standalone RPC client: POSTs { action, args } to ./actions
// (served by server/src/standalone.ts) and returns the typed result.
import { QueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type { ActionsModule } from "./index";

export const spaceQueryClient = new QueryClient();

export type ApiRequest<TActions extends ActionsModule, TName extends keyof TActions> =
  z.infer<TActions[TName]["request"]>;

export type ApiResponse<TActions extends ActionsModule, TName extends keyof TActions> =
  z.infer<TActions[TName]["response"]>;

type ActionClient<TActions extends ActionsModule> = {
  [K in keyof TActions]: (
    args: z.infer<TActions[K]["request"]>,
  ) => Promise<z.infer<TActions[K]["response"]>>;
};

export function createActionClient<TActions extends ActionsModule>(): ActionClient<TActions> {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        return async (args: unknown) => {
          const res = await fetch("./actions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: prop, args: args ?? {} }),
          });
          const payload = (await res.json().catch(() => null)) as
            | { result?: unknown; error?: string }
            | null;
          if (!res.ok || !payload || payload.error) {
            throw new Error(payload?.error ?? `Action ${prop} failed: HTTP ${res.status}`);
          }
          return payload.result;
        };
      },
    },
  ) as ActionClient<TActions>;
}
