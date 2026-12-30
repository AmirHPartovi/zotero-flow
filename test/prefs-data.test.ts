import "./globals";
import { assert } from "chai";
import { config } from "../package.json";
import {
  createBackup,
  parseBackup,
  serializeBackup,
} from "../src/store/backup";
import { getPref, snapshotPrefs } from "../src/store/prefs";
import { SessionService } from "../src/store/session-service";
import { sessionDataDir, type SessionRecord } from "../src/store/session-store";
import { getString } from "../src/utils/locale";
import type { DataHost } from "../src/ui/file-dialogs";
import { bindDataSection, runDataAction } from "../src/ui/prefs-data";

/**
 * The preference pane's Data section (FR-13 / #22): the folder path
 * and the four buttons over the shipped markup, with every OS touch —
 * the file dialogs, the restore confirmation, the result notices, the
 * file manager — scripted, and the log pointed at a throwaway
 * directory. The flows themselves (CSV writing, the backup envelope,
 * merge / replace) run for real against IOUtils.
 */

const DIR = PathUtils.join(PathUtils.profileDir, "zotero-flow-test-pane-data");
const MIN = 60_000;

/** A focus record `hoursAgo` before the real now, with a stable id. */
function focus(minutes: number, hoursAgo: number, id: string): SessionRecord {
  const start = new Date(Date.now() - hoursAgo * 60 * MIN);
  return {
    id,
    schemaVersion: 1,
    type: "focus",
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + minutes * MIN).toISOString(),
    plannedMinutes: 25,
    actualMinutes: minutes,
    completed: true,
    broken: false,
    interruptionsMinutes: 0,
    itemId: "",
    itemTitle: "",
    collectionId: "",
    collectionName: "",
    tags: [],
    note: "",
    commitmentMode: false,
  };
}

/** A scripted host: records every call, answers from its script. */
interface Script {
  savePath?: string | null;
  openPath?: string | null;
  mode?: "merge" | "replace" | null;
}

function scriptedHost(script: Script = {}) {
  const calls: string[] = [];
  const alerts: [string, string][] = [];
  const host: DataHost = {
    dialogs: {
      save: async (options) => {
        calls.push(`save:${options.defaultName}`);
        return script.savePath ?? null;
      },
      open: async (options) => {
        calls.push(`open:${options.title}`);
        return script.openPath ?? null;
      },
    },
    confirmRestore: async (text) => {
      calls.push(`confirm:${text.replaceLabel}`);
      return script.mode ?? null;
    },
    alert: (title, text) => {
      alerts.push([title, text]);
    },
    openFolder: (path) => {
      calls.push(`folder:${path}`);
    },
  };
  return { host, calls, alerts };
}

/** The built pane markup, parsed the way Zotero parses panes. */
function paneFragment(win: _ZoteroTypes.MainWindow): DocumentFragment {
  const getContents = (
    Zotero.File as unknown as {
      getContentsFromURL: (url: string) => string;
    }
  ).getContentsFromURL;
  const markup = getContents(
    `chrome://${config.addonRef}/content/preferences.xhtml`,
  );
  const moz = (
    win as unknown as {
      MozXULElement?: {
        parseXULToFragment: (str: string) => DocumentFragment;
      };
    }
  ).MozXULElement;
  if (moz) {
    return moz.parseXULToFragment(markup);
  }
  const parser = new (
    win as unknown as { DOMParser: new () => DOMParser }
  ).DOMParser();
  const parsed = parser.parseFromString(
    `<div xmlns="http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul" xmlns:html="http://www.w3.org/1999/xhtml">${markup}</div>`,
    "application/xml",
  );
  const range = parsed.createRange();
  range.selectNodeContents(parsed.documentElement!);
  return range.extractContents();
}

describe("the pane's Data section (FR-13 / #22)", function () {
  let host: Element;
  let service: SessionService;

  before(async function () {
    await IOUtils.remove(DIR, { ignoreAbsent: true, recursive: true });
    await IOUtils.makeDirectory(DIR, { ignoreExisting: true });
    service = new SessionService({ dir: DIR });
    const win = Zotero.getMainWindows()[0]!;
    const doc = win.document;
    host = (
      doc as Document & { createXULElement?: (tag: string) => Element }
    ).createXULElement!.call(doc, "vbox");
    doc.documentElement!.append(host);
    host.append(win.document.importNode(paneFragment(win), true) as Node);
  });

  after(async function () {
    host?.remove();
    service?.dispose();
    await IOUtils.remove(DIR, { ignoreAbsent: true, recursive: true });
  });

  beforeEach(async function () {
    await IOUtils.remove(DIR, { ignoreAbsent: true, recursive: true });
    await IOUtils.makeDirectory(DIR, { ignoreExisting: true });
  });

  it("binds the folder path and the four buttons over the shipped markup", function () {
    const script = scriptedHost();
    bindDataSection(host, script.host, { service });
    const path = host.querySelector(`#${config.addonRef}-data-path`)!;
    assert.equal(path.textContent, sessionDataDir());
    const labels = [...host.querySelectorAll("[data-flow-action]")].map(
      (button) => [
        button.getAttribute("data-flow-action"),
        button.getAttribute("label"),
      ],
    );
    assert.deepEqual(labels, [
      ["open-folder", getString("prefpane-open-folder")],
      ["export-csv", getString("prefpane-export-csv")],
      ["backup", getString("prefpane-backup")],
      ["restore", getString("prefpane-restore")],
    ]);
    const open = host.querySelector('[data-flow-action="open-folder"]')!;
    open.dispatchEvent(new Event("command"));
    assert.deepEqual(script.calls, [`folder:${sessionDataDir()}`]);
    // Idempotent: a second bind adds no second listener.
    bindDataSection(host, script.host, { service });
    open.dispatchEvent(new Event("command"));
    assert.lengthOf(script.calls, 2);
  });

  it("exports the whole log as CSV through the save dialog", async function () {
    await service.addSession(focus(25, 2, "a"));
    await service.addSession(focus(30, 50 * 24, "b"));
    const script = scriptedHost({
      savePath: PathUtils.join(DIR, "out", "all.csv"),
    });
    await IOUtils.makeDirectory(PathUtils.join(DIR, "out"), {
      ignoreExisting: true,
    });
    await runDataAction("export-csv", script.host, { service });
    assert.match(
      script.calls[0] ?? "",
      /^save:zotero-flow-all-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    const text = await IOUtils.readUTF8(PathUtils.join(DIR, "out", "all.csv"));
    const lines = text.slice(1).trim().split("\r\n");
    assert.equal(lines.length, 3, "header + both months' records");
    assert.deepEqual(script.alerts, [
      [
        getString("export-done-title"),
        getString("export-done-body", {
          args: {
            sessions: getString("stats-sessions-count", { args: { count: 2 } }),
            file: "all.csv",
          },
        }),
      ],
    ]);
    await IOUtils.remove(PathUtils.join(DIR, "out"), {
      recursive: true,
      ignoreAbsent: true,
    });
  });

  it("backs the log and the settings up into one JSON file", async function () {
    await service.addSession(focus(25, 2, "a"));
    const script = scriptedHost({ savePath: PathUtils.join(DIR, "b.json") });
    await runDataAction("backup", script.host, { service });
    const parsed = parseBackup(
      await IOUtils.readUTF8(PathUtils.join(DIR, "b.json")),
    );
    assert.equal(parsed.sessions.length, 1);
    assert.equal(parsed.preferences.focusMinutes, getPref("focusMinutes"));
    assert.deepEqual(
      parsed.preferences,
      snapshotPrefs(),
      "every registered pref, exactly as stored",
    );
    assert.equal(script.alerts[0]?.[0], getString("backup-done-title"));
  });

  it("restores a backup by merge after the confirmation", async function () {
    await service.addSession(focus(25, 2, "a"));
    const backupPath = PathUtils.join(DIR, "in.json");
    await IOUtils.writeUTF8(
      backupPath,
      serializeBackup(
        createBackup(
          [focus(25, 2, "a"), focus(40, 5, "new")],
          {},
          { now: () => new Date() },
        ),
      ),
    );
    const script = scriptedHost({ openPath: backupPath, mode: "merge" });
    await runDataAction("restore", script.host, { service });
    assert.deepEqual(script.calls.slice(0, 2), [
      `open:${getString("backup-open-title")}`,
      `confirm:${getString("restore-replace")}`,
    ]);
    assert.equal((await service.listAll()).length, 2);
    assert.equal(script.alerts[0]?.[0], getString("restore-done-title"));
    assert.equal(
      script.alerts[0]?.[1],
      getString("restore-done-merge", { args: { added: 1, skipped: 1 } }),
    );
  });

  it("restores nothing when the confirmation is cancelled", async function () {
    await service.addSession(focus(25, 2, "a"));
    const backupPath = PathUtils.join(DIR, "in.json");
    await IOUtils.writeUTF8(
      backupPath,
      serializeBackup(createBackup([focus(40, 5, "new")], {})),
    );
    const script = scriptedHost({ openPath: backupPath, mode: null });
    await runDataAction("restore", script.host, { service });
    assert.equal((await service.listAll()).length, 1);
    assert.deepEqual(script.alerts, []);
  });

  it("replaces the log and applies the settings when asked", async function () {
    await service.addSession(focus(25, 2, "a"));
    const backupPath = PathUtils.join(DIR, "in.json");
    await IOUtils.writeUTF8(
      backupPath,
      serializeBackup(
        createBackup(
          [focus(40, 5, "new")],
          { focusMinutes: getPref("focusMinutes") },
          { now: () => new Date() },
        ),
      ),
    );
    const script = scriptedHost({ openPath: backupPath, mode: "replace" });
    await runDataAction("restore", script.host, { service });
    const ids = (await service.listAll()).map((record) => record.id);
    assert.deepEqual(ids, ["new"]);
    assert.match(
      script.alerts[0]?.[1] ?? "",
      /^1 restored\. Your previous log is kept in replaced-/,
    );
    assert.equal(
      getPref("focusMinutes"),
      // The backup carried the current value: replace applied it.
      JSON.parse(await IOUtils.readUTF8(backupPath)).preferences.focusMinutes,
    );
  });

  it("reports a file that is not a backup", async function () {
    const badPath = PathUtils.join(DIR, "bad.json");
    await IOUtils.writeUTF8(badPath, '{"hello": true}');
    const script = scriptedHost({ openPath: badPath });
    await runDataAction("restore", script.host, { service });
    assert.deepEqual(script.alerts, [
      [
        getString("restore-failed-title"),
        getString("restore-problem-not-a-backup"),
      ],
    ]);
    assert.lengthOf(
      script.calls.filter((call) => call.startsWith("confirm:")),
      0,
      "no confirmation for a file that cannot be restored",
    );
  });

  it("writes nothing when a dialog is cancelled", async function () {
    await service.addSession(focus(25, 2, "a"));
    const script = scriptedHost({ savePath: null, openPath: null });
    await runDataAction("export-csv", script.host, { service });
    await runDataAction("backup", script.host, { service });
    await runDataAction("restore", script.host, { service });
    assert.deepEqual(script.alerts, []);
    assert.deepEqual((await IOUtils.getChildren(DIR)).map(PathUtils.filename), [
      "sessions-" + monthKey() + ".jsonl",
    ]);
  });
});

/** The local month key of now (the one file a cancelled flow leaves). */
function monthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}
