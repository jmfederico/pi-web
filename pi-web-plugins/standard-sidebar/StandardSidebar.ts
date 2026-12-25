import type { PluginLocalization, SidebarNavigationLists, SidebarNavigationListSection, SidebarPanelContext } from "@jmfederico/pi-web/plugin-api";
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { MIN_SECTION_HEIGHT, normalizeHeight, readSectionHeights, saveSectionHeights, type ResizableSection } from "./sectionHeights.js";
import type { StandardSidebarMessages } from "./standardSidebar.messages.js";

const tag = "pi-web-standard-sidebar";
const sections = ["projects", "workspaces", "sessions"] as const;

interface SectionMeasurement {
  height: number;
  maxHeight: number;
}

const minimumMeasurement = { height: MIN_SECTION_HEIGHT, maxHeight: MIN_SECTION_HEIGHT };

export function defineStandardSidebar(): void {
  if (!customElements.get(tag)) customElements.define(tag, StandardSidebar);
}

export function focusStandardSidebar(body: HTMLElement, target?: SidebarNavigationListSection): boolean | Promise<boolean> {
  const panel = body.querySelector(tag);
  return isStandardSidebar(panel) && panel.focusSection(target);
}

function isStandardSidebar(element: Element | null): element is HTMLElement & Pick<StandardSidebar, "focusSection"> {
  // The registry can already hold the same element from another plugin bundle.
  return element instanceof HTMLElement && "focusSection" in element && typeof element.focusSection === "function";
}

function sectionId(section: SidebarNavigationListSection): string {
  return `navigation-${section}`;
}

class StandardSidebar extends LitElement {
  static override properties = {
    context: { attribute: false },
    messages: { attribute: false },
    localization: { attribute: false },
  };

  declare context?: SidebarPanelContext;
  declare messages?: StandardSidebarMessages;
  declare localization?: PluginLocalization;
  private releaseLocalization: (() => void) | undefined;
  private readonly heights = readSectionHeights();
  private measurements: Record<ResizableSection, SectionMeasurement> = {
    projects: minimumMeasurement,
    workspaces: minimumMeasurement,
  };
  private observer: ResizeObserver | undefined;
  private observed: Element[] = [];

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(() => { this.measureSections(); });
    }
    this.requestUpdate();
  }

  override disconnectedCallback(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    this.observed = [];
    this.releaseLocalization?.();
    this.releaseLocalization = undefined;
    super.disconnectedCallback();
  }

  async focusSection(target?: SidebarNavigationListSection): Promise<boolean> {
    await this.updateComplete;
    const context = this.context;
    const lists = context?.navigationLists;
    const body = this.renderRoot.querySelector<HTMLElement>(".navigation-sections");
    if (!this.isConnected || context === undefined || lists === undefined || body === null) return false;
    const section = target ?? (context.selection.selectedSession === undefined ? "projects" : "sessions");
    return await lists.focus(section, body);
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has("localization")) {
      this.releaseLocalization?.();
      this.releaseLocalization = undefined;
    }
    if (this.isConnected) this.releaseLocalization ??= this.localization?.subscribe(() => { this.requestUpdate(); });
    if (this.observer === undefined) return;
    const widgets = sections.map((section) => this.widget(section)).filter((widget) => widget !== null);
    if (widgets.length === this.observed.length && widgets.every((widget, index) => widget === this.observed[index])) return;
    this.observer.disconnect();
    for (const widget of widgets) this.observer.observe(widget);
    this.observed = widgets;
  }

  private widget(section: SidebarNavigationListSection): HTMLElement | null {
    return this.renderRoot.querySelector(`#${sectionId(section)}`);
  }

  private measureSections(): void {
    const sessionsHeight = this.widget("sessions")?.getBoundingClientRect().height ?? MIN_SECTION_HEIGHT;
    for (const section of ["projects", "workspaces"] as const) {
      const height = this.widget(section)?.getBoundingClientRect().height ?? MIN_SECTION_HEIGHT;
      // Grow against the space available to sessions, leaving room for its heading.
      const maxHeight = Math.max(MIN_SECTION_HEIGHT, height + sessionsHeight - MIN_SECTION_HEIGHT);
      const previous = this.measurements[section];
      if (height === previous.height && maxHeight === previous.maxHeight) continue;
      this.measurements[section] = { height, maxHeight };
      this.requestUpdate();
    }
  }

  private setHeight(section: ResizableSection, height?: number): void {
    if (height !== undefined && !Number.isFinite(height)) return;
    const next = height === undefined ? undefined : normalizeHeight(height);
    if (this.heights[section] === next) return;
    this.heights[section] = next;
    saveSectionHeights(this.heights);
    this.requestUpdate();
  }

  private renderSection(lists: SidebarNavigationLists, section: SidebarNavigationListSection) {
    if (!lists.visible(section)) return nothing;
    const id = sectionId(section);
    const resizable = section !== "sessions" && !lists.compact && !lists.collapsed(section);
    const height = resizable ? this.heights[section] : undefined;
    return html`
      ${lists.render(section, { id, order: "host", ...(height === undefined ? {} : { height }) })}
      ${resizable && this.messages !== undefined ? lists.renderResizeHandle({
        label: this.messages.t(section),
        controls: id,
        ...this.measurements[section],
        resize: (next) => { this.setHeight(section, next); },
        reset: () => { this.setHeight(section); },
      }) : nothing}
    `;
  }

  protected override render() {
    const lists = this.context?.navigationLists;
    if (lists === undefined) return nothing;
    return html`
      <div class="navigation-sections"
        ?data-compact=${lists.compact}
        ?data-projects-collapsed=${lists.collapsed("projects")}
        ?data-workspaces-collapsed=${lists.collapsed("workspaces")}
        ?data-sessions-collapsed=${lists.collapsed("sessions")}
        ?data-projects-sized=${!lists.compact && this.heights.projects !== undefined}
        ?data-workspaces-sized=${!lists.compact && this.heights.workspaces !== undefined}
      >${sections.map((section) => this.renderSection(lists, section))}</div>
    `;
  }

  static override styles = css`
    :host { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow: hidden; }
    .navigation-sections { display: flex; flex-direction: column; flex: 1 1 0px; min-height: 0; }
    :is(#navigation-projects, #navigation-workspaces, #navigation-sessions) {
      box-sizing: border-box; flex: 1 1 0px; min-height: 44px; overflow: hidden;
      border-bottom: 1px solid var(--pi-border-muted);
    }
    /* The upper lists size to content, capped at a third each. Sessions takes
       the remaining space. An explicit widget height lifts the default cap. */
    .navigation-sections:not([data-compact]) > :is(#navigation-projects, #navigation-workspaces) {
      flex: 0 1 auto; max-height: calc(100% / 3);
    }
    .navigation-sections[data-projects-sized] > #navigation-projects,
    .navigation-sections[data-workspaces-sized] > #navigation-workspaces { max-height: none; }
    /* A collapsed heading already owns its separator. */
    .navigation-sections[data-projects-collapsed] > #navigation-projects,
    .navigation-sections[data-workspaces-collapsed] > #navigation-workspaces,
    .navigation-sections[data-sessions-collapsed] > #navigation-sessions {
      flex: 0 0 auto; min-height: auto; max-height: none; border-bottom: 0;
    }
  `;
}
