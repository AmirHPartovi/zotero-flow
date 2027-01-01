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

// TEMPORARY DIAGNOSTIC — NOT PART OF THE PR. Restricts the run to the
// suites whose title matches, so a CI run can tell which existing suite
// fails on the "Latest stable" leg.
(
  globalThis as unknown as {
    mocha: { grep: (pattern: RegExp) => void };
  }
).mocha.grep(
  /^(interval alarm|commitment mode|daily goal|item & collection linking|session log view|soundscape mixer UI|session tags|the tag manager page|statistics panel|timer UI)/,
);
