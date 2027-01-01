import { config } from "../../package.json";
import {
  createBackup,
  readBackupFile,
  writeBackupFile,
  type RestoreReport,
} from "../store/backup";
import { restorePrefs, snapshotPrefs } from "../store/prefs";
import { sessionDataDir } from "../store/session-store";
import { sessionService, type SessionService } from "../store/session-service";
import { deckStore } from "../todo/deck-store";
import { csvDate, csvFileName, writeCsvFile } from "../stats/export";
import { getString } from "../utils/locale";
import type { DataHost } from "./file-dialogs";

/**
 * The preference pane's Data section (FR-13 / #22, UI-UX-DESIGN §2.7):
 * where the data lives ("Open data folder", FR-16), CSV export of the
 * whole log, a JSON backup of the log and the settings, and a restore
 * with its confirmation step. The markup carries four buttons under
 * `data-flow-action`; everything that touches the OS — file dialogs,
 * the restore prompt, result notices, the file manager — sits behind
 * the injected `DataHost` (`zoteroDataHost` in production, a scripted
 * one in the suite), so the flows are tested end to end without a
 * modal in sight.
 */

/** The pane's actions and their labels. */
const ACTION_LABELS = {
  "open-folder": "prefpane-open-folder",
  "export-csv": "prefpane-export-csv",
  backup: "prefpane-backup",
  restore: "prefpane-restore",
} as const;

type DataAction = keyof typeof ACTION_LABELS;

const PROBLEM_MESSAGES = {
  unreadable: "restore-problem-unreadable",
  "invalid-json": "restore-problem-invalid-json",
  "not-a-backup": "restore-problem-not-a-backup",
  "unsupported-version": "restore-problem-unsupported-version",
  "invalid-shape": "restore-problem-invalid-shape",
} as const;

/** "1 session" / "12 sessions". */
function sessionsLabel(count: number): string {
  return getString("stats-sessions-count", { args: { count } });
}

/** A file's name alone — what the result notices show. */
function fileName(path: string): string {
  return PathUtils.filename(path);
}

function failureBody(error: unknown): string {
  return getString("export-failed-body", {
    args: { reason: error instanceof Error ? error.message : String(error) },
  });
}

/**
 * Bind the Data section: the folder path, the four buttons and their
 * flows. Idempotent per root (the ready guard mirrors the pane's).
 */
export interface DataSectionOptions {
  /** The log the flows read and write (tests: a throwaway directory). */
  readonly service?: Pick<SessionService, "listAll" | "restore" | "exclusive">;
}

export function bindDataSection(
  root: Element,
  host: DataHost,
  options: DataSectionOptions = {},
): void {
  const path = root.querySelector(`#${config.addonRef}-data-path`);
  if (path) {
    path.textContent = sessionDataDir();
  }
  for (const button of root.querySelectorAll("[data-flow-action]")) {
    if (button.hasAttribute("data-flow-data-ready")) {
      continue;
    }
    const action = button.getAttribute("data-flow-action") as DataAction | null;
    if (!action || !(action in ACTION_LABELS)) {
      continue;
    }
    button.setAttribute("data-flow-data-ready", "true");
    button.setAttribute("label", getString(ACTION_LABELS[action]));
    button.addEventListener("command", () => {
      void runDataAction(action, host, options);
    });
  }
}

/** One button's flow; every failure becomes a notice, never a throw. */
export async function runDataAction(
  action: DataAction,
  host: DataHost,
  options: DataSectionOptions = {},
): Promise<void> {
  const service = options.service ?? sessionService;
  try {
    switch (action) {
      case "open-folder":
        host.openFolder(sessionDataDir());
        return;
      case "export-csv":
        await exportAllCsv(service, host);
        return;
      case "backup":
        await backup(service, host);
        return;
      case "restore":
        await restore(service, host);
        return;
    }
  } catch (error) {
    if (error instanceof Error || typeof error === "string") {
      host.alert(
        getString(
          action === "backup" ? "backup-failed-title" : "export-failed-title",
        ),
        failureBody(error),
      );
      return;
    }
    throw error;
  }
}

/** The whole log as one CSV file. */
async function exportAllCsv(
  service: Pick<SessionService, "listAll">,
  host: DataHost,
): Promise<void> {
  const sessions = await service.listAll();
  const now = new Date();
  const path = await host.dialogs.save({
    title: getString("stats-export-title"),
    defaultName: csvFileName("all", now),
    filterTitle: getString("export-filter-csv"),
    filterPattern: "*.csv",
  });
  if (path === null) {
    return;
  }
  await writeCsvFile(path, sessions);
  host.alert(
    getString("export-done-title"),
    getString("export-done-body", {
      args: { sessions: sessionsLabel(sessions.length), file: fileName(path) },
    }),
  );
}

/** The log and the settings as one JSON file. */
async function backup(
  service: Pick<SessionService, "listAll">,
  host: DataHost,
): Promise<void> {
  const sessions = await service.listAll();
  const decks = await deckStore.list();
  const result = await writeBackupFile(
    createBackup(sessions, snapshotPrefs(), { decks }),
    host.dialogs,
  );
  if (result.path === null) {
    return;
  }
  host.alert(
    getString("backup-done-title"),
    getString("backup-done-body", {
      args: {
        sessions: sessionsLabel(sessions.length),
        file: fileName(result.path),
      },
    }),
  );
}

/** Pick a backup, confirm the policy, restore behind the write tail. */
async function restore(
  service: Pick<SessionService, "restore">,
  host: DataHost,
): Promise<void> {
  const picked = await readBackupFile(host.dialogs);
  if (picked === null) {
    return;
  }
  if (!picked.ok) {
    host.alert(
      getString("restore-failed-title"),
      getString(PROBLEM_MESSAGES[picked.problem]),
    );
    return;
  }
  const { backup: parsed } = picked;
  const mode = await host.confirmRestore({
    title: getString("restore-title"),
    body: getString("restore-text", {
      args: {
        sessions: sessionsLabel(parsed.sessions.length),
        date: csvDate(new Date(parsed.exportedAt)),
      },
    }),
    replaceLabel: getString("restore-replace"),
  });
  if (mode === null) {
    return;
  }
  // Replace applies the settings; merge leaves them alone.
  const report: RestoreReport = await service.restore(
    parsed,
    mode,
    mode === "replace" ? restorePrefs : undefined,
  );
  host.alert(
    getString("restore-done-title"),
    report.mode === "merge"
      ? getString("restore-done-merge", {
          args: { added: report.added, skipped: report.skipped },
        })
      : getString("restore-done-replace", {
          args: {
            count: report.added,
            folder: fileName(report.previousLogDir ?? sessionDataDir()),
          },
        }),
  );
}
