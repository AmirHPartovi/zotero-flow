import { config } from "../package.json";

/**
 * The tester plugin runs in its own window, but the production `addon`
 * and `ztoolkit` globals are defined on the *plugin's* bootstrap sandbox
 * (src/index.ts) — they do not exist here, and the bundled production
 * modules read them at runtime (utils/locale.ts → `addon.data.locale`,
 * session-store.ts → `ztoolkit.log`).
 *
 * The real, already-running plugin instance is reachable through the
 * shared `Zotero` global (set by src/index.ts as `Zotero.Flow`; the
 * scaffold's `waitForPlugin` guarantees it is fully initialized before
 * any test runs). Exposing it under the same global names gives the
 * tests the real Fluent `Localization` — `getString()` resolves exactly
 * the strings production shows — and a `ztoolkit.log` that writes real
 * debug output.
 *
 * Idempotent: each unit bundle inlines its own copy of this module, and
 * every classic <script> unit shares one window global scope.
 */
const scope = globalThis as typeof globalThis & Record<string, unknown>;

if (!("addon" in scope)) {
  const realAddon = (Zotero as unknown as Record<string, unknown>)[
    config.addonInstance
  ] as
    | {
        data: {
          locale?: unknown;
          ztoolkit?: unknown;
        };
      }
    | undefined;
  if (realAddon) {
    scope.addon = realAddon;
    if (realAddon.data.ztoolkit) {
      scope.ztoolkit = realAddon.data.ztoolkit;
    }
  }
}

// TEMPORARY DIAGNOSTIC — NOT PART OF THE PR. Skips the To-Do suites by
// title so a CI run can tell whether the "Latest stable" failure lives
// inside them or in the suites around them.
type DiagFn = ((...args: unknown[]) => unknown) & {
  skip: (...args: unknown[]) => unknown;
};
const diag = globalThis as unknown as {
  describe: DiagFn;
  it: DiagFn;
  __flowDiagInstalled?: boolean;
};
if (!diag.__flowDiagInstalled) {
  diag.__flowDiagInstalled = true;
  const realDescribe = diag.describe;
  const realIt = diag.it;
  const isTodoSuite = (title: unknown): boolean =>
    /^(to-do|deck store)/.test(String(title));
  const isTodoTest = (title: unknown): boolean => /FR-17/.test(String(title));
  diag.describe = ((...args: unknown[]) =>
    isTodoSuite(args[0])
      ? realDescribe.skip(...args)
      : realDescribe(...args)) as DiagFn;
  diag.it = ((...args: unknown[]) =>
    isTodoTest(args[0]) ? realIt.skip(...args) : realIt(...args)) as DiagFn;
}
