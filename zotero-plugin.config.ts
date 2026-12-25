import { defineConfig } from "zotero-plugin-scaffold";
import pkg from "./package.json";

export default defineConfig({
  source: ["src", "addon"],
  dist: ".scaffold/build",
  name: pkg.config.addonName,
  id: pkg.config.addonID,
  namespace: pkg.config.addonRef,
  // Published by the release pipeline (issue #2): update manifests live on
  // gh-pages, XPIs are attached to GitHub Releases.
  updateURL: `https://{{owner}}.github.io/{{repo}}/${
    pkg.version.includes("-") ? "update-beta.json" : "update.json"
  }`,
  xpiDownloadLink:
    "https://github.com/{{owner}}/{{repo}}/releases/download/v{{version}}/{{xpiName}}.xpi",

  release: {
    github: {
      // The update manifests are published to the `gh-pages` branch by
      // .github/workflows/release.yml (issue #2), so the scaffold's own
      // upload of update*.json to a long-lived release asset is disabled.
      updater: false,
    },
  },

  test: {
    // Wait for the plugin to finish startup (hooks.ts sets
    // addon.data.initialized = true) before running any test.
    waitForPlugin: "() => Zotero.Flow?.data?.initialized === true",
  },

  build: {
    assets: ["addon/**/*.*"],
    define: {
      ...pkg.config,
      author: pkg.author,
      description: pkg.description,
      homepage: pkg.homepage,
      buildVersion: pkg.version,
      buildTime: "{{buildTime}}",
    },
    prefs: {
      prefix: pkg.config.prefsPrefix,
    },
    esbuildOptions: [
      {
        entryPoints: ["src/index.ts"],
        define: {
          __env__: `"${process.env.NODE_ENV}"`,
        },
        bundle: true,
        target: "firefox115",
        outfile: `.scaffold/build/addon/content/scripts/${pkg.config.addonRef}.js`,
      },
    ],
  },
});
