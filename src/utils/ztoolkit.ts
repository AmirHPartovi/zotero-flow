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
 * On-demand toolkit: only the modules used by this plugin are bundled.
 *
 * Add modules as the phases land, e.g. for Phase 1: `Keyboard:
 * KeyboardManager` (shortcuts), `ProgressWindow: ProgressWindowHelper`
 * (toasts). See the zotero-plugin-toolkit docs.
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
