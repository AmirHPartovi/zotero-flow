import type { FluentMessageId } from "../../typings/i10n";
import type { StreakInfo } from "../stats/aggregate";
import {
  computeDashboard,
  previousStatsWindow,
  resolveStatsWindow,
  STATS_RANGES,
  type StatsBar,
  type StatsDashboard,
  type StatsGranularity,
  type StatsRange,
} from "../stats/dashboard";
import {
  computeBreakdown,
  computeHeatmap,
  HEATMAP_WEEKS,
  recordsInWindow,
  type Breakdown,
  type BreakdownRow,
  type Heatmap,
} from "../stats/lookback";
import type { StatsSource } from "../stats/source";
import type { SessionRecord } from "../store/session-store";
import { getDayStartHour } from "../store/prefs";
import { readTagColors } from "../store/tags";
import { getString } from "../utils/locale";
import { htmlEl, icon, svgEl } from "./dom";

/**
 * The statistics dashboard (FR-12 / #20, UI-UX-DESIGN §2.6): a
 * window-level overlay — the header with the range control, three KPI
 * cards (focus time with its trend badge, sessions against the range's
 * goal, the current streak), the tag-colored stacked bar chart with
 * its legend, and the calm empty state. Pure DOM over the injected
 * `StatsSource`: the production adapter reads the session service, the
 * acceptance suite scripts records in memory. Every number comes from
 * `computeDashboard` (pure), so what the view shows reconciles with the
 * session log by construction.
 *
 * The view never owns its position or keyboard — that is the panel
 * manager's (`stats-panel.ts`), the same split as the popover and the
 * toolbar. Styles live in `addon/content/stats.css`.
 */

export interface StatsViewOptions {
  doc: Document;
  /** The log reader; null = the view explains the log is unavailable. */
  source: StatsSource | null;
  /** The chart palette source (production: the `tagColors` pref). */
  colors?: () => Record<string, string>;
  /** The day boundary source (production: the `dayStartHour` pref). */
  dayStartHour?: () => number;
  /** The clock (tests script it so ranges land deterministically). */
  now?: () => Date;
  /** The close button routes here (the panel manager closes itself). */
  onClose?: () => void;
  /** An item row's click (FR-12 / #21): the host opens the item (#12). */
  onOpenItem?: (itemId: string) => void;
  /** The export row's CSV button (FR-13 / #22): the range's records. */
  onExportCsv?: (records: readonly SessionRecord[], range: StatsRange) => void;
  /** The export row's backup button (FR-13 / #22). */
  onBackup?: () => void;
}

export interface StatsViewUI {
  /** The dashboard's root element (the panel manager appends it). */
  readonly view: HTMLElement;
  /** Re-read the log and re-render the current range. */
  sync(): Promise<void>;
  /** Switch the range and render it. */
  setRange(range: StatsRange): Promise<void>;
  readonly range: StatsRange;
  /** Focus the active range button (the panel's initial focus). */
  focus(): void;
}

/** The chart's drawing box (SVG user units). */
const CHART_WIDTH = 640;
const CHART_HEIGHT = 120;
const AXIS_HEIGHT = 22;
const MAX_BAR_WIDTH = 28;
/** Thinner than this, a segment is a sliver: not drawn. */
const MIN_SEGMENT_HEIGHT = 0.25;
/** Hour-axis labels every six hours. */
const HOUR_LABEL_EVERY = 6;
/** The 30-day axis labels the 1st, 6th, 11th… of the month. */
const MONTH_DAY_LABEL_EVERY = 5;
/** Monthly bars denser than this are labeled every other bar. */
const MONTH_LABEL_LIMIT = 12;
/** Heatmap cells: GitHub-style squares with a 3 px gutter. */
const HEAT_CELL = 11;
const HEAT_GAP = 3;
/** Weekday labels sit in a gutter left of the grid. */
const HEAT_GUTTER = 30;
/** Breakdown tables show this many rows before "show all". */
const TABLE_TOP = 10;

const RANGE_LABEL: Record<StatsRange, FluentMessageId> = {
  today: "stats-range-today",
  week: "stats-range-week",
  month: "stats-range-month",
  all: "stats-range-all",
};

const FOCUS_LABEL: Record<StatsRange, FluentMessageId> = {
  today: "stats-focus-today",
  week: "stats-focus-week",
  month: "stats-focus-month",
  all: "stats-focus-all",
};

const CHART_CAPTION: Record<StatsGranularity, FluentMessageId> = {
  hour: "stats-chart-hour",
  day: "stats-chart-day",
  month: "stats-chart-month",
};

const TREND_MESSAGE: Record<"up" | "down" | "flat", FluentMessageId> = {
  up: "stats-trend-up",
  down: "stats-trend-down",
  flat: "stats-trend-flat",
};

/** `11h 22m` / `45m` / `<1m` / `0m` — the dashboard's duration text. */
export function formatFocusDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return "0m";
  }
  const total = Math.round(minutes);
  if (total === 0) {
    return "<1m";
  }
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours === 0) {
    return `${mins}m`;
  }
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

/** Local `HH:00` for an hour bar. */
function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

/** The axis text of one bar ("" = no label at this density). */
function axisLabelOf(
  bar: StatsBar,
  index: number,
  count: number,
  granularity: StatsGranularity,
): string {
  const date = bar.start;
  if (granularity === "hour") {
    return date.getHours() % HOUR_LABEL_EVERY === 0
      ? hourLabel(date.getHours())
      : "";
  }
  if (granularity === "month") {
    const every = count > MONTH_LABEL_LIMIT ? 2 : 1;
    if (index % every !== (count - 1) % every) {
      return "";
    }
    return date.toLocaleDateString(undefined, { month: "short" });
  }
  if (index === count - 1) {
    return getString("log-day-today");
  }
  if (count <= 7) {
    return date.toLocaleDateString(undefined, { weekday: "short" });
  }
  return date.getDate() % MONTH_DAY_LABEL_EVERY === 1
    ? String(date.getDate())
    : "";
}

/** The tooltip of one bar: the bucket's name and its honest total. */
function tooltipOf(bar: StatsBar, granularity: StatsGranularity): string {
  const duration = formatFocusDuration(bar.focusMinutes);
  if (granularity === "hour") {
    return `${hourLabel(bar.start.getHours())} · ${duration}`;
  }
  if (granularity === "month") {
    return `${bar.start.toLocaleDateString(undefined, { month: "long", year: "numeric" })} · ${duration}`;
  }
  return `${bar.start.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} · ${duration}`;
}

/** The tag-color custom property every colored element carries. */
function colorStyle(color: string | null): string {
  return color === null ? "" : `--flow-tag-color: ${color};`;
}

export function createStatsView(options: StatsViewOptions): StatsViewUI {
  const {
    doc,
    source,
    colors = readTagColors,
    dayStartHour = getDayStartHour,
    now: nowFn = () => new Date(),
    onClose,
    onOpenItem,
    onExportCsv,
    onBackup,
  } = options;

  let range: StatsRange = "week";
  /** Guards against an older read rendering over a newer one. */
  let syncToken = 0;
  /** The current range's records — what the CSV button exports. */
  let rangeRecords: readonly SessionRecord[] = [];

  // ------------------------------------------------------------------
  // DOM
  // ------------------------------------------------------------------

  const view = htmlEl(doc, "div", {
    class: "flow-stats",
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": "flow-stats-title",
    "data-flow-range": range,
    tabindex: "-1",
  });

  const closeButton = htmlEl(doc, "button", {
    class: "flow-btn-ghost",
    type: "button",
    title: getString("control-close"),
    "aria-label": getString("control-close"),
    "data-flow-action": "close",
  });
  closeButton.append(icon(doc, "close", 16));

  const rangeGroup = htmlEl(doc, "div", {
    class: "flow-stats-ranges",
    role: "group",
    "aria-label": getString("stats-range-label"),
  });
  for (const name of STATS_RANGES) {
    rangeGroup.append(
      htmlEl(
        doc,
        "button",
        {
          class: "flow-stats-range",
          type: "button",
          "data-flow-range": name,
          "aria-pressed": name === range ? "true" : "false",
        },
        getString(RANGE_LABEL[name]),
      ),
    );
  }

  view.append(
    htmlEl(
      doc,
      "div",
      { class: "flow-stats-header" },
      htmlEl(
        doc,
        "div",
        { class: "flow-stats-title", id: "flow-stats-title" },
        getString("stats-title"),
      ),
      rangeGroup,
      closeButton,
    ),
  );

  const body = htmlEl(doc, "div", { class: "flow-stats-body" });
  view.append(body);
  view.addEventListener("click", onClick);

  function onClick(event: Event): void {
    const target = event.target as Element | null;
    if (!target) {
      return;
    }
    // An item row opens its item (#12's resolution, through the host).
    const row = target.closest("button[data-flow-item]");
    if (row) {
      onOpenItem?.(row.getAttribute("data-flow-item") ?? "");
      return;
    }
    // The export row (FR-13): the range's records as CSV, or a backup.
    const action = target
      .closest("button[data-flow-action]")
      ?.getAttribute("data-flow-action");
    if (action === "export-csv") {
      onExportCsv?.(rangeRecords, range);
      return;
    }
    if (action === "backup") {
      onBackup?.();
      return;
    }
    // "Show all" / "Show top 10" toggles one table's long tail.
    const more = target.closest('button[data-flow-action="show-all"]');
    if (more) {
      const table = more.closest(".flow-stats-table");
      const all = table?.getAttribute("data-flow-all") !== "true";
      table?.setAttribute("data-flow-all", all ? "true" : "false");
      more.textContent = getString(all ? "stats-show-top" : "stats-show-all", {
        args: { count: Number(table?.getAttribute("data-flow-rows") ?? 0) },
      });
      for (const item of table?.querySelectorAll("[data-flow-row]") ?? []) {
        const index = Number(item.getAttribute("data-flow-row"));
        (item as HTMLElement).hidden = !all && index >= TABLE_TOP;
      }
      return;
    }
    // The close button first; then the range buttons (the root itself
    // carries data-flow-range for the stylesheet, so match buttons only).
    if (target.closest('button[data-flow-action="close"]')) {
      onClose?.();
      return;
    }
    const picked = target
      .closest("button[data-flow-range]")
      ?.getAttribute("data-flow-range");
    if (picked && (STATS_RANGES as readonly string[]).includes(picked)) {
      void setRange(picked as StatsRange);
    }
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------

  /** A KPI card: caption, the big number line, a sub line. */
  function kpiCard(
    name: "focus" | "sessions" | "streak",
    label: string,
  ): HTMLElement {
    const card = htmlEl(doc, "div", {
      class: "flow-stats-kpi",
      "data-flow-kpi": name,
    });
    card.append(
      htmlEl(doc, "div", { class: "flow-stats-kpi-label" }, label),
      htmlEl(doc, "div", { class: "flow-stats-kpi-value" }),
      htmlEl(doc, "div", { class: "flow-stats-kpi-sub" }),
    );
    return card;
  }

  function renderKpis(
    dashboard: StatsDashboard,
    streak: StreakInfo,
  ): HTMLElement {
    const row = htmlEl(doc, "div", { class: "flow-stats-kpis" });

    // Focus time + the trend badge vs the previous period.
    const focus = kpiCard("focus", getString(FOCUS_LABEL[dashboard.range]));
    const focusValue = focus.querySelector(".flow-stats-kpi-value")!;
    focusValue.append(
      htmlEl(
        doc,
        "span",
        { class: "flow-stats-kpi-number" },
        formatFocusDuration(dashboard.focusMinutes),
      ),
    );
    const focusSub = focus.querySelector(".flow-stats-kpi-sub")!;
    if (dashboard.trendPercent !== null) {
      const direction =
        dashboard.trendPercent > 0
          ? "up"
          : dashboard.trendPercent < 0
            ? "down"
            : "flat";
      const message = TREND_MESSAGE[direction];
      const badge = htmlEl(
        doc,
        "span",
        {
          class: "flow-stats-trend",
          "data-flow-trend": direction,
          title: getString(message, "hint"),
          "aria-label": getString(message, "hint"),
        },
        direction === "flat"
          ? getString(message)
          : getString(message, {
              args: { percent: Math.abs(dashboard.trendPercent) },
            }),
      );
      focusValue.append(badge);
      focusSub.textContent = getString("stats-focus-previous", {
        args: {
          duration: formatFocusDuration(dashboard.previousFocusMinutes ?? 0),
        },
      });
    }
    row.append(focus);

    // Sessions against the range's goal (the daily goal × its days).
    const sessions = kpiCard("sessions", getString("stats-kpi-sessions"));
    sessions
      .querySelector(".flow-stats-kpi-value")!
      .append(
        htmlEl(
          doc,
          "span",
          { class: "flow-stats-kpi-number" },
          String(dashboard.completedFocusSessions),
        ),
      );
    const sessionsSub = sessions.querySelector(".flow-stats-kpi-sub")!;
    if (dashboard.goalTarget === null || dashboard.goalMode === null) {
      // All: no period to scale a daily goal to — the spread instead.
      sessionsSub.textContent = getString("stats-active-days", {
        args: { count: dashboard.activeDays },
      });
    } else {
      const achieved =
        dashboard.goalMode === "minutes"
          ? dashboard.focusMinutes
          : dashboard.completedFocusSessions;
      const fraction =
        dashboard.goalTarget > 0
          ? Math.min(1, achieved / dashboard.goalTarget)
          : 0;
      sessionsSub.textContent =
        dashboard.goalMode === "sessions"
          ? getString("stats-sessions-of-goal", {
              args: { target: dashboard.goalTarget },
            })
          : getString("stats-minutes-of-goal", {
              args: { target: dashboard.goalTarget },
            });
      const fill = htmlEl(doc, "div", { class: "flow-goal-fill" });
      fill.style.width = `${Math.round(fraction * 100)}%`;
      sessionsSub.append(
        htmlEl(
          doc,
          "div",
          {
            class: "flow-goal-bar",
            role: "progressbar",
            "aria-valuemin": "0",
            "aria-valuemax": "100",
            "aria-valuenow": String(Math.round(fraction * 100)),
            "aria-label": getString("stats-kpi-sessions"),
            "data-flow-goal-met": dashboard.goalMet ? "true" : "false",
          },
          fill,
        ),
      );
    }
    row.append(sessions);

    // The current streak (range-independent: today's run).
    const streakCard = kpiCard("streak", getString("stats-kpi-streak"));
    streakCard.querySelector(".flow-stats-kpi-value")!.append(
      htmlEl(
        doc,
        "span",
        { class: "flow-stats-kpi-number flow-stats-streak-days" },
        getString("stats-streak-days", {
          args: { count: streak.current },
        }),
      ),
    );
    streakCard.querySelector(".flow-stats-kpi-sub")!.textContent =
      streak.best > 0
        ? getString("stats-streak-best", { args: { count: streak.best } })
        : "";
    row.append(streakCard);
    return row;
  }

  /** The stacked bar chart (SVG): one bar per bucket, slices by tag. */
  function renderChart(dashboard: StatsDashboard): SVGElement {
    const bars = dashboard.bars;
    const max = bars.reduce((m, bar) => Math.max(m, bar.focusMinutes), 0) || 1;
    const slot = CHART_WIDTH / Math.max(1, bars.length);
    const barWidth = Math.max(
      3,
      Math.min(MAX_BAR_WIDTH, Math.floor(slot * 0.72)),
    );
    const svg = svgEl(doc, "svg", {
      class: "flow-stats-svg",
      viewBox: `0 0 ${CHART_WIDTH} ${CHART_HEIGHT + AXIS_HEIGHT}`,
      role: "img",
      "aria-label": `${getString(CHART_CAPTION[dashboard.granularity])} · ${formatFocusDuration(dashboard.focusMinutes)}`,
      "data-flow-granularity": dashboard.granularity,
    });
    bars.forEach((bar, index) => {
      const x = index * slot + (slot - barWidth) / 2;
      const group = svgEl(doc, "g", {
        class: "flow-stats-bar",
        "data-flow-bar": bar.key,
        "data-flow-minutes": String(bar.focusMinutes),
      });
      if (index === bars.length - 1) {
        // The bucket "now" is in — today / this month.
        group.setAttribute("data-flow-current", "true");
      }
      group.append(
        svgEl(doc, "title", {}, tooltipOf(bar, dashboard.granularity)),
      );
      if (bar.segments.length === 0) {
        // An empty bucket still shows where it sits on the axis.
        group.append(
          svgEl(doc, "rect", {
            class: "flow-stats-bar-empty",
            x,
            y: CHART_HEIGHT - 2,
            width: barWidth,
            height: 2,
            rx: 1,
          }),
        );
      } else {
        let y = CHART_HEIGHT;
        for (const segment of bar.segments) {
          const height = (segment.minutes / max) * CHART_HEIGHT;
          if (height < MIN_SEGMENT_HEIGHT) {
            continue;
          }
          y -= height;
          group.append(
            svgEl(doc, "rect", {
              class:
                segment.color === null
                  ? "flow-stats-seg flow-stats-seg-neutral"
                  : "flow-stats-seg",
              x,
              y,
              width: barWidth,
              height,
              rx: 2,
              "data-flow-tag": segment.tag,
              style: colorStyle(segment.color),
            }),
          );
        }
      }
      const label = axisLabelOf(bar, index, bars.length, dashboard.granularity);
      if (label) {
        // The edge labels anchor inward so "Today" never clips.
        const edge =
          index === 0 ? "start" : index === bars.length - 1 ? "end" : "middle";
        group.append(
          svgEl(
            doc,
            "text",
            {
              class: "flow-stats-axis",
              x:
                edge === "start"
                  ? x
                  : edge === "end"
                    ? x + barWidth
                    : x + barWidth / 2,
              y: CHART_HEIGHT + 15,
              "text-anchor": edge,
            },
            label,
          ),
        );
      }
      svg.append(group);
    });
    return svg;
  }

  /**
   * The legend: every tag in the chart, its dot and its total. A range
   * without a single tagged session has nothing to key (#68) — one
   * calm line instead of a legend that would only name "Untagged".
   */
  function renderLegend(dashboard: StatsDashboard): HTMLElement {
    if (!dashboard.legend.some((entry) => entry.tag !== "")) {
      return htmlEl(
        doc,
        "p",
        { class: "flow-stats-legend-note", "data-flow-legend": "none" },
        getString("stats-legend-no-tags"),
      );
    }
    const legend = htmlEl(doc, "div", {
      class: "flow-stats-legend",
      role: "list",
      "aria-label": getString("stats-legend-label"),
    });
    for (const entry of dashboard.legend) {
      legend.append(
        htmlEl(
          doc,
          "div",
          {
            class: "flow-stats-legend-item",
            role: "listitem",
            "data-flow-tag": entry.tag,
          },
          htmlEl(doc, "span", {
            class:
              entry.color === null
                ? "flow-stats-dot flow-stats-dot-neutral"
                : "flow-stats-dot",
            style: colorStyle(entry.color),
            "aria-hidden": "true",
          }),
          htmlEl(
            doc,
            "span",
            { class: "flow-stats-legend-name" },
            entry.tag === "" ? getString("stats-untagged") : entry.tag,
          ),
          htmlEl(
            doc,
            "span",
            { class: "flow-stats-legend-minutes" },
            formatFocusDuration(entry.minutes),
          ),
        ),
      );
    }
    return legend;
  }

  function emptyLine(kind: "first-run" | "range"): HTMLElement {
    return htmlEl(
      doc,
      "p",
      { class: "flow-stats-empty", "data-flow-empty": kind },
      getString(
        kind === "first-run" ? "stats-empty-first-run" : "stats-empty-range",
      ),
    );
  }

  function render(
    dashboard: StatsDashboard,
    streak: StreakInfo,
    firstRun: boolean,
    lookback: {
      heat: Heatmap;
      collections: Breakdown;
      items: Breakdown;
    },
  ): void {
    view.setAttribute("data-flow-range", dashboard.range);
    for (const button of rangeGroup.querySelectorAll("[data-flow-range]")) {
      button.setAttribute(
        "aria-pressed",
        button.getAttribute("data-flow-range") === dashboard.range
          ? "true"
          : "false",
      );
    }
    if (firstRun) {
      // §2.6: a single calm line.
      body.replaceChildren(emptyLine("first-run"));
      return;
    }
    const children: Node[] = [renderKpis(dashboard, streak)];
    if (dashboard.empty) {
      children.push(emptyLine("range"));
    } else {
      children.push(
        htmlEl(
          doc,
          "div",
          { class: "flow-stats-section", role: "region" },
          htmlEl(
            doc,
            "div",
            { class: "flow-stats-caption" },
            getString(CHART_CAPTION[dashboard.granularity]),
          ),
          renderChart(dashboard),
          renderLegend(dashboard),
        ),
      );
      children.push(renderTable(lookback.collections));
      children.push(renderTable(lookback.items));
    }
    // The heatmap is range-independent: shown whenever the 12-week
    // horizon holds any focus (also under an empty range).
    if (lookback.heat.activeDays > 0) {
      children.push(renderHeatmap(lookback.heat));
    }
    // The export row (§2.6: CSV primary, JSON backup secondary).
    children.push(
      htmlEl(
        doc,
        "div",
        { class: "flow-stats-export", role: "group" },
        htmlEl(
          doc,
          "button",
          {
            class: "flow-stats-btn flow-stats-btn-primary",
            type: "button",
            "data-flow-action": "export-csv",
            title: getString("stats-export-title"),
            // Nothing in the range: the button stays, inert.
            ...(dashboard.empty ? { disabled: "true" } : {}),
          },
          getString("stats-export-csv"),
        ),
        htmlEl(
          doc,
          "button",
          {
            class: "flow-stats-btn",
            type: "button",
            "data-flow-action": "backup",
            title: getString("stats-backup-title"),
          },
          getString("stats-backup"),
        ),
      ),
    );
    body.replaceChildren(...children);
  }

  /** The 12-week heatmap (#21): a GitHub-style grid with tooltips. */
  function renderHeatmap(heat: Heatmap): HTMLElement {
    const step = HEAT_CELL + HEAT_GAP;
    const width = HEAT_GUTTER + heat.weeks * step;
    const height = 7 * step + 14;
    const svg = svgEl(doc, "svg", {
      class: "flow-stats-svg flow-stats-heatmap",
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": `${getString("stats-heatmap-caption", { args: { weeks: heat.weeks } })} · ${formatFocusDuration(heat.totalMinutes)}`,
      "data-flow-active-days": String(heat.activeDays),
      // The chart's 100 % width must not stretch this small grid.
      style: `width: ${width}px; height: ${height}px;`,
    });
    // Weekday labels for Mon / Wed / Fri (rows 0, 2, 4).
    for (const row of [0, 2, 4]) {
      const probe = new Date(2026, 0, 5 + row); // a Monday + row
      svg.append(
        svgEl(
          doc,
          "text",
          {
            class: "flow-stats-axis",
            x: 0,
            y: row * step + HEAT_CELL - 1,
            "text-anchor": "start",
          },
          probe.toLocaleDateString(undefined, { weekday: "short" }),
        ),
      );
    }
    let lastMonth = -1;
    for (const cell of heat.cells) {
      const day = cell.start.getDay();
      const column = Math.floor(
        (cell.start.getTime() - heat.cells[0]!.start.getTime()) /
          (7 * 86_400_000),
      );
      const row = (day + 6) % 7;
      const x = HEAT_GUTTER + column * step;
      const y = row * step + 14;
      // Month labels over the first week that touches a new month.
      if (row === 0 && cell.start.getMonth() !== lastMonth) {
        lastMonth = cell.start.getMonth();
        svg.append(
          svgEl(
            doc,
            "text",
            { class: "flow-stats-axis", x, y: 10, "text-anchor": "start" },
            cell.start.toLocaleDateString(undefined, { month: "short" }),
          ),
        );
      }
      svg.append(
        svgEl(
          doc,
          "rect",
          {
            class: "flow-stats-heat-cell",
            "data-flow-level": String(cell.level),
            "data-flow-day": cell.key,
            x,
            y,
            width: HEAT_CELL,
            height: HEAT_CELL,
            rx: 2,
          },
          svgEl(
            doc,
            "title",
            {},
            getString("stats-heatmap-cell", {
              args: {
                date: cell.start.toLocaleDateString(undefined, {
                  weekday: "short",
                  month: "short",
                  day: "numeric",
                }),
                duration: formatFocusDuration(cell.focusMinutes),
                sessions: getString("stats-sessions-count", {
                  args: { count: cell.sessions },
                }),
              },
            }),
          ),
        ),
      );
    }
    const section = htmlEl(
      doc,
      "div",
      {
        class: "flow-stats-section flow-stats-section-with-heatmap",
        role: "region",
      },
      htmlEl(
        doc,
        "div",
        { class: "flow-stats-caption" },
        getString("stats-heatmap-caption", { args: { weeks: heat.weeks } }),
      ),
      svg,
      htmlEl(
        doc,
        "div",
        { class: "flow-stats-heat-legend" },
        getString("stats-heatmap-legend-less"),
        ...[0, 1, 2, 3, 4].map((level) =>
          svgEl(
            doc,
            "svg",
            {
              class: "flow-stats-heat-sample",
              viewBox: `0 0 ${HEAT_CELL} ${HEAT_CELL}`,
              "aria-hidden": "true",
              "data-flow-level": String(level),
              width: HEAT_CELL,
              height: HEAT_CELL,
            },
            svgEl(doc, "rect", { width: HEAT_CELL, height: HEAT_CELL, rx: 2 }),
          ),
        ),
        getString("stats-heatmap-legend-more"),
      ),
    );
    return section;
  }

  /** A per-collection / per-item table (#21): top 10 + "show all". */
  function renderTable(table: Breakdown): HTMLElement {
    const isItem = table.kind === "item";
    const rows: BreakdownRow[] = [...table.rows];
    const total = rows.length;
    const head = htmlEl(
      doc,
      "div",
      { class: "flow-stats-tr flow-stats-th", role: "row" },
      htmlEl(doc, "div", {
        class: "flow-stats-td flow-stats-td-name",
        role: "columnheader",
      }),
      htmlEl(
        doc,
        "div",
        { class: "flow-stats-td flow-stats-td-num", role: "columnheader" },
        getString("stats-table-focus"),
      ),
      htmlEl(
        doc,
        "div",
        { class: "flow-stats-td flow-stats-td-num", role: "columnheader" },
        getString("stats-table-sessions"),
      ),
      htmlEl(
        doc,
        "div",
        { class: "flow-stats-td flow-stats-td-num", role: "columnheader" },
        getString("stats-table-share"),
      ),
    );
    const body = htmlEl(doc, "div", {
      class: "flow-stats-tbody",
      role: "rowgroup",
    });
    const renderRow = (
      row: BreakdownRow,
      index: number,
      unlinked: boolean,
    ): void => {
      const attrs: Record<string, string> = {
        class: "flow-stats-tr" + (unlinked ? " flow-stats-tr-unlinked" : ""),
        role: "row",
        "data-flow-row": String(index),
      };
      const el = unlinked
        ? htmlEl(doc, "div", attrs)
        : htmlEl(doc, "button", {
            ...attrs,
            type: "button",
            class: attrs.class + " flow-stats-tr-link",
            title: isItem ? getString("stats-open-item") : "",
            // Only item rows open something; collection rows are inert.
            ...(isItem ? { "data-flow-item": row.key } : {}),
          });
      el.hidden = index >= TABLE_TOP;
      const name = htmlEl(
        doc,
        "div",
        { class: "flow-stats-td flow-stats-td-name", role: "cell" },
        htmlEl(
          doc,
          "span",
          { class: "flow-stats-td-title" },
          unlinked ? getString("stats-unlinked") : row.name || row.key,
        ),
      );
      if (!isItem && !unlinked && row.items > 0) {
        name.append(
          htmlEl(
            doc,
            "span",
            { class: "flow-stats-td-sub" },
            getString("stats-items-count", { args: { count: row.items } }),
          ),
        );
      }
      const spark = htmlEl(doc, "span", {
        class: "flow-stats-spark",
        "aria-hidden": "true",
      });
      const fill = htmlEl(doc, "span", { class: "flow-stats-spark-fill" });
      fill.style.width = `${table.maxMinutes > 0 ? Math.round((row.focusMinutes / table.maxMinutes) * 100) : 0}%`;
      spark.append(fill);
      el.append(
        name,
        spark,
        htmlEl(
          doc,
          "div",
          { class: "flow-stats-td flow-stats-td-num", role: "cell" },
          formatFocusDuration(row.focusMinutes),
        ),
        htmlEl(
          doc,
          "div",
          { class: "flow-stats-td flow-stats-td-num", role: "cell" },
          String(row.sessions),
        ),
        htmlEl(
          doc,
          "div",
          { class: "flow-stats-td flow-stats-td-num", role: "cell" },
          `${Math.round(row.share * 100)}%`,
        ),
      );
      body.append(el);
    };
    rows.forEach((row, index) => renderRow(row, index, false));
    if (table.unlinked) {
      renderRow(table.unlinked, rows.length, true);
    }
    const section = htmlEl(
      doc,
      "div",
      {
        class: "flow-stats-section flow-stats-table",
        role: "table",
        "data-flow-all": "false",
        "data-flow-rows": String(total),
      },
      htmlEl(
        doc,
        "div",
        { class: "flow-stats-caption" },
        getString(isItem ? "stats-by-item" : "stats-by-collection"),
      ),
      head,
      body,
    );
    if (total > TABLE_TOP) {
      section.append(
        htmlEl(
          doc,
          "button",
          {
            class: "flow-stats-more",
            type: "button",
            "data-flow-action": "show-all",
          },
          getString("stats-show-all", { args: { count: total } }),
        ),
      );
    }
    return section;
  }

  function renderMessage(message: FluentMessageId): void {
    body.replaceChildren(
      htmlEl(
        doc,
        "p",
        { class: "flow-stats-empty", "data-flow-empty": "error" },
        getString(message),
      ),
    );
  }

  async function sync(): Promise<void> {
    const token = ++syncToken;
    body.setAttribute("aria-busy", "true");
    try {
      if (!source) {
        renderMessage("stats-unavailable");
        return;
      }
      const now = nowFn();
      const hour = dayStartHour();
      const window = resolveStatsWindow(range, now, hour);
      const previous = previousStatsWindow(range, window, hour);
      // The heatmap always looks back 12 weeks, whatever the range —
      // so the read covers both the range (+ its previous period) and
      // that horizon in one pass.
      const horizon = new Date(
        now.getTime() - (HEATMAP_WEEKS * 7 + 1) * 86_400_000,
      );
      const rangeStart = previous?.start ?? window.start;
      const from =
        rangeStart === null
          ? null
          : new Date(Math.min(rangeStart.getTime(), horizon.getTime()));
      const [records, snapshot] = await Promise.all([
        source.listRange(from, now),
        source.getGoalSnapshot(),
      ]);
      if (token !== syncToken) {
        return;
      }
      const goal = source.getGoalConfig();
      const dashboard = computeDashboard(records, {
        range,
        now,
        dayStartHour: hour,
        goal,
        colors: colors(),
      });
      // The look-back surfaces (#21): the 12-week heatmap over the
      // whole read, the breakdown tables over the range's records.
      const inRange = recordsInWindow(records, window);
      const lookback = {
        heat: computeHeatmap(records, { now, dayStartHour: hour, goal }),
        collections: computeBreakdown(inRange, "collection"),
        items: computeBreakdown(inRange, "item"),
      };
      rangeRecords = inRange;
      let firstRun = false;
      if (dashboard.empty && range !== "all") {
        // Distinguish "nothing in this range" from "nothing at all".
        const all = await source.listRange(null, now);
        if (token !== syncToken) {
          return;
        }
        firstRun = !all.some((record) => record.type === "focus");
      }
      render(dashboard, snapshot.streak, firstRun, lookback);
    } catch {
      renderMessage("stats-load-failed");
    } finally {
      if (token === syncToken) {
        body.removeAttribute("aria-busy");
      }
    }
  }

  async function setRange(next: StatsRange): Promise<void> {
    range = next;
    await sync();
  }

  function focus(): void {
    (
      rangeGroup.querySelector('[aria-pressed="true"]') as HTMLElement | null
    )?.focus();
  }

  return {
    view,
    sync,
    setRange,
    get range() {
      return range;
    },
    focus,
  };
}
