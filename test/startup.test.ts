import { assert } from "chai";
import { config } from "../package.json";

/**
 * Phase 0 acceptance tests — these run inside a live Zotero instance
 * (`npm test` / `zotero-plugin test`), so they double as the CI
 * smoke-install check for issue #2.
 */
describe("startup", function () {
  it("should expose the singleton plugin instance", function () {
    const flow = (Zotero as any)[config.addonInstance];
    assert.isDefined(flow, `Zotero.${config.addonInstance} is not defined`);
    assert.isDefined(flow.hooks, "plugin instance has no hooks");
  });

  it("should finish startup", function () {
    const flow = (Zotero as any)[config.addonInstance];
    assert.isTrue(
      flow?.data?.initialized,
      "plugin did not finish startup (addon.data.initialized !== true)",
    );
  });

  it("should register the placeholder toolbar button in every main window", function () {
    const windows = Zotero.getMainWindows();
    assert.isAtLeast(windows.length, 1, "no main window found");
    for (const win of windows) {
      const button = win.document.getElementById(
        `${config.addonRef}-toolbar-button`,
      );
      assert.isDefined(
        button,
        `toolbar button missing in window ${win.name || "<unnamed>"}`,
      );
    }
  });

  it("should resolve toolbar tooltip from Fluent (i18n acceptance)", function () {
    const win = Zotero.getMainWindows()[0];
    const button = win.document.getElementById(
      `${config.addonRef}-toolbar-button`,
    );
    // The tooltip is set from the `toolbar-tooltip` Fluent message; if
    // localization is broken the raw key would leak through instead.
    assert.match(button?.getAttribute("tooltiptext") ?? "", /Zotero Flow/);
  });
});
