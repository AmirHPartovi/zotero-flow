import { config } from "../../package.json";
import { sessionService, type SessionService } from "../store/session-service";
import { pickAutoColor, readTagColors, writeTagColors } from "../store/tags";
import { type FluentMessageId } from "../../typings/i10n";
import { getString } from "../utils/locale";
import { htmlEl } from "./dom";

/**
 * The preference pane's Session tags section (FR-9 / #65, UI-UX-DESIGN
 * §2.7): the one place that curates the plugin's tags. A row per tag —
 * its color swatch, its name, a rename and a delete — plus an add row.
 * The palette is the `tagColors` pref and nothing else: every write
 * goes through `writeTagColors`, so the popover chips, the log view and
 * the dashboard (which read the pref live) follow at once.
 *
 * Renaming and deleting may also touch the log. The log is behind the
 * injected `service` (production: the session service; a throwaway
 * directory in the suite) and the two questions — "rename it on past
 * sessions too?", "remove it from past sessions too?" — behind the
 * injected `TagDialogs` (production: `Services.prompt`; scripted in the
 * suite), so the flows run end to end without a modal in sight. A
 * delete never deletes a session; at most it drops the tag from the
 * sessions that carry it, and only when the user says so.
 */

/** The OS touches of the tag flows, injectable for the suite. */
export interface TagDialogs {
  /** "Also rename this tag on its N logged sessions?" */
  confirmRenamePast(from: string, to: string, count: number): Promise<boolean>;
  /** "Also remove this tag from its N logged sessions?" */
  confirmRemovePast(name: string, count: number): Promise<boolean>;
  /** A result or problem notice — never a throw. */
  notice(text: string): void;
}

export interface TagSectionOptions {
  /** The log the rename / delete flows read and rewrite. */
  readonly service?: Pick<
    SessionService,
    "countTag" | "renameTag" | "removeTag"
  >;
}

/** The production dialogs over `Services.prompt`, feature-detected. */
export function zoteroTagDialogs(win: Window | null): TagDialogs {
  const parent = win ?? Zotero.getMainWindow();
  const prompt = (
    globalThis as unknown as {
      Services?: {
        prompt?: {
          confirm?: (win: Window, title: string, text: string) => boolean;
          alert?: (win: Window, title: string, text: string) => void;
        };
      };
    }
  ).Services?.prompt;
  return {
    async confirmRenamePast(from, to, count) {
      const ask = prompt?.confirm;
      if (!ask || !parent) {
        return false; // no prompt surface: the palette-only path
      }
      return ask.call(
        prompt,
        parent,
        getString("prefpane-tag-confirm-rename-title"),
        getString("prefpane-tag-confirm-rename", {
          args: { from, to, count },
        }),
      );
    },
    async confirmRemovePast(name, count) {
      const ask = prompt?.confirm;
      if (!ask || !parent) {
        return false;
      }
      return ask.call(
        prompt,
        parent,
        getString("prefpane-tag-confirm-remove-title"),
        getString("prefpane-tag-confirm-remove", { args: { name, count } }),
      );
    },
    notice(text) {
      const alert = prompt?.alert;
      if (alert && parent) {
        alert.call(
          prompt,
          parent,
          getString("prefpane-tag-notice-title"),
          text,
        );
        return;
      }
      ztoolkit.log(text);
    },
  };
}

/**
 * Bind the section: the tag rows, the add row, and their flows. The
 * markup carries `#<addonRef>-tag-list` and the add button under
 * `data-flow-tag-action="add"`; idempotent per root.
 */
export function bindTagSection(
  root: Element,
  dialogs: TagDialogs,
  options: TagSectionOptions = {},
): void {
  const list = root.querySelector(`#${config.addonRef}-tag-list`);
  const input = root.querySelector(
    `#${config.addonRef}-tag-new`,
  ) as HTMLInputElement | null;
  const addButton = root.querySelector('[data-flow-tag-action="add"]');
  if (
    !list ||
    !input ||
    !addButton ||
    addButton.hasAttribute("data-flow-tag-ready")
  ) {
    return;
  }
  // Narrowed once for the closures below — a guard's narrowing does not
  // survive into a nested function.
  const listEl: Element = list;
  const newInput: HTMLInputElement = input;
  const doc = list.ownerDocument as Document;
  const service = options.service ?? sessionService;
  addButton.setAttribute("data-flow-tag-ready", "true");
  addButton.setAttribute("label", getString("prefpane-tag-add"));
  newInput.setAttribute(
    "placeholder",
    getString("prefpane-tag-new-placeholder"),
  );
  newInput.setAttribute(
    "aria-label",
    getString("prefpane-tag-new-placeholder"),
  );

  /** The palette keys, name-sorted — the manager's display order. */
  const sortedNames = (): string[] =>
    Object.keys(readTagColors()).sort((a, b) => a.localeCompare(b));

  /** The name another palette entry already uses (any spelling), if any. */
  const takenBy = (name: string): string | null => {
    for (const key of Object.keys(readTagColors())) {
      if (key.localeCompare(name, undefined, { sensitivity: "base" }) === 0) {
        return key;
      }
    }
    return null;
  };

  function renderList(): void {
    const colors = readTagColors();
    listEl.replaceChildren(
      ...sortedNames().map((name) => {
        const row = htmlEl(doc, "div", {
          class: "flow-tag-row",
          "data-flow-tag-row": name,
        });
        const swatch = htmlEl(doc, "input", {
          class: "flow-tag-swatch",
          type: "color",
          value: colors[name],
          "aria-label": getString("prefpane-tag-color-label", {
            args: { name },
          }),
          title: getString("prefpane-tag-color-label", { args: { name } }),
        }) as HTMLInputElement;
        swatch.addEventListener("input", () => {
          recolor(name, swatch.value);
        });
        row.append(
          swatch,
          htmlEl(doc, "span", { class: "flow-tag-name" }, name),
          xulButton("flow-tag-rename", "prefpane-tag-rename", () => {
            startRename(name);
          }),
          xulButton("flow-tag-delete", "prefpane-tag-delete", () => {
            void remove(name);
          }),
        );
        return row;
      }),
    );
  }

  /** A XUL button with a Fluent label (the pane's own button style). */
  function xulButton(
    className: string,
    labelId: FluentMessageId,
    command: () => void,
  ): Element {
    const button =
      (
        doc as Document & { createXULElement?: (tag: string) => Element }
      ).createXULElement?.("button") ??
      doc.createElementNS(
        "http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul",
        "button",
      );
    button.setAttribute("class", className);
    button.setAttribute("label", getString(labelId));
    button.addEventListener("command", command);
    return button;
  }

  /** The swatch moved: the palette takes the new color at once. */
  function recolor(name: string, color: string): void {
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
      return;
    }
    const colors = readTagColors();
    if (!(name in colors)) {
      return;
    }
    colors[name] = color.toUpperCase();
    writeTagColors(colors);
  }

  function add(): void {
    const name = newInput.value.trim();
    if (name === "") {
      return;
    }
    const existing = takenBy(name);
    if (existing !== null) {
      dialogs.notice(
        getString("prefpane-tag-exists", { args: { name: existing } }),
      );
      return;
    }
    const colors = readTagColors();
    colors[name] = pickAutoColor(name, colors);
    writeTagColors(colors);
    newInput.value = "";
    renderList();
  }

  addButton.addEventListener("command", add);
  newInput.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      add();
    }
  });

  /** Swap the row's name for an input; Enter commits, Escape cancels. */
  function startRename(from: string): void {
    let row: HTMLElement | null = null;
    for (const candidate of listEl.querySelectorAll<HTMLElement>(
      "[data-flow-tag-row]",
    )) {
      if (candidate.getAttribute("data-flow-tag-row") === from) {
        row = candidate.querySelector(".flow-tag-name");
        break;
      }
    }
    if (!row) {
      return;
    }
    const field = htmlEl(doc, "input", {
      class: "flow-tag-rename-input",
      type: "text",
      value: from,
      "aria-label": getString("prefpane-tag-rename"),
    }) as HTMLInputElement;
    row.replaceWith(field);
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
        settle(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        settle(false);
      }
    });
    field.addEventListener("blur", () => settle(true));
  }

  async function rename(from: string, to: string): Promise<void> {
    const existing = takenBy(to);
    if (existing !== null) {
      dialogs.notice(
        getString("prefpane-tag-exists", { args: { name: existing } }),
      );
      renderList();
      return;
    }
    // The palette keeps its order: the renamed key takes the old slot.
    const colors = readTagColors();
    const next: Record<string, string> = {};
    for (const [name, color] of Object.entries(colors)) {
      next[name === from ? to : name] = color;
    }
    writeTagColors(next);
    renderList();
    const count = await service.countTag(from);
    if (count === 0) {
      dialogs.notice(getString("prefpane-tag-renamed", { args: { name: to } }));
      return;
    }
    if (await dialogs.confirmRenamePast(from, to, count)) {
      const renamed = await service.renameTag(from, to);
      dialogs.notice(
        getString("prefpane-tag-renamed-sessions", {
          args: { name: to, count: renamed },
        }),
      );
    } else {
      dialogs.notice(getString("prefpane-tag-renamed", { args: { name: to } }));
    }
  }

  async function remove(name: string): Promise<void> {
    const count = await service.countTag(name);
    let removed = 0;
    if (count > 0 && (await dialogs.confirmRemovePast(name, count))) {
      removed = await service.removeTag(name);
    }
    const colors = readTagColors();
    delete colors[name];
    writeTagColors(colors);
    renderList();
    dialogs.notice(
      getString(
        removed > 0 ? "prefpane-tag-deleted-sessions" : "prefpane-tag-deleted",
        { args: { name, count: removed } },
      ),
    );
  }

  renderList();
}
