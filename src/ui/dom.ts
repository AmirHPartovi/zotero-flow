import { type TimerPhase, type TimerStatus } from "../core/timer";

/**
 * Shared DOM/format helpers for the FR-2 surfaces (chip, popover, title
 * countdown). Everything here is pure — no Zotero APIs — so the same
 * helpers run in production and in the test suite.
 */

export const XHTML_NS = "http://www.w3.org/1999/xhtml";
export const SVG_NS = "http://www.w3.org/2000/svg";

/** The state a FR-2 surface reflects: one of the intervals, or idle. */
export type FlowState = TimerPhase | "idle";

/** Map an engine snapshot onto the coarse UI state. */
export function flowStateOf(
  phase: TimerPhase | null,
  status: TimerStatus,
): FlowState {
  if (phase === null || status === "idle") {
    return "idle";
  }
  return phase;
}

/**
 * Countdown text (FR-2): `mm:ss` below one hour; at or above one hour
 * the chip's truncation rule applies — `h:mm` ("1:04:33" → "1:04").
 */
export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Ring geometry for an SVG circle of `size` px with `stroke` px stroke.
 * The dash math assumes `transform: rotate(-90deg)` so progress starts
 * at 12 o'clock and fills clockwise (UI-UX-DESIGN.md §2.2).
 */
export function ringGeometry(size: number, stroke: number) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  return { radius, circumference };
}

/** Stroke-dashoffset for `progress` (0–1) along the given circumference. */
export function dashOffset(circumference: number, progress: number): number {
  const clamped = Math.min(1, Math.max(0, progress));
  return circumference * (1 - clamped);
}

/**
 * Create an XHTML element in `doc` with attributes and children.
 * Text children are appended as text nodes.
 */
const HTML_TAGS = {
  div: "div",
  span: "span",
  strong: "strong",
  button: "button",
  input: "input",
  label: "label",
  p: "p",
} as const;

type HtmlTag = keyof typeof HTML_TAGS;
type HtmlElementFor<T extends HtmlTag> = T extends "div"
  ? HTMLDivElement
  : T extends "span"
    ? HTMLSpanElement
    : T extends "strong"
      ? HTMLElement
      : T extends "button"
        ? HTMLButtonElement
        : T extends "input"
          ? HTMLInputElement
          : T extends "label"
            ? HTMLLabelElement
            : HTMLParagraphElement;

export function htmlEl<T extends HtmlTag>(
  doc: Document,
  tag: T,
  attrs: Record<string, string> = {},
  ...children: (Node | string | null | undefined)[]
): HtmlElementFor<T> {
  const el = doc.createElementNS(XHTML_NS, HTML_TAGS[tag]) as HtmlElementFor<T>;
  for (const [name, value] of Object.entries(attrs)) {
    if (name === "class") {
      (el as unknown as HTMLElement).className = value;
    } else {
      el.setAttribute(name, value);
    }
  }
  append(doc, el, children);
  return el;
}

/** Create an SVG element in `doc` with attributes and children. */
export function svgEl(
  doc: Document,
  tag: string,
  attrs: Record<string, string | number> = {},
  ...children: (Node | string | null | undefined)[]
): SVGElement {
  const el = doc.createElementNS(SVG_NS, tag) as unknown as SVGElement;
  for (const [name, value] of Object.entries(attrs)) {
    el.setAttribute(name, String(value));
  }
  append(doc, el, children);
  return el;
}

/** Structural append target that accepts both XHTML and SVG elements. */
interface AppendTarget extends Node {
  append(node: Node): void;
}

function append(
  doc: Document,
  el: AppendTarget,
  children: (Node | string | null | undefined)[],
): void {
  for (const child of children) {
    if (child === null || child === undefined) {
      continue;
    }
    el.append(typeof child === "string" ? doc.createTextNode(child) : child);
  }
}

/**
 * Inline icon set — 24 × 24 viewBox, feather-style strokes. Each entry
 * is the inner SVG markup; the wrapper svg gets `currentColor`.
 */
export const ICONS = {
  play: '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none" />',
  pause:
    '<rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none" />' +
    '<rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none" />',
  skip:
    '<path d="M5 5v14l8.5-7z" fill="currentColor" stroke="none" />' +
    '<path d="M17.5 5h2v14h-2z" fill="currentColor" stroke="none" />',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none" />',
  gear:
    '<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />' +
    '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />',
  close:
    '<path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />',
  chevronRight:
    '<path d="M9 5.5l6.5 6.5L9 18.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />',
  chevronLeft:
    '<path d="M15 5.5L8.5 12l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />',
  chevronUp:
    '<path d="M5.5 15l6.5-6.5L18.5 15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />',
  chevronDown:
    '<path d="M5.5 9l6.5 6.5L18.5 9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />',
  check:
    '<path d="M4.5 12.5l5 5L19.5 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />',
  history:
    '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8" />' +
    '<path d="M12 7.2v4.8l3.4 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  plus: '<path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />',
  minus:
    '<path d="M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />',
  chart:
    '<path d="M5 20v-7M12 20V5M19 20V9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />',
  volume:
    '<path d="M11.5 4.5L6.5 9H3v6h3.5l5 4.5v-15z" fill="currentColor" stroke="none" />' +
    '<path d="M15 8.5a5.2 5.2 0 0 1 0 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  // Mute-all (FR-3 / #69): the speaker with its waves struck out.
  volumeMuted:
    '<path d="M11.5 4.5L6.5 9H3v6h3.5l5 4.5v-15z" fill="currentColor" stroke="none" />' +
    '<path d="M16 9.5l5 5M21 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  // The metronome (FR-3 / #69): a tapered body, its pendulum and weight.
  metronome:
    '<path d="M9.5 3.5h5l3.5 17h-12z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />' +
    '<path d="M12 16.5L16.5 7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />' +
    '<circle cx="16.5" cy="7.5" r="1.5" fill="currentColor" stroke="none" />',
  // Soundscape glyphs (FR-4 / #8) — one per library entry.
  rain:
    '<path d="M6.5 13.5a3.5 3.5 0 0 1 .4-6.98A5 5 0 0 1 16.6 7.6a3.3 3.3 0 0 1-.2 6.4H7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />' +
    '<path d="M8.5 16.5l-.9 2.4M12.5 16.5l-.9 2.4M16.5 16.5l-.9 2.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  // Noise colors: brown = a long, deep wave; pink = a denser one.
  brown:
    '<path d="M2.5 12c2.4 0 2.4-5 4.8-5s2.4 10 4.8 10 2.4-10 4.8-10 2.4 5 4.8 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  pink: '<path d="M2.5 12c1.6 0 1.6-5 3.2-5s1.6 10 3.2 10 1.6-10 3.2-10 1.6 10 3.2 10 1.6-5 3.2-5 1.6-5 3.2-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  cafe:
    '<path d="M18 8h1a4 4 0 0 1 0 8h-1M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />' +
    '<path d="M6 1v3M10 1v3M14 1v3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  fireplace:
    '<path d="M12 2.5c3.2 3.6-.7 5.4 1.7 8.7.5-1 1.1-1.7 1.9-2.2.4 1 .6 2 .6 2.9a4.7 4.7 0 0 1-9.4 0c0-3.9 3.2-5.7 5.2-9.4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />',
  forest:
    '<path d="M12 2.5L6.8 10h2.7L5.9 16h12.2l-3.6-6h2.7L12 2.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />' +
    '<path d="M12 16v5.5M8.5 21.5h7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  waves:
    '<path d="M2 8c2.5 0 2.5 2 5 2s2.5-2 5-2 2.5 2 5 2 2.5-2 5-2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />' +
    '<path d="M2 15c2.5 0 2.5 2 5 2s2.5-2 5-2 2.5 2 5 2 2.5-2 5-2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  wind: '<path d="M9.59 4.59A2 2 0 1 1 11 8H2m10.59 11.41A2 2 0 1 0 14 16H2m15.73-8.27A2.5 2.5 0 1 1 19.5 12H2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />',
  crickets:
    '<path d="M20.5 13.2A8.5 8.5 0 1 1 10.8 3.5a7 7 0 0 0 9.7 9.7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />' +
    '<path d="M14.5 8.5a2.5 2.5 0 0 1 2.2-2.4M16.5 13a5 5 0 0 1 4.3-4.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />',
  keyboard:
    '<rect x="2.5" y="6.5" width="19" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8" />' +
    '<path d="M6.5 10.5h.01M10.3 10.5h.01M14 10.5h.01M17.7 10.5h.01M6.5 14h.01M17.7 14h.01M9.5 14h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />',
  // Item/collection glyphs (FR-7 / #12): the picker's candidate rows
  // and the log view's linked-session affordances.
  document:
    '<path d="M14 2.5H6.5A1.5 1.5 0 0 0 5 4v16a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 20V7.5L14 2.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />' +
    '<path d="M14 2.5v5h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />',
  collection:
    '<path d="M3.5 6.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V6.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />',
  // Commitment-mode glyphs (FR-5 / #10): the lock on the chip & popover
  // header, and the exit door on the 3-second-hold emergency button.
  lock:
    '<rect x="5" y="11" width="14" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.8" />' +
    '<path d="M8 11V7a4 4 0 0 1 8 0v4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  // Commitment off (#71): the same lock, its shackle open.
  lockOpen:
    '<rect x="5" y="11" width="14" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.8" />' +
    '<path d="M8 11V7a4 4 0 0 1 7.6-1.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  exit:
    '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />' +
    '<path d="M16 17l5-5-5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />' +
    '<path d="M21 12H9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />',
  // The ⋯ overflow button of the To-Do window's menus (FR-17 / #85).
  more:
    '<circle cx="5" cy="12" r="1.9" fill="currentColor" stroke="none" />' +
    '<circle cx="12" cy="12" r="1.9" fill="currentColor" stroke="none" />' +
    '<circle cx="19" cy="12" r="1.9" fill="currentColor" stroke="none" />',
} as const;

export type IconName = keyof typeof ICONS;

/** An `<svg>` icon element (`aria-hidden`, sized via CSS or `size`). */
export function icon(doc: Document, name: IconName, size?: number): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg") as unknown as SVGElement;
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add(`flow-icon-${name}`);
  if (size !== undefined) {
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
  }
  svg.innerHTML = ICONS[name];
  return svg;
}
