// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { BrowserErrorReporter, browserErrorScopeKey, machineBrowserErrorScope } from "../browserErrors";
import { initialAppState } from "../appState";
import { AuthController } from "../controllers/authController";
import { localization } from "../localization/browser";
import { sessionNotificationMessages } from "../sessionNotificationMessages";
import { notificationDismissLabel, type SelectedSessionNotificationView } from "../sessionNotifications";
import { NotificationArea } from "./NotificationArea";
import { sessionNotificationGroup } from "../notificationAdapters";

const releases: (() => void)[] = [];
afterEach(async () => {
  document.body.replaceChildren();
  for (const release of releases.splice(0)) release();
  await localization.setPreferences({ language: "en", formatLocale: "en" });
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function required<T extends HTMLElement>(host: HTMLElement, selector: string, type: new () => T): T {
  const found = host.shadowRoot?.querySelector(selector);
  if (!(found instanceof type)) throw new Error(`Missing ${selector}`);
  return found;
}
async function settle(view: NotificationArea): Promise<void> {
  await view.updateComplete;
  await view.updateComplete;
}

it("updates notification chrome, announcements and regional time without changing content, collapse or callbacks", async () => {
  const notification = { id: "daemon:1", message: "User <b>notice</b> https://example.com/value", severity: "warning" as const, truncated: true, receivedAt: "2026-07-18T00:00:00.000Z", order: 1 };
  const inbox: SelectedSessionNotificationView = { machineId: "local", sessionId: "s", cwd: "/repo", daemonInstanceId: "daemon", notifications: [notification], retainedCount: 1, discardedCount: 1234, highestSeverity: "warning", dismissThrough: { order: 1, overflowWatermark: 0 }, pendingDismissedIds: new Set(), dismissAllPending: false, announcements: [{ id: "a", severity: "warning", message: notification.message }] };
  const view = new NotificationArea();
  const dismiss = vi.fn(); const clear = vi.fn();
  view.contextKey = "s";
  view.groups = [sessionNotificationGroup(inbox, { dismiss, clear })];
  document.body.append(view);
  await settle(view);
  const toggle = required(view, ".notification-toggle", HTMLButtonElement);
  const announcement = required(view, "[data-announcement-id]", HTMLElement);
  toggle.click(); toggle.focus();
  for (const language of ["en-XA", "ar-XB", "en"]) {
    await localization.setPreferences({ language, formatLocale: "ar-EG", timeZone: "Asia/Tokyo", hourCycle: "h23" });
    await settle(view);
    expect(required(view, ".notification-heading", HTMLElement).textContent).toBe(sessionNotificationMessages.t("heading", { count: 1235 }));
    expect(toggle.getAttribute("aria-label")).toBe(sessionNotificationMessages.t("expand"));
    expect(required(view, ".notification-list", HTMLElement).hidden).toBe(true);
    expect(view.shadowRoot?.activeElement).toBe(toggle);
    expect(required(view, ".notification-message", HTMLElement).textContent).toBe(notification.message);
    expect(view.shadowRoot?.querySelector("b")).toBeNull();
    expect(required(view, ".notification-row-dismiss", HTMLElement).getAttribute("aria-label")).toBe(notificationDismissLabel(notification));
    expect(required(view, "time", HTMLElement).textContent).toBe(new Intl.DateTimeFormat("ar-EG", { timeStyle: "short", timeZone: "Asia/Tokyo", hourCycle: "h23" }).format(new Date(notification.receivedAt)));
    expect(required(view, "[data-announcement-id]", HTMLElement)).toBe(announcement);
    expect(announcement.textContent).toBe(sessionNotificationMessages.t("announcement", { severity: "warning" }));
    expect(dismiss).not.toHaveBeenCalled(); expect(clear).not.toHaveBeenCalled();
  }
  toggle.click(); await settle(view);
  required(view, ".notification-row-dismiss", HTMLButtonElement).click();
  expect(dismiss).toHaveBeenCalledExactlyOnceWith(notification.id);
});

it("translates whole dismiss labels and retry controls while preserving the diagnostic and callbacks", async () => {
  releases.push(localization.registerCatalog({ id: "banner-test", namespace: "core.banners", locale: "de", load: () => Promise.resolve({
    dismissError: "Fehler ausblenden", dismissWarning: "Warnung ausblenden", dismissInfo: "Hinweis ausblenden", retry: "Erneut versuchen",
  }) }));
  releases.push(localization.registerCatalog({ id: "notification-test", namespace: "core.sessionNotifications", locale: "de", load: () => Promise.resolve({
    dismiss: "Benachrichtigung ausblenden: {summary}",
  }) }));
  await localization.setPreferences({ language: "de", formatLocale: "en" });
  for (const severity of ["error", "warning", "info"] as const) {
    const dismiss = vi.fn(); const retry = vi.fn();
    const view = new NotificationArea();
    view.groups = [{ id: "browser", items: [{ id: severity, source: "browser", severity, message: "Unchanged diagnostic", dismiss, retry }] }];
    document.body.append(view);
    await settle(view);
    expect(required(view, ".notification-message", HTMLElement).textContent).toBe("Unchanged diagnostic");
    const retryButton = required(view, ".notification-retry", HTMLButtonElement);
    const dismissButton = required(view, ".notification-row-dismiss", HTMLButtonElement);
    expect(retryButton.textContent).toBe("Erneut versuchen");
    expect(dismissButton.getAttribute("aria-label")).toBe("Benachrichtigung ausblenden: Unchanged diagnostic");
    retryButton.click();
    await settle(view);
    dismissButton.click();
    expect(retry).toHaveBeenCalledOnce();
    expect(dismiss).toHaveBeenCalledOnce();
    view.remove();
  }
});

it("retains localized authentication feedback until dismissal, following language changes without another auth request", async () => {
  let state = initialAppState();
  const setState = (patch: Partial<typeof state>): void => { state = { ...state, ...patch }; };
  const controller = new AuthController(() => state, setState, vi.fn());
  await controller.openMcpAuth("login");
  const scope = machineBrowserErrorScope("local");
  const error = state.browserErrors[browserErrorScopeKey(scope)];
  expect(error?.message).toBe("Select a session to authenticate MCP servers.");
  releases.push(localization.registerCatalog({ id: "auth-banner-test", namespace: "core.auth", locale: "de", load: () => Promise.resolve({
    selectSession: "Eine Sitzung auswählen.",
  }) }));
  await localization.setPreferences({ language: "de", formatLocale: "en" });
  expect(error?.displayMessage?.()).toBe("Eine Sitzung auswählen.");
  // The original fallback remains the dismissal identity, independent of locale.
  expect(state.browserErrors[browserErrorScopeKey(scope)]).toBe(error);
  new BrowserErrorReporter(() => state, setState).clear(scope, error?.message);
  expect(state.browserErrors).toEqual({});
  controller.dispose();
});
