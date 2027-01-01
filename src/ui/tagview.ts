import {
  colorForTag,
  countTagUsage,
  listTagEntries,
  pickAutoColor,
  readTagColors,
  writeTagColors,
  type TagEntry,
  type TagUsage,
} from "../store/tags";
import type { SessionRecord } from "../store/session-store";
import { getString } from "../utils/locale";
import { htmlEl, icon } from "./dom";
import { showFlowToast } from "./toast";

/**
 * The tag manager page (FR-9 / UI-UX-DESIGN.md §2.8): the popover's
 * fourth page and the one global tag list. A tag becomes global the
 * moment the plugin uses it — typed into the timer's chips, adopted
 * from a suggestion, worn by a logged session — and this page lists
 * every one of them: the palette's tags with the number of logged
 * sessions wearing each, plus every tag the log carries that the
 * palette does not name yet (a legacy or restored session's tag). A row
 * per tag — its color swatch, its name, its usage, a rename and a
 * delete — and an add row closes the page.
 *
 * The palette (the `tagColors` pref) stays the FR-12/13 color contract
 * and nothing else: every write goes through `writeTagColors`, so the
 * popover chips, the log view and the dashboard (which read the pref
 * live) follow at once.
 *
 * Renaming and deleting may also touch the log. The log is behind the
 * injected `service` (production: the session service; a scripted table
 * in the suite) and the two questions — "rename it on past sessions
 * too?", "remove it from past sessions too?" — behind the injected
 * `dialogs` (production: `Services.prompt`; scripted in the suite). A
 * delete never deletes a session: at most it drops the tag from the
 * sessions that carry it, and only when the user says so. Pure DOM +
 * the sources, no Zotero APIs — the same code runs everywhere.
 */

/** The manager's log surface; the production `SessionService` satisfies it. */
export interface TagLogSource {
  /** The whole log — the usage counts are derived from it in one pass. */
  listAll(): Promise<SessionRecord[]>;
  /** How many logged sessions carry `tag`, in any spelling. */
  countTag(tag: string): Promise<number>;
  /** Rename a tag on every logged session that carries it. */
  renameTag(from: string, to: string): Promise<number>;
  /** Remove a tag from every logged session that carries it. */
  removeTag(tag: string): Promise<number>;
}

/** The OS touches of the tag flows, injectable for the suite. */
export interface TagDialogs {
  /** "Also rename this tag on its N logged sessions?" */
  confirmRenamePast(from: string, to: string, count: number): Promise<boolean>;
  /** "Also remove this tag from its N logged sessions?" */
  confirmRemovePast(name: string, count: number): Promise<boolean>;
  /** A result or problem notice — never a throw. */
  notice(text: string): void;
}

/**
 * The production dialogs: the two questions over `Services.prompt`
 * (feature-detected — no prompt surface means the palette-only path),
 * the notices through the popover's own calm toast.
 */
export function popoverTagDialogs(win: _ZoteroTypes.MainWindow): TagDialogs {
  const prompt = (
    globalThis as unknown as {
      Services?: {
        prompt?: {
          confirm?: (win: Window, title: string, text: string) => boolean;
        };
      };
    }
  ).Services?.prompt;
  return {
    async confirmRenamePast(from, to, count) {
      const ask = prompt?.confirm;
      if (!ask) {
        return false; // no prompt surface: the palette-only path
      }
      return ask.call(
        prompt,
        win,
        getString("tags-confirm-rename-title"),
        getString("tags-confirm-rename", { args: { from, to, count } }),
      );
    },
    async confirmRemovePast(name, count) {
      const ask = prompt?.confirm;
      if (!ask) {
        return false;
      }
      return ask.call(
        prompt,
        win,
        getString("tags-confirm-remove-title"),
        getString("tags-confirm-remove", { args: { name, count } }),
      );
    },
    notice(text) {
      showFlowToast({
        win,
        title: getString("tags-notice-title"),
        body: text,
      });
    },
  };
}

export interface TagViewOptions {
  doc: Document;
  /** The log behind the counts and the rename / delete flows; null = the palette alone. */
  service?: TagLogSource | null;
  /** The two questions and the notices; unscripted in production. */
  dialogs: TagDialogs;
  /** Told after a rename, so the popover's live chips follow the new name. */
  onRenamed?(from: string, to: string): void;
}

export interface TagViewUI {
  /** The tag manager page — the popover's fourth page. */
  readonly view: HTMLElement;
  /** Re-read the palette and the log, then re-render. */
  sync(): Promise<void>;
}

/** Two spellings of one tag (FR-9's rule: color and identity ignore case). */
function sameTag(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}

/**
 * Build the tag manager page. The popover switches to it with
 * `showView("tags")`, which calls `sync()`.
 */
export function createTagView(options: TagViewOptions): TagViewUI {
  const { doc, service = null, dialogs } = options;

  /** The log's tag counts (the last sync's read). */
  let usage: TagUsage = new Map();
  /** False when the counts could not be read — rows then carry no count. */
  let usageKnown = false;

  // ------------------------------------------------------------------
  // DOM
  // ------------------------------------------------------------------

  const view = htmlEl(doc, "div", { class: "flow-view flow-view-tags" });

  const backButton = htmlEl(doc, "button", {
    class: "flow-btn-ghost",
    type: "button",
    title: getString("mixer-back"),
    "aria-label": getString("mixer-back"),
    "data-flow-action": "back",
  });
  backButton.append(icon(doc, "chevronLeft", 16));
  const closeButton = htmlEl(doc, "button", {
    class: "flow-btn-ghost",
    type: "button",
    title: getString("control-close"),
    "aria-label": getString("control-close"),
    "data-flow-action": "close",
  });
  closeButton.append(icon(doc, "close", 16));
  view.append(
    htmlEl(
      doc,
      "div",
      { class: "flow-popover-header" },
      backButton,
      htmlEl(
        doc,
        "div",
        { class: "flow-popover-title" },
        getString("tags-title"),
      ),
      closeButton,
    ),
    htmlEl(doc, "div", { class: "flow-tags-hint" }, getString("tags-hint")),
  );

  const body = htmlEl(doc, "div", { class: "flow-tags-body" });
  view.append(body);

  const newInput = htmlEl(doc, "input", {
    class: "flow-tags-new",
    type: "text",
    placeholder: getString("tags-new-placeholder"),
    "aria-label": getString("tags-new-placeholder"),
    "data-flow-tag-action": "new",
  }) as HTMLInputElement;
  const addButton = htmlEl(
    doc,
    "button",
    {
      class: "flow-tags-add",
      type: "button",
      "data-flow-tag-action": "add",
    },
    getString("tags-add"),
  );
  view.append(
    htmlEl(doc, "div", { class: "flow-tags-footer" }, newInput, addButton),
  );

  // ------------------------------------------------------------------
  // Events — one delegated listener for the page's own actions; back /
  // close still bubble to the popover's data-flow-action switch.
  // ------------------------------------------------------------------

  view.addEventListener("click", (event) => {
    const target = event.target as Element;
    const action = target
      .closest("[data-flow-tag-action]")
      ?.getAttribute("data-flow-tag-action");
    const name =
      target
        .closest("[data-flow-tag-row]")
        ?.getAttribute("data-flow-tag-row") ?? "";
    switch (action) {
      case "add":
        add();
        return;
      case "rename":
        if (name) {
          startRename(name);
        }
        return;
      case "delete":
        if (name) {
          void remove(name);
        }
        return;
      default:
        return;
    }
  });
  newInput.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      add();
    }
  });

  // ------------------------------------------------------------------
  // The list
  // ------------------------------------------------------------------

  /** The name another palette entry already uses (any spelling), if any — `except` itself excluded. */
  const takenBy = (name: string, except = ""): string | null => {
    for (const key of Object.keys(readTagColors())) {
      if (key !== except && sameTag(key, name)) {
        return key;
      }
    }
    return null;
  };

  function renderList(): void {
    const entries = listTagEntries(readTagColors(), usage);
    if (entries.length === 0) {
      body.replaceChildren(
        htmlEl(
          doc,
          "div",
          { class: "flow-tags-empty" },
          getString("tags-empty"),
        ),
      );
      return;
    }
    body.replaceChildren(...entries.map((entry) => rowOf(entry)));
  }

  function rowOf(entry: TagEntry): HTMLElement {
    const row = htmlEl(doc, "div", {
      class: "flow-tag-row",
      "data-flow-tag-row": entry.name,
    });
    const colorLabel = getString("tags-color-label", {
      args: { name: entry.name },
    });
    const swatch = htmlEl(doc, "input", {
      class: "flow-tag-swatch",
      type: "color",
      value: entry.color,
      "aria-label": colorLabel,
      title: colorLabel,
      "data-flow-tag-action": "recolor",
    }) as HTMLInputElement;
    swatch.addEventListener("input", () => {
      recolor(entry.name, swatch.value);
    });
    row.append(
      swatch,
      htmlEl(doc, "span", { class: "flow-tag-name" }, entry.name),
    );
    if (usageKnown) {
      row.append(
        htmlEl(
          doc,
          "span",
          { class: "flow-tag-count" },
          entry.count > 0
            ? getString("tags-count", { args: { count: entry.count } })
            : getString("tags-unused"),
        ),
      );
    }
    row.append(
      htmlEl(
        doc,
        "button",
        {
          class: "flow-tag-action",
          type: "button",
          title: getString("tags-rename-of", { args: { name: entry.name } }),
          "data-flow-tag-action": "rename",
        },
        getString("tags-rename"),
      ),
      htmlEl(
        doc,
        "button",
        {
          class: "flow-tag-action flow-tag-action-delete",
          type: "button",
          title: getString("tags-delete-of", { args: { name: entry.name } }),
          "data-flow-tag-action": "delete",
        },
        getString("tags-delete"),
      ),
    );
    return row;
  }

  // ------------------------------------------------------------------
  // The flows
  // ------------------------------------------------------------------

  /** The swatch moved: the palette takes the new color at once — a log-only tag joins it. */
  function recolor(name: string, color: string): void {
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
      return;
    }
    const colors = readTagColors();
    const key = takenBy(name) ?? name;
    colors[key] = color.toUpperCase();
    writeTagColors(colors);
  }

  function add(): void {
    const name = newInput.value.trim();
    if (name === "") {
      return;
    }
    const existing = takenBy(name);
    if (existing !== null) {
      dialogs.notice(getString("tags-exists", { args: { name: existing } }));
      return;
    }
    const colors = readTagColors();
    colors[name] = pickAutoColor(name, colors);
    writeTagColors(colors);
    newInput.value = "";
    renderList();
  }

  /** Swap the row's name for an input; Enter commits, Escape cancels. */
  function startRename(from: string): void {
    // Walked by attribute (never a selector: a tag name may quote).
    let nameEl: Element | null = null;
    for (const row of body.querySelectorAll("[data-flow-tag-row]")) {
      if (row.getAttribute("data-flow-tag-row") === from) {
        nameEl = row.querySelector(".flow-tag-name");
        break;
      }
    }
    if (!nameEl) {
      return;
    }
    const field = htmlEl(doc, "input", {
      class: "flow-tag-rename-input",
      type: "text",
      value: from,
      "aria-label": getString("tags-rename-of", { args: { name: from } }),
    }) as HTMLInputElement;
    nameEl.replaceWith(field);
    field.focus();
    field.select();
    let settled = false;
    const settle = (commit: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      const to = field.value.trim();
      if (commit && to !== "" && to !== from) {
        void rename(from, to);
        return;
      }
      renderList();
    };
    field.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        settle(true);
      } else if (event.key === "Escape") {
        // Scoped to the field: the rename is cancelled, the page stays.
        event.preventDefault();
        event.stopPropagation();
        settle(false);
      }
    });
    field.addEventListener("blur", () => settle(true));
  }

  async function rename(from: string, to: string): Promise<void> {
    const existing = takenBy(to, from);
    if (existing !== null) {
      dialogs.notice(getString("tags-exists", { args: { name: existing } }));
      renderList();
      return;
    }
    // The palette keeps its order: the renamed key takes the old slot.
    // A tag the palette did not name keeps the color every surface shows
    // it in by joining the palette now.
    const colors = readTagColors();
    const carried = colorForTag(from, colors);
    const next: Record<string, string> = {};
    for (const [name, color] of Object.entries(colors)) {
      next[name === from ? to : name] = color;
    }
    if (!(to in next) && carried) {
      next[to] = carried;
    }
    writeTagColors(next);
    renderList();
    options.onRenamed?.(from, to);
    const count = service ? await service.countTag(from) : 0;
    if (count === 0) {
      dialogs.notice(getString("tags-renamed", { args: { name: to } }));
      return;
    }
    if (await dialogs.confirmRenamePast(from, to, count)) {
      const renamed = service ? await service.renameTag(from, to) : 0;
      dialogs.notice(
        getString("tags-renamed-sessions", {
          args: { name: to, count: renamed },
        }),
      );
    } else {
      dialogs.notice(getString("tags-renamed", { args: { name: to } }));
    }
    await sync();
  }

  async function remove(name: string): Promise<void> {
    // A tag that logged sessions wear goes everywhere or stays as it is.
    // There is no "delete the tag only": the sessions would keep wearing
    // it, and a worn tag is global — it would be back on this list with
    // its automatic color, under a notice that claimed it was deleted.
    // A refusal keeps the tag, the palette entry and the sessions whole.
    const count = service ? await service.countTag(name) : 0;
    if (count > 0 && !(await dialogs.confirmRemovePast(name, count))) {
      return;
    }
    const removed = count > 0 && service ? await service.removeTag(name) : 0;
    const colors = readTagColors();
    delete colors[name];
    writeTagColors(colors);
    await sync();
    dialogs.notice(
      getString(removed > 0 ? "tags-deleted-sessions" : "tags-deleted", {
        args: { name, count: removed },
      }),
    );
  }

  async function sync(): Promise<void> {
    if (!service) {
      usage = new Map();
      usageKnown = false;
    } else {
      try {
        usage = countTagUsage(await service.listAll());
        usageKnown = true;
      } catch (error) {
        // The counts are a courtesy; the palette rows still work.
        ztoolkit.log(`Tag usage failed: ${String(error)}`);
        usage = new Map();
        usageKnown = false;
      }
    }
    renderList();
  }

  return { view, sync };
}
