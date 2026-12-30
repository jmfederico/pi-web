// @vitest-environment happy-dom
import { installNativeDialogFake } from "./nativeDialog.testSupport";
installNativeDialogFake();

import { afterEach, expect, it, vi } from "vitest";
import { api, trustApi } from "../api";
import { localization } from "../localization/browser";
import { projectWorkspaceMessages as messages } from "../projectWorkspaceMessages";
import { ProjectDialog } from "./ProjectDialog";
import { deepActiveElement, pressKey, requiredElement, settleRenderedDialog } from "./modalSurfaceTestSupport";

let release: (() => void) | undefined;
afterEach(async () => {
  document.body.replaceChildren();
  release?.();
  release = undefined;
  await localization.setPreferences({ language: "en", formatLocale: "en" });
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("changes project registration language without losing the path, focus or trust decision", async () => {
  const folders = vi.spyOn(api, "projectDirectories").mockResolvedValue([{ path: "/work/unchanged", kind: "other" }]);
  const trust = vi.spyOn(trustApi, "projectTrust").mockResolvedValue({ path: "/work/unchanged", decision: false, trusted: false });
  release = localization.registerCatalog({ id: "project-test", namespace: "core.projectWorkspace", locale: "de", load: () => Promise.resolve({
    addProject: "Projekt hinzufügen", trustProject: "Diesem Projekt vertrauen", remoteFolders: "Ordner auf {machine}. Nicht auf dem Browsergerät.",
  }) });
  const dialog = new ProjectDialog();
  dialog.machineId = "remote-user-id";
  dialog.onSubmit = vi.fn();
  document.body.append(dialog);
  await settleRenderedDialog(dialog);
  const input = requiredElement(dialog.shadowRoot?.querySelector<HTMLInputElement>("input.ui-input"), "path");
  input.value = "/work/unchanged";
  input.dispatchEvent(new Event("input"));
  await vi.waitFor(() => { expect(dialog.shadowRoot?.querySelector<HTMLInputElement>("input[aria-describedby^=project-trust-help]")?.disabled).toBe(false); });
  await settleRenderedDialog(dialog);
  const checkbox = requiredElement(dialog.shadowRoot?.querySelector<HTMLInputElement>("input[aria-describedby^=project-trust-help]"), "trust");
  checkbox.checked = true;
  checkbox.dispatchEvent(new Event("change"));
  input.focus();
  const folderCalls = folders.mock.calls.length;
  const trustCalls = trust.mock.calls.length;
  for (const language of ["de", "en-XA", "ar-XB"]) {
    await localization.setPreferences({ language, formatLocale: "de-DE" });
    await settleRenderedDialog(dialog);
    expect(dialog.shadowRoot?.querySelector(".ui-dialog-title")?.textContent).toBe(messages.t("addProject"));
    expect(dialog.shadowRoot?.querySelector("#project-machine-help")?.textContent).toContain("remote-user-id");
    expect(dialog.shadowRoot?.querySelector(".suggestions")?.textContent).toContain("/work/unchanged");
    expect(input.value).toBe("/work/unchanged");
    expect(input.dir).toBe("ltr");
    expect(checkbox.checked).toBe(true);
    expect(deepActiveElement()).toBe(input);
    expect(dialog.onSubmit).not.toHaveBeenCalled();
  }
  expect(folders).toHaveBeenCalledTimes(folderCalls);
  expect(trust).toHaveBeenCalledTimes(trustCalls);
  pressKey(input, "Enter");
  expect(dialog.onSubmit).toHaveBeenCalledExactlyOnceWith("/work/unchanged", true, { trusted: true, changed: true });
});

it("reformats existing lookup failures live, preserves backend diagnostics and retries normally", async () => {
  vi.spyOn(api, "projectDirectories").mockRejectedValue(new Error("backend folders"));
  const trust = vi.spyOn(trustApi, "projectTrust").mockRejectedValue(new Error("Unchanged <b>diagnostic</b>"));
  const dialog = new ProjectDialog();
  document.body.append(dialog);
  await settleRenderedDialog(dialog);
  const input = requiredElement(dialog.shadowRoot?.querySelector<HTMLInputElement>("input.ui-input"), "path");
  input.value = "/work/project";
  input.dispatchEvent(new Event("input"));
  await vi.waitFor(() => { expect(dialog.shadowRoot?.querySelector("#project-trust-error")).not.toBeNull(); });
  await localization.setPreferences({ language: "ar-XB", formatLocale: "en" });
  await settleRenderedDialog(dialog);
  expect(dialog.shadowRoot?.querySelector("#project-trust-error")?.textContent).toBe(messages.t("trustError", { error: "Unchanged <b>diagnostic</b>" }));
  expect(dialog.shadowRoot?.querySelector("#project-trust-error b")).toBeNull();
  expect(dialog.shadowRoot?.querySelector("#project-folder-error")?.textContent).toBe(messages.t("folderError"));
  trust.mockResolvedValue({ path: "/work/project", decision: true, trusted: true });
  requiredElement([...dialog.shadowRoot?.querySelectorAll<HTMLButtonElement>("button") ?? []].find((button) => button.textContent === messages.t("retryTrust")), "retry trust").click();
  await vi.waitFor(() => { expect(dialog.shadowRoot?.querySelector("#project-trust-error")).toBeNull(); });
  expect(dialog.shadowRoot?.querySelector<HTMLInputElement>("input[aria-describedby^=project-trust-help]")?.checked).toBe(true);
});
