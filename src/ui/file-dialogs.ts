/**
 * The system file dialogs behind export, backup and restore (FR-13 /
 * #22), behind an injectable interface: the production host wraps
 * Zotero's own `FilePicker` (the promise-returning wrapper around
 * nsIFilePicker that is identical on Zotero 7 and 11) and the prompt
 * service; the acceptance suite scripts a host instead, so nothing in
 * the export flow opens a modal dialog under CI.
 */

export interface SaveDialogOptions {
  readonly title: string;
  /** The pre-filled file name (without the picker's own extension). */
  readonly defaultName: string;
  /** The filter's label, e.g. "CSV files". */
  readonly filterTitle: string;
  /** The filter's pattern, e.g. "*.csv". */
  readonly filterPattern: string;
}

export interface OpenDialogOptions {
  readonly title: string;
  readonly filterTitle: string;
  readonly filterPattern: string;
}

export interface FileDialogHost {
  /** A save dialog: the chosen path, or null when cancelled. */
  save(options: SaveDialogOptions): Promise<string | null>;
  /** An open dialog: the chosen path, or null when cancelled. */
  open(options: OpenDialogOptions): Promise<string | null>;
}

/** What `Zotero.FilePicker` offers (not in zotero-types — kept local). */
interface PickerLike {
  init(parent: Window, title: string, mode: number): void;
  appendFilter(title: string, pattern: string): void;
  show(): Promise<number>;
  defaultString: string;
  defaultExtension: string;
  file: string;
  readonly modeOpen: number;
  readonly modeSave: number;
  readonly returnOK: number;
  readonly returnReplace: number;
}

function pickerClass(): (new () => PickerLike) | null {
  const zotero = Zotero as unknown as { FilePicker?: new () => PickerLike };
  return typeof zotero.FilePicker === "function" ? zotero.FilePicker : null;
}

/**
 * The production host for a window: Zotero's file pickers, parented to
 * `win` (null = the currently active window). A missing picker API
 * (not a Zotero we know) cancels every dialog rather than throwing.
 */
export function zoteroFileDialogHost(win: Window | null): FileDialogHost {
  // The picker needs a real parent window (it reads the browsing
  // context); a null one falls back to the first main window.
  const parent =
    win ?? ((Zotero.getMainWindows?.() ?? [])[0] as Window | undefined) ?? null;
  return {
    async save(options: SaveDialogOptions): Promise<string | null> {
      const Picker = pickerClass();
      if (!Picker || !parent) {
        return null;
      }
      const picker = new Picker();
      picker.init(parent, options.title, picker.modeSave);
      picker.appendFilter(options.filterTitle, options.filterPattern);
      picker.defaultString = options.defaultName;
      picker.defaultExtension = options.defaultName.split(".").pop() ?? "";
      const result = await picker.show();
      return result === picker.returnOK || result === picker.returnReplace
        ? picker.file
        : null;
    },
    async open(options: OpenDialogOptions): Promise<string | null> {
      const Picker = pickerClass();
      if (!Picker || !parent) {
        return null;
      }
      const picker = new Picker();
      picker.init(parent, options.title, picker.modeOpen);
      picker.appendFilter(options.filterTitle, options.filterPattern);
      const result = await picker.show();
      return result === picker.returnOK ? picker.file : null;
    },
  };
}

/** What the prompt service offers for a restore confirmation. */
interface PromptLike {
  /** True on OK; `checkState.value` is the checkbox's final state. */
  confirmCheck(
    parent: Window | null,
    title: string,
    text: string,
    checkLabel: string,
    checkState: { value: boolean },
  ): boolean;
  alert(parent: Window | null, title: string, text: string): void;
}

function promptService(): PromptLike | null {
  const services = (
    globalThis as typeof globalThis & { Services?: { prompt?: PromptLike } }
  ).Services;
  return services?.prompt ?? null;
}

/** The texts a restore confirmation shows (localized by the caller). */
export interface RestorePromptText {
  readonly title: string;
  readonly body: string;
  readonly replaceLabel: string;
}

/**
 * Everything the preference pane's Data section needs from the host
 * (FR-13): the file dialogs, the restore confirmation, a result notice
 * and the way to show the data folder in the file manager. The
 * acceptance suite scripts one; the pane gets `zoteroDataHost`.
 */
export interface DataHost {
  readonly dialogs: FileDialogHost;
  /**
   * The confirmation step: "merge" (OK, box unticked), "replace" (OK,
   * box ticked) or null (cancelled — nothing may be touched).
   */
  confirmRestore(text: RestorePromptText): Promise<"merge" | "replace" | null>;
  /** A result notice in the pane's own window. */
  alert(title: string, text: string): void;
  /** Show the data folder in the OS file manager. */
  openFolder(path: string): void;
}

/**
 * The production host for a window: Zotero's file pickers and prompts
 * parented to `win`, `Zotero.File.reveal` for the folder. A missing
 * picker or prompt API (not a Zotero we know) cancels the dialog in
 * question rather than throwing.
 */
export function zoteroDataHost(win: Window | null): DataHost {
  const dialogs = zoteroFileDialogHost(win);
  return {
    dialogs,
    async confirmRestore(text) {
      const prompt = promptService();
      if (!prompt) {
        return null;
      }
      const checkState = { value: false };
      const ok = prompt.confirmCheck(
        win,
        text.title,
        text.body,
        text.replaceLabel,
        checkState,
      );
      return ok ? (checkState.value ? "replace" : "merge") : null;
    },
    alert(title, text) {
      promptService()?.alert(win, title, text);
    },
    openFolder(path) {
      const file = (
        Zotero as unknown as {
          File?: { reveal?: (p: string) => Promise<void> };
        }
      ).File;
      if (typeof file?.reveal === "function") {
        void file.reveal(path).catch((error: unknown) => {
          ztoolkit.log(`Could not open the data folder: ${String(error)}`);
        });
      }
    },
  };
}
