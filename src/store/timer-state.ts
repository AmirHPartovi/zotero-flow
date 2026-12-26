import type { PersistedTimerState } from "../core/timer";

/**
 * Timer persistence (FR-1): one JSON file under `[profile]/zotero-flow/`
 * — the same directory the session log will use (docs/ARCHITECTURE.md
 * §4). Writes are atomic (temp file + rename), so a crash mid-write can
 * never corrupt the checkpoint; a missing or unreadable file simply
 * means "no saved timer".
 */
const STATE_DIR = "zotero-flow";
const STATE_FILE = "timer-state.json";

function stateDir(): string {
  return PathUtils.join(PathUtils.profileDir, STATE_DIR);
}

function statePath(): string {
  return PathUtils.join(stateDir(), STATE_FILE);
}

/**
 * Persist a checkpoint. Passing `null` removes the file (the engine is
 * back to idle — FR-1's reset/dispose cleanup).
 */
export async function saveTimerState(
  state: PersistedTimerState | null,
): Promise<void> {
  const path = statePath();
  if (state === null) {
    await IOUtils.remove(path, { ignoreAbsent: true });
    return;
  }
  await IOUtils.makeDirectory(stateDir(), { ignoreExisting: true });
  await IOUtils.writeJSON(path, state, { tmpPath: `${path}.tmp` });
}

/** Load the checkpoint, or null when there is none (or it is unusable). */
export async function loadTimerState(): Promise<PersistedTimerState | null> {
  try {
    const state = (await IOUtils.readJSON(statePath())) as PersistedTimerState;
    if (state?.schemaVersion === 1) {
      return state;
    }
    return null;
  } catch {
    // Missing, unreadable or corrupt — treat as "no saved timer".
    return null;
  }
}
