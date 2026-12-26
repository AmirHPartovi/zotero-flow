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
