import "./globals";
import { assert } from "chai";
import { config } from "../package.json";
import { getString } from "../src/utils/locale";
import { bindTagSection } from "../src/ui/prefs-tags";

/**
 * The preference pane's Session tags section (FR-9 / #65, UI-UX-DESIGN
 * §2.7): the door into the tag manager. The manager itself is the
 * popover's own page (`test/tagview.test.ts`); the pane keeps the hint
 * and one button that opens that page in this window's popover — no
 * second list to drift from the first.
 */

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

describe("the pane's Session tags section — the door into the tag manager (FR-9)", function () {
  let win: _ZoteroTypes.MainWindow;
  let doc: Document;

  before(function () {
    win = Zotero.getMainWindows()[0]!;
    doc = win.document;
  });

  /** The pane mounted into the live window. */
  function mount() {
    const host = (
      doc as Document & { createXULElement?: (tag: string) => Element }
    ).createXULElement!.call(doc, "vbox");
    doc.documentElement!.append(host);
    host.append(doc.importNode(paneFragment(win), true) as Node);
    return host;
  }

  it("carries the hint and one Manage tags… button — the rows live on the popover's page", function () {
    const host = mount();
    try {
      const button = host.querySelector('[data-flow-tag-action="manage"]');
      assert.isOk(button, "the door is there");
      // The built markup's Fluent ids carry the addon prefix
      // (`zoteroflow-…`), exactly as the pane suite reads them.
      assert.isNotNull(
        host.querySelector(
          `[data-l10n-id="${config.addonRef}-prefpane-tags-hint"]`,
        ),
        "the hint explains where tags are managed",
      );
      assert.isNull(
        host.querySelector(`#${config.addonRef}-tag-list`),
        "no second tag list in the pane",
      );
      assert.isNull(
        host.querySelector('[data-flow-tag-action="add"]'),
        "no add row either",
      );
    } finally {
      host.remove();
    }
  });

  it("the button is labeled and opens the popover's tags page — bound once", function () {
    const host = mount();
    try {
      let opened = 0;
      bindTagSection(host, () => {
        opened += 1;
      });
      bindTagSection(host, () => {
        opened += 100; // a second bind must not stack a second listener
      });
      const button = host.querySelector(
        '[data-flow-tag-action="manage"]',
      ) as unknown as HTMLElement;
      assert.equal(
        button.getAttribute("label"),
        getString("prefpane-tag-manage"),
      );
      // The pane's buttons are XUL elements: the suite drives them the
      // way it drives every pane control — their `command` event, which
      // is what a real click fires and what the binder listens to.
      (button as unknown as EventTarget).dispatchEvent(
        new win.Event("command"),
      );
      assert.equal(opened, 1, "one binding, one call");
    } finally {
      host.remove();
    }
  });
});
