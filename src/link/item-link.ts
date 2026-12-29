/**
 * Item & collection detection and resolution (FR-7 / #12, ARCHITECTURE
 * §2 + §5): a session's task is the Zotero item being read, its project
 * the collection that contains it — auto-detected from context, manually
 * overridable through the popover's picker, stored as a snapshot frozen
 * at session time so log entries survive item deletion or renaming.
 *
 * This is the single adapter module over Zotero's item/collection/reader
 * APIs (ARCHITECTURE §5): every internal or version-sensitive surface
 * (`reader.itemID`, `Reader._readers`, a window's `Zotero_Tabs`) is
 * feature-detected here, so a future Zotero breakage is a one-file fix.
 * The pure helpers (`pickPrimaryCollection`, `rankCandidates`,
 * `chooseDetectedKey`) carry the logic and are unit-tested directly.
 *
 * Detection order (FR-7): the item open in the active reader tab wins;
 * when the library tab is focused, the pane's selected item is used; a
 * selected attachment resolves to its parent item (the paper being
 * read). Notes never qualify. Without any of those — no reader open,
 * nothing selected, multiple main windows with none focused — detection
 * returns null and the task row stays free text.
 */

/** The frozen item/collection snapshot a session record carries (FR-7). */
export interface LinkedItemSnapshot {
  /** Zotero item key (the record's `itemId`, "" when only a collection). */
  itemId: string;
  /** Display title frozen at link time — survives item renaming. */
  itemTitle: string;
  /** Primary collection key ("" when the item has no collection). */
  collectionId: string;
  /** Primary collection name frozen at link time. */
  collectionName: string;
}

/** One row of the popover's item/collection search picker. */
export interface LinkedCandidate {
  kind: "item" | "collection";
  /** Zotero key of the item or collection. */
  key: string;
  /** Display title (item title / collection name). */
  title: string;
}

/** Structural view of a Zotero collection the pure helpers work with. */
export interface CollectionLike {
  key?: string;
  name?: string;
}

/**
 * The primary collection of an item: its first parent collection by
 * name — deterministic across runs and libraries. An item without a
 * collection (FR-7 edge case) yields null.
 */
export function pickPrimaryCollection(
  collections: readonly CollectionLike[],
): CollectionLike | null {
  const valid = collections.filter(
    (collection): collection is { key: string; name: string } =>
      typeof collection.key === "string" &&
      collection.key !== "" &&
      typeof collection.name === "string",
  );
  if (valid.length === 0) {
    return null;
  }
  return [...valid].sort((a, b) => a.name.localeCompare(b.name))[0] ?? null;
}

/**
 * Rank picker candidates for a query: title `startsWith` (case
 * insensitive) before mere `includes`, then alphabetical — stable, so
 * equal matches keep their fetch order. Pure, over already-fetched
 * candidates.
 */
export function rankCandidates(
  query: string,
  candidates: readonly LinkedCandidate[],
  limit: number,
): LinkedCandidate[] {
  const needle = query.trim().toLocaleLowerCase();
  const scored = candidates.map((candidate, index) => {
    const title = candidate.title.toLocaleLowerCase();
    const rank =
      needle === ""
        ? 1
        : title.startsWith(needle)
          ? 0
          : title.includes(needle)
            ? 1
            : 2;
    return { candidate, index, rank };
  });
  scored.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return scored
    .filter((entry) => entry.rank < 2)
    .slice(0, Math.max(0, limit))
    .map((entry) => entry.candidate);
}

/**
 * The pure core of auto-detection: a reader item always wins over the
 * library selection (FR-7); attachments resolve to their parent key;
 * notes never qualify.
 */
export function chooseDetectedKey(candidates: {
  readerItemKey: string | null;
  /** Selected item keys, in the pane's selection order. */
  selectedKeys: readonly string[];
  /** Attachment key → parent item key ("" when it has no parent). */
  parentOf: (key: string) => string;
}): string | null {
  if (candidates.readerItemKey) {
    return candidates.readerItemKey;
  }
  for (const key of candidates.selectedKeys) {
    const parent = candidates.parentOf(key);
    if (parent) {
      return parent;
    }
  }
  return null;
}

// ---------------------------------------------------------------------
// Adapter over Zotero — every access feature-detected (§5)
// ---------------------------------------------------------------------

/** Structural view of a Zotero item the adapter needs. */
interface ItemLike {
  id?: number;
  key?: string;
  isAttachment?: () => boolean;
  isNote?: () => boolean;
  parentItemID?: number | false | null;
  getDisplayTitle?: () => string;
}

/** Structural view of a reader instance. */
interface ReaderLike {
  itemID?: number;
  _itemID?: number;
  tabID?: string;
  _tabID?: string;
}

/** Structural view of a window's tab strip. */
interface TabsLike {
  selectedType?: string;
  selectedID?: string;
  select?: (tabID: string) => void;
}

/** Structural view of a ZoteroPane. */
interface PaneLike {
  getSelectedItems?: () => Array<Record<string, unknown>>;
  selectItem?: (itemID: number) => Promise<boolean | void>;
}

/** Structural view of the tag objects `item.getTags()` returns. */
export interface TagLike {
  tag?: string;
}

function itemKey(item: ItemLike | undefined | null): string | null {
  return typeof item?.key === "string" && item.key ? item.key : null;
}

function itemID(item: ItemLike | undefined | null): number | null {
  return typeof item?.id === "number" ? item.id : null;
}

/** The Zotero item behind a key/id, or null (missing or API absent). */
function getItem(keyOrID: string | number): ItemLike | null {
  try {
    const items = (
      Zotero as unknown as {
        Items?: { get?: (k: string | number) => unknown };
      }
    ).Items;
    const item = items?.get?.(keyOrID);
    return (item as ItemLike | undefined | null) ?? null;
  } catch {
    return null;
  }
}

/**
 * A reader's item id, feature-detecting the public getter and the
 * internal field (the §5 isolation: a rename here is a one-line fix).
 */
function readerItemID(reader: ReaderLike | undefined | null): number | null {
  if (typeof reader?.itemID === "number") {
    return reader.itemID;
  }
  if (typeof reader?._itemID === "number") {
    return reader._itemID;
  }
  return null;
}

/** The tab id of an open reader, for click-through selection. */
function readerTabID(reader: ReaderLike | undefined | null): string | null {
  if (typeof reader?.tabID === "string") {
    return reader.tabID;
  }
  if (typeof reader?._tabID === "string") {
    return reader._tabID;
  }
  return null;
}

/**
 * The display item of a selected/linked one: attachments resolve to
 * their parent item (the paper the PDF belongs to); notes never
 * qualify; everything else stands. Null = unusable for linking.
 */
export function displayItemOf(item: ItemLike | null): ItemLike | null {
  if (!item) {
    return null;
  }
  try {
    if (item.isAttachment?.()) {
      const parent =
        typeof item.parentItemID === "number"
          ? getItem(item.parentItemID)
          : null;
      return parent ?? null;
    }
    if (item.isNote?.()) {
      return null;
    }
  } catch {
    return null;
  }
  return item;
}

/** The most recently active Zotero main window (multi-window safe). */
function activeMainWindow(win?: Window | null): Window | null {
  const zotero = Zotero as unknown as {
    getMainWindows?: () => Window[];
  };
  const mains = zotero.getMainWindows?.() ?? [];
  if (mains.length === 0) {
    return null;
  }
  if (win && mains.includes(win)) {
    return win;
  }
  const services = (
    globalThis as typeof globalThis & {
      Services?: { focus?: { activeWindow?: unknown } };
    }
  ).Services;
  const active = services?.focus?.activeWindow;
  if (active instanceof Window) {
    const hit = mains.find((main) => main === active);
    if (hit) {
      return hit;
    }
  }
  return mains[mains.length - 1] ?? null;
}

/** The ZoteroPane of a window (or the active one) — or null. */
function zoteroPaneOf(win?: Window | null): PaneLike | null {
  const zotero = Zotero as unknown as {
    getActiveZoteroPane?: () => unknown;
  };
  try {
    const active = zotero.getActiveZoteroPane?.();
    if (active && typeof active === "object") {
      const pane = active as PaneLike;
      if (typeof pane.getSelectedItems === "function") {
        return pane;
      }
    }
  } catch {
    // fall through to the window's own pane below
  }
  const pane = (win as (Window & { ZoteroPane?: PaneLike }) | null)?.ZoteroPane;
  return typeof pane?.getSelectedItems === "function" ? pane : null;
}

/**
 * Auto-detect the item a new session should be attributed to (FR-7):
 * the item open in the active reader tab, else the library pane's
 * selected item. Returns the item *key* (or null — the free-text
 * fallback). Safe to call anywhere: every access is feature-detected.
 */
export function detectActiveItemKey(win?: Window | null): string | null {
  const mainWin = activeMainWindow(win);
  const tabs = (mainWin as (Window & { Zotero_Tabs?: TabsLike }) | null)
    ?.Zotero_Tabs;
  // 1) The active reader tab wins.
  if (tabs?.selectedType === "reader" && typeof tabs.selectedID === "string") {
    const reader = (
      Zotero as unknown as {
        Reader?: { getByTabID?: (tabID: string) => unknown };
      }
    ).Reader?.getByTabID?.(tabs.selectedID) as ReaderLike | undefined;
    const id = readerItemID(reader);
    if (id !== null) {
      const display = displayItemOf(getItem(id));
      const key = itemKey(display);
      if (key) {
        return key;
      }
    }
  }
  // 2) The library tab: the pane's selected item.
  const pane = zoteroPaneOf(mainWin);
  const selectedKeys: string[] = [];
  try {
    const rawItems = pane?.getSelectedItems?.() ?? [];
    for (const raw of rawItems) {
      const key = itemKey(raw as ItemLike);
      if (key) {
        selectedKeys.push(key);
      }
    }
  } catch {
    // unreadable selection — treat as nothing selected
  }
  return chooseDetectedKey({
    readerItemKey: null,
    selectedKeys,
    parentOf: (key) => itemKey(displayItemOf(getItem(key))) ?? "",
  });
}

/**
 * Build the frozen snapshot for an item key: display title plus the
 * primary collection's key/name at link time (FR-7 — "items without a
 * collection" land with empty collection fields). Null when the item
 * cannot be resolved (deleted or API absent).
 */
export async function resolveItemSnapshot(
  key: string,
): Promise<LinkedItemSnapshot | null> {
  const display = displayItemOf(getItem(key));
  const keyOfDisplay = itemKey(display);
  const title = display?.getDisplayTitle?.call(display) ?? "";
  if (!display || !keyOfDisplay || !title) {
    return null;
  }
  let collections: CollectionLike[] = [];
  try {
    const raw = await (
      display as unknown as {
        getCollections?: () => Promise<CollectionLike[]>;
      }
    ).getCollections?.();
    if (Array.isArray(raw)) {
      collections = raw;
    }
  } catch {
    collections = [];
  }
  const primary = pickPrimaryCollection(collections);
  return {
    itemId: keyOfDisplay,
    itemTitle: title,
    collectionId: primary?.key ?? "",
    collectionName: primary?.name ?? "",
  };
}

/**
 * The tag names of a linked item (FR-9 suggestions) — its own Zotero
 * tags, attachments resolved to the parent. Sync and defensive: any
 * failure yields no suggestions.
 */
export function getItemTagNames(key: string): string[] {
  const display = displayItemOf(getItem(key));
  if (!display) {
    return [];
  }
  try {
    const tags = (
      display as unknown as { getTags?: () => TagLike[] }
    ).getTags?.();
    if (!Array.isArray(tags)) {
      return [];
    }
    const names: string[] = [];
    for (const tag of tags) {
      if (typeof tag?.tag === "string" && tag.tag.trim()) {
        names.push(tag.tag.trim());
      }
    }
    return names;
  } catch {
    return [];
  }
}

/**
 * Search the library for picker candidates (FR-7 manual override):
 * top-level items matching the query in the title, plus collections
 * matching by name. Everything is feature-detected — a failing search
 * API simply yields no item rows.
 */
export async function searchLinkCandidates(
  query: string,
  limit = 8,
): Promise<LinkedCandidate[]> {
  const needle = query.trim();
  if (needle === "") {
    return [];
  }
  const items = await searchItemsByTitle(needle, limit);
  const collections = await searchCollectionsByName(needle, limit);
  return rankCandidates(needle, [...items, ...collections], limit);
}

/** Title search through `Zotero.Search` with a whole-library fallback. */
async function searchItemsByTitle(
  query: string,
  limit: number,
): Promise<LinkedCandidate[]> {
  const zotero = Zotero as unknown as {
    Search?: new () => unknown;
    Libraries?: { userLibraryID?: number };
    Items?: {
      getAll?: (libraryID: number) => Promise<unknown[]>;
      getAsync?: (ids: number[]) => Promise<unknown[]>;
    };
  };
  try {
    // Preferred: the indexed search API (title contains, no children).
    if (typeof zotero.Search === "function") {
      const search = new zotero.Search() as {
        libraryID?: number;
        addCondition: (
          condition: string,
          operator: string,
          value?: unknown,
        ) => void;
        search: () => Promise<number[]>;
      };
      if (typeof zotero.Libraries?.userLibraryID === "number") {
        search.libraryID = zotero.Libraries.userLibraryID;
      }
      search.addCondition("title", "contains", query);
      search.addCondition("noChildren", "true");
      const ids = await search.search();
      const got = (await zotero.Items?.getAsync?.(ids)) ?? [];
      return got
        .map((raw): LinkedCandidate | null => {
          const item = displayItemOf(raw as ItemLike);
          const key = itemKey(item);
          const title = item?.getDisplayTitle?.call(item) ?? "";
          return key && title ? { kind: "item", key, title } : null;
        })
        .filter((entry): entry is LinkedCandidate => entry !== null);
    }
  } catch {
    // fall through to the whole-library scan below
  }
  try {
    // Fallback: one in-memory pass — small libraries behave the same.
    const libraryID = zotero.Libraries?.userLibraryID ?? 1;
    const all = (await zotero.Items?.getAll?.(libraryID)) ?? [];
    const needle = query.toLocaleLowerCase();
    return all
      .map((raw): LinkedCandidate | null => {
        const item = raw as ItemLike;
        if (item.isNote?.() || item.isAttachment?.()) {
          return null;
        }
        const key = itemKey(item);
        const title = item.getDisplayTitle?.() ?? "";
        return key && title.toLocaleLowerCase().includes(needle)
          ? { kind: "item", key, title }
          : null;
      })
      .filter((entry): entry is LinkedCandidate => entry !== null)
      .slice(0, limit);
  } catch {
    return [];
  }
}

/** Collection name search (collections are few — an in-memory filter). */
async function searchCollectionsByName(
  query: string,
  limit: number,
): Promise<LinkedCandidate[]> {
  try {
    const zotero = Zotero as unknown as {
      Libraries?: { userLibraryID?: number };
      Collections?: {
        getAll?: () => Promise<CollectionLike[]>;
        getByLibrary?: (libraryID: number) => Promise<CollectionLike[]>;
      };
    };
    let all: CollectionLike[] | undefined;
    try {
      all = await zotero.Collections?.getAll?.();
    } catch {
      // older API shape — the by-library listing below
    }
    if (!Array.isArray(all)) {
      const libraryID = zotero.Libraries?.userLibraryID ?? 1;
      all = await zotero.Collections?.getByLibrary?.(libraryID);
    }
    if (!Array.isArray(all)) {
      return [];
    }
    const needle = query.toLocaleLowerCase();
    return all
      .filter((collection) => {
        const name = collection.name ?? "";
        return name.toLocaleLowerCase().includes(needle);
      })
      .slice(0, limit)
      .map((collection) => ({
        kind: "collection" as const,
        key: collection.key ?? "",
        title: collection.name ?? "",
      }))
      .filter((entry) => entry.key !== "");
  } catch {
    return [];
  }
}

/**
 * Click-through (FR-7): open the item a past session was linked to —
 * its already-open reader tab if it has one, else selected in the
 * library. False when the item no longer exists or nothing could be
 * driven.
 */
export async function openLinkedItem(
  key: string,
  win?: Window | null,
): Promise<boolean> {
  const display = displayItemOf(getItem(key));
  const id = itemID(display);
  if (!display || id === null) {
    return false;
  }
  const mainWin = activeMainWindow(win);
  if (!mainWin) {
    return false;
  }
  const tabs = (mainWin as Window & { Zotero_Tabs?: TabsLike }).Zotero_Tabs;
  // 1) Already open in a reader tab → select that tab.
  const tabID = readerTabIDOfItem(id);
  if (tabID !== null && tabs?.select) {
    try {
      tabs.select(tabID);
      return true;
    } catch {
      // fall through to the library selection
    }
  }
  // 2) Select in the library (switching away from a reader tab first).
  const pane = zoteroPaneOf(mainWin);
  if (!pane?.selectItem) {
    return false;
  }
  try {
    tabs?.select?.("zotero-pane");
    const ok = await pane.selectItem(id);
    return ok !== false;
  } catch {
    return false;
  }
}

/** Find an open reader tab showing the item (null = none / API absent). */
function readerTabIDOfItem(itemID: number): string | null {
  try {
    const readers = (
      Zotero as unknown as {
        Reader?: { _readers?: ReaderLike[] };
      }
    ).Reader?._readers;
    if (!Array.isArray(readers)) {
      return null;
    }
    for (const reader of readers) {
      if (readerItemID(reader) === itemID) {
        return readerTabID(reader);
      }
    }
  } catch {
    // internal API absent — library selection only
  }
  return null;
}
