// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPopoverFake } from "./anchoredPopup.testSupport";
installPopoverFake();

import { html, LitElement, nothing } from "lit";
import { AnchoredPopupController } from "./anchoredPopup";

const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
let viewport: EventTarget;
const resizeCallbacks = new Set<() => void>();

beforeEach(() => {
  viewport = Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, width: window.innerWidth, height: window.innerHeight });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("ResizeObserver", class implements ResizeObserver {
    private readonly notify: () => void;
    constructor(callback: ResizeObserverCallback) {
      this.notify = () => { callback([], this); };
      resizeCallbacks.add(this.notify);
    }
    observe(): void { /* Layout is supplied by the test. */ }
    unobserve(): void { /* No per-element subscriptions needed in this fake. */ }
    disconnect(): void { resizeCallbacks.delete(this.notify); }
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames.delete(id); });
});

afterEach(() => {
  document.body.replaceChildren();
  frames.clear();
  resizeCallbacks.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function runFrame(): void {
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback(0);
}

class PositionFixture extends LitElement {
  private anchor: HTMLButtonElement | undefined;
  constructor() {
    super();
    new AnchoredPopupController(this, () => {
      const panel = this.renderRoot.querySelector<HTMLElement>(".action-menu-panel");
      const anchor = this.anchor;
      return panel !== null && anchor !== undefined ? { anchor, panel, onClose: () => { this.anchor = undefined; this.requestUpdate(); } } : undefined;
    });
  }
  protected override render() {
    const open = (event: Event) => {
      const anchor = event.currentTarget;
      if (!(anchor instanceof HTMLButtonElement)) return;
      this.anchor = anchor;
      this.requestUpdate();
    };
    return html`<div><button class="action-menu-toggle" @click=${open}>Actions</button></div>
      ${this.anchor === undefined ? nothing : html`<div class="action-menu-panel"><button @click=${() => { this.requestUpdate(); }}>Move down</button></div>`}`;
  }
}
customElements.define("test-popup-position-fixture", PositionFixture);

async function settle(list: PositionFixture): Promise<void> {
  await list.updateComplete;
  await list.updateComplete;
}

describe("open action menu positioning", () => {
  it("tracks the trigger after a render, viewport or shadow scroll, and releases observers on close", async () => {
    const list = new PositionFixture();
    const shell = document.createElement("div");
    const scroller = document.createElement("div");
    shell.attachShadow({ mode: "open" }).append(scroller);
    scroller.append(list);
    document.body.append(shell);
    await settle(list);
    const toggle = list.shadowRoot?.querySelector<HTMLButtonElement>(".action-menu-toggle");
    if (!toggle) throw new Error("Missing action toggle");
    let bottom = 100;
    // Simulate layout at the browser boundary; happy-dom does not lay out rows.
    vi.spyOn(toggle, "getBoundingClientRect").mockImplementation(() => new DOMRect(20, bottom - 30, 30, 30));
    toggle.click();
    await settle(list);
    const menu = (): HTMLElement | null | undefined => list.shadowRoot?.querySelector<HTMLElement>(".action-menu-panel");
    expect(menu()?.style.top).toBe("100px");
    expect(frames.size).toBe(0);

    bottom = 150;
    const move = [...(menu()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((button) => button.textContent.trim() === "Move down");
    if (!move) throw new Error("Missing move action");
    move.click();
    await settle(list);
    expect(menu()?.style.top).toBe("150px");

    // Keyboard dismissal can move the trigger without a component update.
    bottom = 200;
    viewport.dispatchEvent(new Event("resize"));
    viewport.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    expect(frames.size).toBe(1);
    runFrame();
    await settle(list);
    expect(menu()?.style.top).toBe("200px");
    expect(frames.size).toBe(0);

    const requestUpdate = vi.spyOn(list, "requestUpdate");
    viewport.dispatchEvent(new Event("resize"));
    runFrame();
    await settle(list);
    expect(requestUpdate).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);

    bottom = 220;
    toggle.parentElement?.dispatchEvent(new Event("scroll", { bubbles: false, composed: false }));
    expect(frames.size).toBe(1);
    runFrame();
    await settle(list);
    expect(menu()?.style.top).toBe("220px");

    bottom = 225;
    scroller.dispatchEvent(new Event("scroll", { bubbles: false, composed: false }));
    expect(frames.size).toBe(1);
    runFrame();
    await settle(list);
    expect(menu()?.style.top).toBe("225px");

    bottom = 230;
    for (const notify of resizeCallbacks) notify();
    expect(frames.size).toBe(1);
    runFrame();
    await settle(list);
    expect(menu()?.style.top).toBe("230px");
    expect(frames.size).toBe(0);

    viewport.dispatchEvent(new Event("resize"));
    expect(frames.size).toBe(1);
    menu()?.hidePopover();
    await settle(list);
    expect(menu()).toBeNull();
    expect(frames.size).toBe(0);
    expect(resizeCallbacks.size).toBe(0);
    viewport.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("scroll"));
    expect(frames.size).toBe(0);
    toggle.click();
    await settle(list);
    expect(frames.size).toBe(0);
    viewport.dispatchEvent(new Event("resize"));
    expect(frames.size).toBe(1);
    list.remove();
    expect(frames.size).toBe(0);
    expect(resizeCallbacks.size).toBe(0);
    viewport.dispatchEvent(new Event("resize"));
    expect(frames.size).toBe(0);

    bottom = 250;
    document.body.append(list);
    await settle(list);
    expect(menu()).toBeNull();
    toggle.click();
    await settle(list);
    expect(menu()?.style.top).toBe("250px");
    expect(frames.size).toBe(0);
    bottom = 300;
    window.dispatchEvent(new Event("resize"));
    expect(frames.size).toBe(1);
    runFrame();
    await settle(list);
    expect(menu()?.style.top).toBe("300px");
  });
});
