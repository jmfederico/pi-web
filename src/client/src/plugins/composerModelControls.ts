import type { ComposerModelControlContext, ComposerModelControlContribution } from "../../../plugin-api";

export type ComposerModelControlTarget = Omit<ComposerModelControlContext, "backend" | "signal">;

/** Keeps mounted controls stable through prompt edits and unrelated app renders. */
export class ComposerModelControls {
  private targetKey: string | undefined;
  private readonly mounted = new Map<ComposerModelControlContribution, { controller: AbortController; element?: HTMLElement }>();

  update(target: ComposerModelControlTarget | undefined, controls: readonly ComposerModelControlContribution[]): HTMLElement[] {
    if (target === undefined) {
      this.clear();
      return [];
    }
    const key = JSON.stringify([target.machineId, target.projectId, target.workspaceId, target.sessionId, target.model.provider, target.model.id]);
    if (this.targetKey !== key) {
      this.clear();
      this.targetKey = key;
    }
    for (const [control, mount] of this.mounted) {
      if (controls.includes(control)) continue;
      mount.controller.abort();
      this.mounted.delete(control);
    }
    return controls.flatMap((control) => {
      let mount = this.mounted.get(control);
      if (mount === undefined) {
        const controller = new AbortController();
        let element: HTMLElement | undefined;
        try {
          element = control.create({ ...target, signal: controller.signal });
          if (element === undefined) controller.abort();
        } catch (error) {
          controller.abort();
          console.warn(`PI WEB composer model control ${control.id} failed`, error);
        }
        mount = { controller, ...(element === undefined ? {} : { element }) };
        this.mounted.set(control, mount);
      }
      return mount.element === undefined ? [] : [mount.element];
    });
  }

  clear(): void {
    this.targetKey = undefined;
    for (const mount of this.mounted.values()) mount.controller.abort();
    this.mounted.clear();
  }
}
