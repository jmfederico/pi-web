import { html, type TemplateResult } from "lit";
import { copyDetailLabels, idCopyTarget } from "../navigationCopy";
import type { DetailCopyController } from "./detailCopy";

/** Offer ID copying in Details without displaying the opaque value. */
export function renderCopyIdAction(kind: "session" | "workspace" | "project" | "machine", id: string, copy: DetailCopyController): TemplateResult {
  return html`<div data-id-detail>${copy.render(idCopyTarget(kind, id), copyDetailLabels.t(kind), "menu-item")}</div>`;
}
