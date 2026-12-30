import { BasicTool, unregister } from "zotero-plugin-toolkit";
import { config } from "../../package.json";

export { createZToolkit };

function createZToolkit() {
  const _ztoolkit = new ZoteroFlowToolkit();
  initZToolkit(_ztoolkit);
  return _ztoolkit;
}

function initZToolkit(_ztoolkit: ReturnType<typeof createZToolkit>) {
  const env = __env__;
  _ztoolkit.basicOptions.log.prefix = `[${config.addonName}]`;
  _ztoolkit.basicOptions.log.disableConsole = env === "production";
  _ztoolkit.basicOptions.api.pluginID = config.addonID;
}

/**
 * On-demand toolkit: only `BasicTool` is used (logging through
 * `ztoolkit.log`). The plugin's other surfaces are its own — shortcuts
 * ride XUL keysets (`src/ui/shortcuts.ts`), toasts are `src/ui/toast.ts`
 * — so no toolkit manager module is registered. Add one here only when a
 * real use appears; see the zotero-plugin-toolkit docs.
 */
class ZoteroFlowToolkit extends BasicTool {
  constructor() {
    super();
  }

  /**
   * Unregister everything created by the modules.
   */
  unregisterAll() {
    unregister(this);
  }
}
