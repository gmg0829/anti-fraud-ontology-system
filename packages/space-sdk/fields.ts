// Standalone replacement for the SDK's actionFields macro. In the hosted
// runtime this derives input attributes (e.g. maxLength) from the action
// request schemas at build time. Here the known fields are spelled out;
// unknown fields yield no attributes. Server-side zod validation remains
// the source of truth either way.

const FIELD_ATTRS: Record<string, Record<string, { maxLength: number }>> = {
  saveAnnotation: { reason: { maxLength: 500 } },
  saveLifecycle: { reason: { maxLength: 500 } },
  saveOntologyVersion: {
    versionLabel: { maxLength: 32 },
    changeNote: { maxLength: 500 },
  },
};

type FieldAttrs = { maxLength?: number };

export function actionFields<TActions>(): {
  [K in keyof TActions]: Record<string, FieldAttrs>;
} {
  return new Proxy(
    {},
    {
      get(_target, action) {
        const fields = FIELD_ATTRS[String(action)] ?? {};
        return new Proxy(fields, {
          get(target, field) {
            return target[String(field)] ?? {};
          },
        });
      },
    },
  ) as { [K in keyof TActions]: Record<string, FieldAttrs> };
}
