import "./globals";
import { assert } from "chai";
import { ManualClock } from "../src/core/clock";
import { DEFAULT_TIMER_CONFIG, PomodoroTimer } from "../src/core/timer";
import { getPref, setPref } from "../src/store/prefs";
import type { SessionRecord } from "../src/store/session-store";
import { createLogView } from "../src/ui/logview";
import { createTimerPopover } from "../src/ui/popover";
import { getString } from "../src/utils/locale";

/**
 * The 2026-12-30 accessibility audit (#51, FR-15), pinned in one place.
 *
 * The popover's focus trap: the panel root holds focus on open, so the
 * wrap has to work from the root as well as from both ends — a Shift+Tab
 * from the root used to escape to the chrome behind the popover — and it
 * must never land on a control the page has hidden.
 *
 * The timer keys after a click: a click parks focus on the control it
 * pressed, and `→` used to go inert there. It now skips from every focus
 * that is not a text field, while a focused control keeps its own
 * `Space` (one activation, one toggle) and text entry is left alone.
 *
 * The session log's rows: a row is one button with nothing interactive
 * nested in it — a `role="link"` span inside a `<button>` is invalid and
 * gave screen readers two stops per row — and the broken-session outcome
 * carries its label beside the glyph.
 */

const MIN = 60_000;

function createEngine(clock: ManualClock): PomodoroTimer {
  return new PomodoroTimer(
    { ...DEFAULT_TIMER_CONFIG },
    { clock, onPersist: () => {}, persistIntervalMs: 0 },
  );
}

/** A logged focus session; `overrides` carry what a case varies. */
function record(
  id: string,
  overrides: Partial<SessionRecord> = {},
): SessionRecord {
  const start = new Date(Date.now() - 60 * MIN);
  return {
    id,
    schemaVersion: 1,
    type: "focus",
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + 25 * MIN).toISOString(),
    plannedMinutes: 25,
    actualMinutes: 25,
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
    ...overrides,
  };
}

describe("accessibility audit (#51 / FR-15)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    win = Zotero.getMainWindows()[0]!;
    doc = win.document;
  });

  /** A cancelable, bubbling keydown — the event the handlers see. */
  function keydown(
    target: Element,
    key: string,
    extra: Record<string, unknown> = {},
  ): KeyboardEvent {
    const event = new win.KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...extra,
    });
    target.dispatchEvent(event);
    return event;
  }

  /** The popover open over a scratch anchor, with its tab stops. */
  function openPopover(timer: PomodoroTimer) {
    const anchor = (
      doc as Document & { createXULElement?: (tag: string) => Element }
    ).createXULElement!.call(doc, "vbox");
    doc.documentElement!.appendChild(anchor);
    const popover = createTimerPopover({ win, timer, log: null });
    popover.open(anchor);
    const panel = doc.querySelector(".flow-popover") as HTMLElement;
    /**
     * Every stop the browser's own Tab can reach, in tab order — a
     * control the page hides is not one of them.
     */
    const focusables = () =>
      [
        ...panel.querySelectorAll<HTMLElement>(
          "button:not([disabled]), input, [tabindex]:not([tabindex='-1'])",
        ),
      ].filter((el) => el.checkVisibility());
    return {
      panel,
      focusables,
      done: () => {
        popover.destroy();
        anchor.remove();
      },
    };
  }

  describe("the popover's focus trap", function () {
    it("wraps from the root both ways — the root is what holds focus on open", function () {
      const timer = createEngine(new ManualClock());
      const { panel, focusables, done } = openPopover(timer);
      try {
        const first = focusables()[0]!;
        const last = focusables().pop()!;
        // A Shift+Tab from the root used to escape to the chrome behind
        // the popover: the root is neither the first stop nor handled.
        panel.focus();
        const back = keydown(panel, "Tab", { shiftKey: true });
        assert.isTrue(
          back.defaultPrevented,
          "Shift+Tab from the root is the trap's to handle",
        );
        assert.equal(doc.activeElement, last, "it wraps to the last stop");
        panel.focus();
        const forward = keydown(panel, "Tab");
        assert.isTrue(
          forward.defaultPrevented,
          "Tab from the root is the trap's to handle",
        );
        assert.equal(doc.activeElement, first, "it moves to the first stop");
      } finally {
        done();
        timer.dispose();
      }
    });

    it("wraps at both ends, and leaves the in-between to the browser", function () {
      const timer = createEngine(new ManualClock());
      const { focusables, done } = openPopover(timer);
      try {
        const stops = focusables();
        const [first, second] = [stops[0]!, stops[1]!];
        const last = stops[stops.length - 1]!;
        first.focus();
        const back = keydown(first, "Tab", { shiftKey: true });
        assert.isTrue(back.defaultPrevented, "the first stop wraps backwards");
        assert.equal(
          doc.activeElement,
          last,
          "Shift+Tab on the first reaches the last",
        );
        last.focus();
        const forward = keydown(last, "Tab");
        assert.isTrue(forward.defaultPrevented, "the last stop wraps forwards");
        assert.equal(
          doc.activeElement,
          first,
          "Tab on the last reaches the first",
        );
        // Anywhere else the browser's own Tab order is the right one.
        second.focus();
        const natural = keydown(second, "Tab", { shiftKey: true });
        assert.isFalse(
          natural.defaultPrevented,
          "between the ends the trap does not interfere",
        );
      } finally {
        done();
        timer.dispose();
      }
    });

    it("never targets a control the page has hidden", function () {
      const timer = createEngine(new ManualClock());
      const { focusables, done } = openPopover(timer);
      const stops = focusables();
      const last = stops[stops.length - 1]!;
      const beforeLast = stops[stops.length - 2]!;
      // A control the page keeps in the DOM but hides — the tag editor's
      // input while the editor is closed — is no stop at all: Tab wraps
      // at the visible end and never lands on the hidden control.
      last.style.display = "none";
      try {
        beforeLast.focus();
        const tab = keydown(beforeLast, "Tab");
        assert.isTrue(
          tab.defaultPrevented,
          "the visible end of the page is the trap's last stop",
        );
        assert.equal(
          doc.activeElement,
          stops[0],
          "Tab wraps from there, never onto the hidden control",
        );
      } finally {
        last.style.display = "";
        done();
        timer.dispose();
      }
    });
  });

  describe("the timer keys after a click (#51)", function () {
    let savedCommitment: boolean;

    before(function () {
      // The skip key is inert under the commitment lock (FR-5): these
      // cases are about the keys, not the lock, so it is switched off
      // whatever an earlier suite left behind.
      savedCommitment = Boolean(getPref("commitmentMode"));
      setPref("commitmentMode", false);
    });

    after(function () {
      setPref("commitmentMode", savedCommitment);
    });

    it("Space on the root toggles the engine; a focused control keeps its own Space", function () {
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(timer);
      try {
        panel.focus();
        const fromRoot = keydown(panel, " ");
        assert.isTrue(fromRoot.defaultPrevented, "the root's Space is taken");
        assert.equal(
          timer.getSnapshot().status,
          "running",
          "it starts the engine",
        );
        // A focused control keeps its own Space. Zotero's chrome turns
        // Space on a focused button into the button's activation — one
        // toggle — and the popover adds nothing underneath: a second
        // toggle would mean the popover took the key as well.
        const toggle = panel.querySelector(
          '[data-flow-action="toggle"]',
        ) as HTMLButtonElement;
        toggle.focus();
        let toggles = 0;
        const count = (): void => {
          toggles += 1;
        };
        timer.on("statusChange", count);
        try {
          keydown(toggle, " ");
        } finally {
          timer.off("statusChange", count);
        }
        assert.isAtMost(
          toggles,
          1,
          "one Space on a focused control is at most one toggle — never the popover's underneath the control's own",
        );
        // The rest of the case starts from a known state: paused.
        if (timer.getSnapshot().status === "running") {
          timer.pause();
        }
        toggle.click(); // the activation a real Space release performs
        assert.equal(
          timer.getSnapshot().status,
          "running",
          "one activation, one toggle",
        );
        panel.focus();
        keydown(panel, " ");
        assert.equal(
          timer.getSnapshot().status,
          "paused",
          "back on the root, Space pauses again",
        );
      } finally {
        done();
        timer.dispose();
      }
    });

    it("click pause, then → still skips", function () {
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(timer);
      try {
        timer.start();
        const toggle = panel.querySelector(
          '[data-flow-action="toggle"]',
        ) as HTMLButtonElement;
        // A real click parks focus on the control it pressed.
        toggle.focus();
        toggle.click();
        assert.equal(timer.getSnapshot().status, "paused");
        const arrow = keydown(toggle, "ArrowRight");
        assert.isTrue(
          arrow.defaultPrevented,
          "the skip key is handled from the pressed control",
        );
        assert.equal(timer.getSnapshot().phase, "shortBreak");
      } finally {
        done();
        timer.dispose();
      }
    });

    it("text entry is never intercepted", function () {
      const timer = createEngine(new ManualClock());
      const { panel, done } = openPopover(timer);
      try {
        timer.start();
        const task = panel.querySelector(
          ".flow-task-input",
        ) as HTMLInputElement;
        task.focus();
        const space = keydown(task, " ");
        assert.isFalse(
          space.defaultPrevented,
          "a space is typed into the task",
        );
        assert.equal(
          timer.getSnapshot().status,
          "running",
          "the engine did not toggle",
        );
        const arrow = keydown(task, "ArrowRight");
        assert.isFalse(arrow.defaultPrevented, "the arrow moves the caret");
        assert.equal(
          timer.getSnapshot().phase,
          "focus",
          "the interval did not skip",
        );
      } finally {
        done();
        timer.dispose();
      }
    });
  });

  describe("the session log's rows (#51)", function () {
    /** A log view over the given records. */
    function mountView(records: SessionRecord[]) {
      return createLogView({
        doc,
        source: {
          listMonth: async () => records,
          updateSession: async () => true,
          deleteSession: async () => true,
          addSession: async () => {},
        },
      });
    }

    it("a row is one button with nothing interactive nested in it", async function () {
      const view = mountView([
        record("t_linked", {
          itemId: "ABCD1234",
          itemTitle: "A Survey on Flip Distance",
          collectionName: "Computational Geometry",
        }),
        record("t_plain", { note: "Grant proposal" }),
      ]);
      await view.sync();
      const rows = [
        ...view.view.querySelectorAll<HTMLElement>(".flow-log-row"),
      ];
      assert.lengthOf(rows, 2);
      for (const row of rows) {
        // One control, one tab stop, and it says whether its detail is
        // open — a `role="link"` span inside this button was invalid
        // markup and gave screen readers two stops for the row.
        assert.equal(row.tagName.toLowerCase(), "button");
        assert.equal(row.getAttribute("type"), "button");
        assert.isNotNull(row.getAttribute("aria-expanded"));
        assert.isNotNull(row.getAttribute("aria-label"));
        assert.isNull(
          row.querySelector(
            "button, a, input, select, textarea, [tabindex], [role]",
          ),
          "nothing interactive nests in the row",
        );
      }
      const title = rows[0]!.querySelector(".flow-log-row-title");
      assert.equal(title?.tagName.toLowerCase(), "span");
      assert.isNull(title?.getAttribute("role"));
      assert.isNull(title?.getAttribute("tabindex"));
      // The way into the item is the detail's own button — beside the
      // row inside its item wrapper, a stop in its own right.
      rows[0]!.click();
      const open = view.view.querySelector(
        '[data-flow-item="t_linked"] .flow-log-detail [data-flow-action="log-open-item"]',
      );
      assert.isOk(open, "a linked session offers the way into its item");
      assert.equal(open?.tagName.toLowerCase(), "button");
      assert.isFalse(rows[0]!.contains(open), "outside the row button");
      assert.equal(open?.textContent, getString("log-open-item"));
    });

    it("the broken outcome carries its label beside the glyph", async function () {
      const view = mountView([
        record("t_broken", {
          broken: true,
          completed: false,
          actualMinutes: 14,
        }),
      ]);
      await view.sync();
      (
        view.view.querySelector(
          '.flow-log-row[data-flow-id="t_broken"]',
        ) as HTMLElement
      ).click();
      const outcome = view.view.querySelector(
        '[data-flow-item="t_broken"] .flow-log-meta-broken',
      );
      assert.isOk(outcome, "the broken outcome is rendered");
      assert.include(
        outcome?.textContent ?? "",
        getString("log-detail-broken"),
        "the label rides along",
      );
      assert.notEqual(
        outcome?.textContent?.trim(),
        "⚠",
        "never the glyph alone",
      );
    });
  });
});
