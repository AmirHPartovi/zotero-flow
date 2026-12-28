import "./globals";
import { assert } from "chai";
import { config } from "../package.json";
import { ManualClock } from "../src/core/clock";
import { PomodoroTimer, TIMER_LIMITS } from "../src/core/timer";
import {
  eventToShortcutPref,
  formatShortcutDisplay,
  getPref,
  parseShortcutPref,
  setPref,
  SHORTCUT_PREFS,
} from "../src/store/prefs";
import { watchTimerPrefs } from "../src/store/timer-service";
import { GOAL_LIMITS, onPrefsPaneLoad } from "../src/ui/prefs-pane";
import {
  findKeyConflict,
  SHORTCUT_KEYSET_ID,
} from "../src/ui/shortcut-helpers";
import { createWindowShortcuts } from "../src/ui/shortcuts";

/**
 * FR-1–FR-3 acceptance suite (#9): the preference pane and the global
 * keyboard shortcuts. The markup is read from the built plugin
 * (chrome://zoteroflow/content/preferences.xhtml) and mounted inside
 * the real main window, so the pane logic is driven against exactly
 * what ships; pure helpers (parsing, recorder conversion, conflict
 * detection) run against the live Zotero keysets; the shortcut keyset
 * and the timer-pref watcher run against isolated ManualClock engines
 * — the production engine on Zotero.Flow.api.timer stays untouched
 * (its config is restored after each mutation).
 */

const SHORTCUT_DEFAULTS = {
  shortcutStartPause: "accel shift F",
  shortcutSkip: "accel shift N",
  shortcutPopover: "accel shift D",
} as const;

const PANE_P1_PREFS = [
  "focusMinutes",
  "shortBreakMinutes",
  "longBreakMinutes",
  "cycleLength",
  "autoStartBreaks",
  "autoStartFocus",
  "resumeOnRestart",
  "chimeFocus",
  "chimeBreak",
  "chimeVolume",
  "metronome",
  "metronomeVolume",
  "muteAll",
  "commitmentMode",
  "goalMode",
  "goalMinutes",
  "goalSessions",
  "dayStartHour",
  "titleCountdown",
  "toastNotifications",
  "systemNotifications",
] as const;

function restoreShortcutPrefs(): void {
  for (const [pref, value] of Object.entries(SHORTCUT_DEFAULTS)) {
    setPref(pref as keyof typeof SHORTCUT_DEFAULTS, value);
  }
}

/** The built pane markup, parsed exactly the way Zotero parses panes. */
function paneFragment(win: _ZoteroTypes.MainWindow): DocumentFragment {
  const getContents = (
    Zotero.File as unknown as {
      getContentsFromURL: (url: string) => string;
    }
  ).getContentsFromURL;
  const markup = getContents(
    `chrome://${config.addonRef}/content/preferences.xhtml`,
  );
  assert.include(
    markup,
    "data-flow-pref",
    "the built preferences.xhtml carries no bindings",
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
  // Fallback: a plain XML parse (XUL as the default namespace, like
  // Zotero's defaultXUL handling).
  const parser = new (
    win as unknown as { DOMParser: new () => DOMParser }
  ).DOMParser();
  const parsed = parser.parseFromString(
    `<div xmlns="http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul" xmlns:html="http://www.w3.org/1999/xhtml">${markup}</div>`,
    "application/xml",
  );
  assert.isNull(
    parsed.querySelector("parsererror"),
    "preferences.xhtml is not well-formed XML",
  );
  const range = parsed.createRange();
  range.selectNodeContents(parsed.documentElement!);
  return range.extractContents();
}

/** Every pref registered by the plugin (the documented data model). */
function registeredPrefKeys(): Set<string> {
  const childList: string[] = Zotero.Prefs.rootBranch.getChildList(
    config.prefsPrefix,
    {},
  );
  return new Set(
    childList.map((full) => full.slice(`${config.prefsPrefix}.`.length)),
  );
}

/**
 * A Zotero built-in key to clash with: a single-character key on an
 * accel modifier, picked from the live keysets so the test survives
 * Zotero's own keyset churn across versions.
 */
function firstAccelCharKey(doc: Document): Element {
  const builtin = [...doc.querySelectorAll("keyset key[modifiers][key]")].find(
    (key) =>
      (key.getAttribute("modifiers") ?? "").includes("accel") &&
      (key.getAttribute("key") ?? "").length === 1,
  );
  assert.isDefined(
    builtin,
    "no single-character accel key in the main window — unexpected",
  );
  return builtin!;
}

describe("preference pane & shortcuts (FR-1–FR-3 / #9)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    const windows = Zotero.getMainWindows();
    assert.isAtLeast(windows.length, 1, "no main window found");
    win = windows[0];
    doc = win.document;
  });

  describe("shortcut pref parsing & the recorder core", function () {
    afterEach(restoreShortcutPrefs);

    it("parses VK_ keycode tokens", function () {
      setPref("shortcutStartPause", "accel VK_SPACE");
      assert.deepEqual(parseShortcutPref("shortcutStartPause"), {
        modifiers: "accel",
        keycode: "VK_SPACE",
      });
      setPref("shortcutSkip", "accel shift VK_F5");
      assert.deepEqual(parseShortcutPref("shortcutSkip"), {
        modifiers: "accel shift",
        keycode: "VK_F5",
      });
      // Lowercase VK_ tokens are not keycode form — disabled, like any
      // other unparseable value.
      setPref("shortcutPopover", "accel vk_space");
      assert.isNull(parseShortcutPref("shortcutPopover"));
    });

    it("still parses single-character keys and disables on garbage", function () {
      setPref("shortcutPopover", "accel shift d");
      assert.deepEqual(parseShortcutPref("shortcutPopover"), {
        modifiers: "accel shift",
        key: "D",
      });
      setPref("shortcutPopover", "accel Enter");
      assert.isNull(parseShortcutPref("shortcutPopover"));
      setPref("shortcutPopover", "none");
      assert.isNull(parseShortcutPref("shortcutPopover"));
    });

    it("converts key presses into pref strings", function () {
      const press = (
        key: string,
        mods: Partial<Parameters<typeof eventToShortcutPref>[0]> = {},
      ) =>
        eventToShortcutPref({
          key,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          ...mods,
        });
      assert.equal(
        press("f", { ctrlKey: true, shiftKey: true }),
        "accel shift F",
      );
      // ⌘ counts as accel on macOS.
      assert.equal(press("F", { metaKey: true }), "accel F");
      assert.equal(press(" ", { ctrlKey: true }), "accel VK_SPACE");
      assert.equal(press("F5", { ctrlKey: true }), "accel VK_F5");
      assert.equal(
        press("ArrowLeft", { metaKey: true, shiftKey: true }),
        "accel shift VK_LEFT",
      );
      assert.equal(press("Enter", { ctrlKey: true }), "accel VK_RETURN");
      assert.equal(press("7", { ctrlKey: true, altKey: true }), "accel alt 7");
    });

    it("rejects presses that must never become shortcuts", function () {
      // Plain typing (no Ctrl/⌘) never triggers anything.
      assert.isNull(
        eventToShortcutPref({
          key: "f",
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        }),
      );
      // Modifier-only presses are still composing.
      assert.isNull(
        eventToShortcutPref({
          key: "Shift",
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: true,
        }),
      );
      // Unsupported named keys.
      assert.isNull(
        eventToShortcutPref({
          key: "Dead",
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        }),
      );
    });

    it("formats the human display per platform", function () {
      assert.equal(
        formatShortcutDisplay({ modifiers: "accel shift", key: "F" }, false),
        "Ctrl+Shift+F",
      );
      assert.equal(
        formatShortcutDisplay({ modifiers: "accel shift", key: "F" }, true),
        "Cmd+Shift+F",
      );
      assert.equal(
        formatShortcutDisplay(
          { modifiers: "accel", keycode: "VK_SPACE" },
          false,
        ),
        "Ctrl+Space",
      );
      assert.equal(
        formatShortcutDisplay({ modifiers: "accel", keycode: "VK_F5" }, false),
        "Ctrl+F5",
      );
    });
  });

  describe("conflict detection against Zotero's own keys", function () {
    it("detects a Zotero built-in combination", function () {
      const builtin = firstAccelCharKey(doc);
      const conflict = findKeyConflict(
        doc,
        {
          modifiers: builtin.getAttribute("modifiers") ?? "",
          key: (builtin.getAttribute("key") ?? "").toUpperCase(),
        },
        { skipKeysetIds: [SHORTCUT_KEYSET_ID] },
      );
      assert.isNotNull(conflict, "the built-in key itself must match");
    });

    it("treats a key and its VK_ keycode as the same physical key", function () {
      const createXULElement = (
        doc as Document & { createXULElement?: (tag: string) => Element }
      ).createXULElement;
      // An unusual combination so the only possible match is our scratch
      // key (verified before it exists).
      const spec = { modifiers: "accel alt", key: "J" };
      assert.isNull(
        findKeyConflict(doc, spec),
        "the equivalence combo must be free before the scratch key exists",
      );
      const keyset = createXULElement!.call(doc, "keyset");
      const key = createXULElement!.call(doc, "key");
      key.setAttribute("id", "zoteroflow-test-equivalence-key");
      key.setAttribute("modifiers", "accel alt");
      key.setAttribute("keycode", "VK_J");
      keyset.append(key);
      doc.documentElement!.append(keyset);
      try {
        const conflict = findKeyConflict(doc, spec);
        // Cross-realm element wrappers are never === — compare identity
        // through the attribute we control.
        assert.equal(
          conflict?.getAttribute("id"),
          "zoteroflow-test-equivalence-key",
          "a key='J' must match a keycode='VK_J' key",
        );
      } finally {
        keyset.remove();
      }
    });

    it("leaves the documented defaults alone", function () {
      for (const pref of SHORTCUT_PREFS) {
        const spec = parseShortcutPref(pref);
        assert.isNotNull(spec, `${pref} should parse at its default`);
        const conflict = findKeyConflict(doc, spec!, {
          skipKeysetIds: [SHORTCUT_KEYSET_ID],
        });
        assert.isNull(
          conflict,
          `default ${pref} collides with Zotero key ${conflict?.id ?? "?"}`,
        );
      }
    });
  });

  describe("window shortcut keysets", function () {
    afterEach(restoreShortcutPrefs);

    it("registers the production keyset with the configured keys", function () {
      const keyset = doc.getElementById(SHORTCUT_KEYSET_ID);
      assert.isDefined(
        keyset,
        "the production keyset is missing from the main window",
      );
      const startPause = doc.getElementById(
        `${SHORTCUT_KEYSET_ID}-shortcutStartPause`,
      );
      assert.isDefined(startPause);
      assert.equal(startPause!.getAttribute("modifiers"), "accel shift");
      assert.equal(startPause!.getAttribute("key"), "F");
      assert.isFalse(
        startPause!.hasAttribute("keycode"),
        "a single-character key must not set keycode",
      );
    });

    it("applies pref changes immediately and honors 'none'", function () {
      setPref("shortcutSkip", "accel K");
      let key = doc.getElementById(`${SHORTCUT_KEYSET_ID}-shortcutSkip`);
      assert.equal(key!.getAttribute("modifiers"), "accel");
      assert.equal(key!.getAttribute("key"), "K");
      setPref("shortcutSkip", "accel VK_F9");
      key = doc.getElementById(`${SHORTCUT_KEYSET_ID}-shortcutSkip`);
      assert.isFalse(
        key!.hasAttribute("key"),
        "a keycode shortcut must not set the key attribute",
      );
      assert.equal(key!.getAttribute("keycode"), "VK_F9");
      setPref("shortcutSkip", "none");
      assert.isNull(
        doc.getElementById(`${SHORTCUT_KEYSET_ID}-shortcutSkip`),
        "a 'none' shortcut must not register a key",
      );
      // The other two stay.
      assert.isDefined(
        doc.getElementById(`${SHORTCUT_KEYSET_ID}-shortcutStartPause`),
      );
      restoreShortcutPrefs();
      assert.isDefined(
        doc.getElementById(`${SHORTCUT_KEYSET_ID}-shortcutSkip`),
        "restoring the pref brings the key back",
      );
    });

    it("runs the actions through an isolated engine", function () {
      const clock = new ManualClock();
      const timer = new PomodoroTimer(undefined, {
        clock,
        onPersist: () => {},
        persistIntervalMs: 0,
      });
      let popoverCalls = 0;
      const keysetId = `${SHORTCUT_KEYSET_ID}-test`;
      const shortcuts = createWindowShortcuts({
        win,
        timer,
        onPopover: () => {
          popoverCalls += 1;
        },
        keysetId,
      });
      assert.isNotNull(shortcuts);
      const command = (pref: string): void => {
        doc
          .getElementById(`${keysetId}-${pref}`)!
          .dispatchEvent(new win.Event("command"));
      };
      try {
        // Idle → start focus.
        command("shortcutStartPause");
        assert.equal(timer.getSnapshot().status, "running");
        assert.equal(timer.getSnapshot().phase, "focus");
        // Running → pause, paused → resume.
        command("shortcutStartPause");
        assert.equal(timer.getSnapshot().status, "paused");
        command("shortcutStartPause");
        assert.equal(timer.getSnapshot().status, "running");
        // Skip: focus → the earned short break (auto-start default on).
        command("shortcutSkip");
        assert.equal(timer.getSnapshot().phase, "shortBreak");
        assert.equal(timer.getSnapshot().status, "running");
        // Popover toggle reaches the injected action.
        command("shortcutPopover");
        assert.equal(popoverCalls, 1);
      } finally {
        shortcuts!.destroy();
        assert.isNull(doc.getElementById(keysetId));
        timer.dispose();
      }
    });
  });

  describe("timer prefs reconfigure the live engine", function () {
    it("applies edits immediately, next-interval semantics", function () {
      const clock = new ManualClock();
      const timer = new PomodoroTimer(undefined, {
        clock,
        onPersist: () => {},
        persistIntervalMs: 0,
      });
      const dispose = watchTimerPrefs(timer);
      try {
        timer.start();
        assert.equal(timer.getSnapshot().plannedMs, 25 * 60_000);
        setPref("focusMinutes", 90);
        assert.equal(timer.getConfig().focusMinutes, 90);
        // The running interval keeps its plan (FR-1).
        assert.equal(timer.getSnapshot().plannedMs, 25 * 60_000);
        // Cycle length resizes the dot row at once.
        setPref("cycleLength", 2);
        assert.equal(timer.getSessionDots().total, 2);
        // Out-of-range writes clamp to the documented FR-1 range.
        setPref("focusMinutes", 999);
        assert.equal(
          timer.getConfig().focusMinutes,
          TIMER_LIMITS.focusMinutes.max,
        );
        setPref("focusMinutes", 0);
        assert.equal(
          timer.getConfig().focusMinutes,
          TIMER_LIMITS.focusMinutes.min,
        );
      } finally {
        dispose();
        timer.dispose();
        setPref("focusMinutes", 25);
        setPref("cycleLength", 4);
      }
    });
  });

  describe("pane markup vs the preference data model", function () {
    it("binds only documented prefs, with the FR-1 ranges on the inputs", function () {
      const pane = paneFragment(win);
      const keys = registeredPrefKeys();
      const bound = pane.querySelectorAll("[data-flow-pref]");
      assert.isAtLeast(bound.length, 16, "the P1 controls are missing");
      for (const el of bound) {
        const pref = el.getAttribute("data-flow-pref") ?? "";
        assert.isTrue(
          keys.has(pref),
          `data-flow-pref="${pref}" is not a registered pref — check addon/prefs.js`,
        );
        const type = el.getAttribute("type");
        if (el.tagName.toLowerCase() === "input" && type === "number") {
          const limits =
            TIMER_LIMITS[pref as keyof typeof TIMER_LIMITS] ??
            GOAL_LIMITS[pref as keyof typeof GOAL_LIMITS];
          assert.isDefined(limits, `${pref} has no documented range`);
          assert.equal(
            Number(el.getAttribute("min")),
            limits.min,
            `${pref} input min does not match the documented range`,
          );
          assert.equal(
            Number(el.getAttribute("max")),
            limits.max,
            `${pref} input max does not match the documented range`,
          );
        }
      }
      for (const pref of PANE_P1_PREFS) {
        assert.isAtLeast(
          pane.querySelectorAll(`[data-flow-pref="${pref}"]`).length,
          1,
          `${pref} has no control in the pane`,
        );
      }
    });

    it("offers exactly the documented chime ids in both pickers", function () {
      const pane = paneFragment(win);
      const pickers = pane.querySelectorAll(
        'menulist[data-flow-pref="chimeFocus"], menulist[data-flow-pref="chimeBreak"]',
      );
      assert.equal(pickers.length, 2);
      for (const list of pickers) {
        const values = [...list.querySelectorAll("menuitem")].map((item) =>
          item.getAttribute("value"),
        );
        assert.deepEqual([...values].sort(), [
          "bell",
          "chime",
          "digital",
          "none",
          "woodblock",
        ]);
      }
    });

    it("carries only Fluent ids that exist in preferences.ftl", function () {
      const pane = paneFragment(win);
      const LocalizationCtor = (
        typeof Localization === "undefined"
          ? ztoolkit.getGlobal("Localization")
          : Localization
      ) as new (
        ids: string[],
        sync: boolean,
      ) => {
        formatMessagesSync: (messages: { id: string }[]) => unknown[];
      };
      const l10n = new LocalizationCtor(
        [`${config.addonRef}-preferences.ftl`],
        true,
      );
      // The built markup's data-l10n-id values are already prefixed
      // (zoteroflow-…) — the Localization registry keys match them as-is.
      const ids = [
        ...new Set(
          [...pane.querySelectorAll("[data-l10n-id]")].map((el) =>
            el.getAttribute("data-l10n-id"),
          ),
        ),
      ] as string[];
      assert.isAtLeast(ids.length, 20, "the pane lost its Fluent strings");
      const messages = l10n.formatMessagesSync(ids.map((id) => ({ id })));
      for (let i = 0; i < ids.length; i += 1) {
        assert.isNotNull(
          messages[i],
          `data-l10n-id "${ids[i]}" is missing from preferences.ftl`,
        );
      }
    });
  });

  describe("the pane binds and writes through prefs.ts", function () {
    let host: Element;

    before(function () {
      host = (
        doc as Document & { createXULElement?: (tag: string) => Element }
      ).createXULElement!.call(doc, "vbox");
      doc.documentElement!.append(host);
      host.append(win.document.importNode(paneFragment(win), true) as Node);
    });

    after(function () {
      host?.remove();
      // Undo the pane's stylesheet PI in this window.
      let node = doc.firstChild;
      const pis: ProcessingInstruction[] = [];
      while (node) {
        if (
          node.nodeType === 7 /* PROCESSING_INSTRUCTION_NODE */ &&
          node.nodeValue?.includes("preferences.css")
        ) {
          pis.push(node as ProcessingInstruction);
        }
        node = node.nextSibling;
      }
      for (const pi of pis) {
        pi.remove();
      }
      // Restore every pref this suite touched.
      setPref("focusMinutes", 25);
      setPref("autoStartFocus", false);
      setPref("chimeVolume", 70);
      setPref("chimeFocus", "bell");
      setPref("metronome", false);
      setPref("commitmentMode", false);
      setPref("goalMode", "minutes");
      setPref("goalMinutes", 120);
      setPref("goalSessions", 8);
      setPref("dayStartHour", 0);
      restoreShortcutPrefs();
    });

    it("loads values and writes clamped, validated edits", function () {
      onPrefsPaneLoad(win);
      const byPref = (pref: string): Element =>
        host.querySelector(`[data-flow-pref="${pref}"]`)!;

      // Number input: loaded from the pref, clamped on change.
      const focus = byPref("focusMinutes") as unknown as HTMLInputElement;
      assert.equal(focus.value, "25");
      focus.value = "999";
      focus.dispatchEvent(new win.Event("change"));
      assert.equal(getPref("focusMinutes"), 180);
      assert.equal(focus.value, "180");
      // Garbage reverts to the stored pref instead of poisoning it.
      focus.value = "abc";
      focus.dispatchEvent(new win.Event("change"));
      assert.equal(getPref("focusMinutes"), 180);
      assert.equal(focus.value, "180");

      // Checkbox writes its checked state.
      const autoFocus = byPref("autoStartFocus") as unknown as {
        checked: boolean;
      };
      assert.isFalse(autoFocus.checked);
      autoFocus.checked = true;
      autoFocus.dispatchEvent(new win.Event("command"));
      assert.isTrue(getPref("autoStartFocus"));

      // The commitment-mode toggle (FR-5 / #10) behaves like every other
      // checkbox: loaded from the pref, written on command.
      const commitment = byPref("commitmentMode") as unknown as {
        checked: boolean;
      };
      assert.isFalse(commitment.checked);
      commitment.checked = true;
      commitment.dispatchEvent(new win.Event("command"));
      assert.isTrue(getPref("commitmentMode"));

      // The goal controls (FR-6 / #11): the mode picker, the clamped
      // goal inputs and the day start.
      const goalMode = byPref("goalMode") as unknown as {
        value: string;
        selectedItem: Element;
        querySelector: DocumentFragment["querySelector"];
      };
      assert.equal(goalMode.value, "minutes");
      goalMode.selectedItem = goalMode.querySelector(
        'menuitem[value="sessions"]',
      )!;
      goalMode.dispatchEvent(new win.Event("command"));
      assert.equal(getPref("goalMode"), "sessions");

      const goalMinutes = byPref("goalMinutes") as unknown as HTMLInputElement;
      assert.equal(goalMinutes.value, "120");
      goalMinutes.value = "9999";
      goalMinutes.dispatchEvent(new win.Event("change"));
      assert.equal(getPref("goalMinutes"), 480);
      assert.equal(goalMinutes.value, "480");

      const dayStart = byPref("dayStartHour") as unknown as HTMLInputElement;
      assert.equal(dayStart.value, "0");
      dayStart.value = "9";
      dayStart.dispatchEvent(new win.Event("change"));
      assert.equal(getPref("dayStartHour"), 6, "the FR-6 range is 0–6");

      // Volume slider: live write + percentage label.
      const volume = byPref("chimeVolume") as unknown as HTMLInputElement;
      volume.value = "33";
      volume.dispatchEvent(new win.Event("input"));
      assert.equal(getPref("chimeVolume"), 33);
      assert.equal(
        host.querySelector('[data-flow-value-for="chimeVolume"]')?.textContent,
        "33%",
      );

      // Chime picker writes the selected id.
      const picker = byPref("chimeFocus") as unknown as {
        value: string;
        selectedItem: Element;
        querySelector: DocumentFragment["querySelector"];
      };
      picker.selectedItem = picker.querySelector(
        'menuitem[value="woodblock"]',
      )!;
      picker.dispatchEvent(new win.Event("command"));
      assert.equal(getPref("chimeFocus"), "woodblock");

      // The metronome volume slider rides along with the toggle.
      const metronome = byPref("metronome") as unknown as { checked: boolean };
      const metronomeVolume = byPref(
        "metronomeVolume",
      ) as unknown as HTMLInputElement;
      assert.isFalse(metronome.checked);
      assert.isTrue(metronomeVolume.disabled);
      metronome.checked = true;
      metronome.dispatchEvent(new win.Event("command"));
      assert.isTrue(getPref("metronome"));
      assert.isFalse(metronomeVolume.disabled);
    });

    it("plays the selected chime through the shared engine", function () {
      const played: string[] = [];
      const realSound = addon.api.sound;
      addon.api.sound = {
        engine: {
          playChime: (kind: string) => {
            played.push(kind);
          },
        },
      } as unknown as typeof addon.api.sound;
      try {
        const picker = host.querySelector(
          '[data-flow-pref="chimeFocus"]',
        ) as unknown as {
          selectedItem: Element;
          querySelector: DocumentFragment["querySelector"];
        };
        picker.selectedItem = picker.querySelector(
          'menuitem[value="digital"]',
        )!;
        host
          .querySelector('[data-flow-preview="chimeFocus"]')!
          .dispatchEvent(new win.Event("command"));
        assert.deepEqual(played, ["digital"]);
        // "none" previews nothing.
        picker.selectedItem = picker.querySelector('menuitem[value="none"]')!;
        host
          .querySelector('[data-flow-preview="chimeFocus"]')!
          .dispatchEvent(new win.Event("command"));
        assert.deepEqual(played, ["digital"]);
      } finally {
        addon.api.sound = realSound;
      }
    });

    it("records shortcuts, warns about conflicts and clears", function () {
      const row = host.querySelector('[data-flow-shortcut="shortcutSkip"]')!;
      const record = row.querySelector(".flow-shortcut-record")!;
      const clear = row.querySelector(".flow-shortcut-clear")!;
      const combo = row.querySelector(".flow-shortcut-combo")!;
      const status = row.querySelector(".flow-shortcut-status")!;

      // The defaults render as combos; no warnings.
      const primary = Zotero.isMac ? "Cmd" : "Ctrl";
      assert.include(
        combo.textContent ?? "",
        `${primary}+Shift+N`,
        "initial combo renders the default",
      );
      assert.isTrue(
        status.hasAttribute("hidden"),
        "initial: no conflict warning for the default",
      );
      assert.isFalse(
        clear.hasAttribute("hidden"),
        "initial: clear is offered while a shortcut is set",
      );

      // Recording: a press without Ctrl/⌘ keeps waiting…
      record.dispatchEvent(new win.Event("command"));
      assert.isTrue(
        record.hasAttribute("data-flow-recording"),
        "record command enters the recording state",
      );
      doc.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "k",
          bubbles: true,
          cancelable: true,
        }),
      );
      assert.isTrue(
        record.hasAttribute("data-flow-recording"),
        "a press without Ctrl/⌘ keeps recording",
      );
      // …the qualifying press becomes the shortcut.
      doc.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "k",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      assert.isFalse(record.hasAttribute("data-flow-recording"));
      assert.equal(getPref("shortcutSkip"), "accel K");
      assert.include(combo.textContent ?? "", `${primary}+K`);
      assert.isFalse(clear.hasAttribute("hidden"));

      // Recording a Zotero built-in shows the conflict warning.
      const builtin = firstAccelCharKey(doc);
      const mods = builtin.getAttribute("modifiers") ?? "";
      const tokens = ["accel"];
      if (/alt/i.test(mods)) {
        tokens.push("alt");
      }
      if (/shift/i.test(mods)) {
        tokens.push("shift");
      }
      tokens.push((builtin.getAttribute("key") ?? "").toUpperCase());
      record.dispatchEvent(new win.Event("command"));
      doc.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: builtin.getAttribute("key") ?? "",
          ctrlKey: true,
          altKey: /alt/i.test(mods),
          shiftKey: /shift/i.test(mods),
          bubbles: true,
          cancelable: true,
        }),
      );
      assert.equal(getPref("shortcutSkip"), tokens.join(" "));
      assert.isFalse(
        status.hasAttribute("hidden"),
        "a Zotero built-in combination must be flagged",
      );

      // Escape cancels without changing anything.
      record.dispatchEvent(new win.Event("command"));
      doc.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      assert.isFalse(record.hasAttribute("data-flow-recording"));
      assert.equal(getPref("shortcutSkip"), tokens.join(" "));

      // Clear disables the shortcut and hides the warning.
      clear.dispatchEvent(new win.Event("command"));
      assert.equal(getPref("shortcutSkip"), "none");
      assert.include(
        combo.textContent ?? "",
        "Disabled",
        "cleared combo shows the disabled label",
      );
      assert.isTrue(
        clear.hasAttribute("hidden"),
        "cleared: clear button hides",
      );
      assert.isTrue(
        status.hasAttribute("hidden"),
        "cleared: no conflict warning without a shortcut",
      );
    });
  });
});
