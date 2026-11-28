// @vitest-environment happy-dom
import { installNativeDialogFake } from "./nativeDialog.testSupport";
installNativeDialogFake();

import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionRenameDialog } from "./SessionRenameDialog";
import { requiredElement, settleRenderedDialog } from "./modalSurfaceTestSupport";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

describe("session rename dialog", () => {
  it("starts from the stored name and submits only a changed, normalized name", async () => {
    const onSubmit = vi.fn(() => Promise.resolve());
    const dialog = await mountDialog("Old name", onSubmit);
    expect(nameInput(dialog).value).toBe("Old name");
    expect(submitButton(dialog).disabled).toBe(true);

    await type(dialog, "  Old name  ");
    // The stored name is unchanged after normalization: nothing to submit.
    expect(submitButton(dialog).disabled).toBe(true);

    await type(dialog, "  New \n name ");
    expect(submitButton(dialog).disabled).toBe(false);
    submitButton(dialog).click();
    await settleRenderedDialog(dialog);

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("New name");
  });

  it("cannot submit an empty name", async () => {
    const onSubmit = vi.fn(() => Promise.resolve());
    const dialog = await mountDialog("Old name", onSubmit);

    await type(dialog, " \n\t ");

    expect(submitButton(dialog).disabled).toBe(true);
  });

  it("keeps the typed name and allows a retry after a failed rename", async () => {
    const onSubmit = vi.fn<(name: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Archived sessions are read-only. Restore the session to continue."))
      .mockResolvedValueOnce(undefined);
    const dialog = await mountDialog("", onSubmit);

    await type(dialog, "Release notes");
    submitButton(dialog).click();
    await settleRenderedDialog(dialog);

    expect(alert(dialog)?.textContent).toContain("Archived sessions are read-only. Restore the session to continue.");
    expect(nameInput(dialog).value).toBe("Release notes");
    expect(submitButton(dialog).disabled).toBe(false);

    submitButton(dialog).click();
    await settleRenderedDialog(dialog);

    expect(onSubmit.mock.calls).toEqual([["Release notes"], ["Release notes"]]);
    expect(alert(dialog)).toBeNull();
  });

  it("keeps the dialog open and ignores cancel requests while a rename is in flight", async () => {
    let finish: (() => void) | undefined;
    const onCancel = vi.fn();
    const dialog = await mountDialog("", () => new Promise<void>((resolve) => { finish = resolve; }), onCancel);

    await type(dialog, "Release notes");
    submitButton(dialog).click();
    await settleRenderedDialog(dialog);

    expect(nameInput(dialog).readOnly).toBe(true);
    requiredElement(dialog.shadowRoot?.querySelector<HTMLButtonElement>(".ui-dialog-footer button"), "cancel button").click();
    await settleRenderedDialog(dialog);
    expect(onCancel).not.toHaveBeenCalled();

    finish?.();
    await settleRenderedDialog(dialog);
    expect(onCancel).not.toHaveBeenCalled();
  });
});

async function mountDialog(initialName: string, onSubmit: (name: string) => Promise<void>, onCancel = vi.fn()): Promise<SessionRenameDialog> {
  const dialog = new SessionRenameDialog();
  dialog.initialName = initialName;
  dialog.onSubmit = onSubmit;
  dialog.onCancel = onCancel;
  document.body.append(dialog);
  await settleRenderedDialog(dialog);
  return dialog;
}

async function type(dialog: SessionRenameDialog, value: string): Promise<void> {
  const control = nameInput(dialog);
  control.value = value;
  control.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  await settleRenderedDialog(dialog);
}

function nameInput(dialog: SessionRenameDialog): HTMLInputElement {
  return requiredElement(dialog.shadowRoot?.querySelector<HTMLInputElement>("input[name='name']"), "name input");
}

function submitButton(dialog: SessionRenameDialog): HTMLButtonElement {
  return requiredElement(dialog.shadowRoot?.querySelector<HTMLButtonElement>("button[type='submit']"), "rename button");
}

function alert(dialog: SessionRenameDialog): Element | null | undefined {
  return dialog.shadowRoot?.querySelector("[role='alert']");
}
