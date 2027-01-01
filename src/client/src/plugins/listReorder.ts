import type { ListReorderCapabilityV1, PluginCapabilityProvision } from "../../../plugin-api";
import { ListReorderController } from "../components/listReorderController";

function isListReorder(value: unknown): value is ListReorderCapabilityV1 {
  return typeof value === "object" && value !== null && "createController" in value && typeof value.createController === "function";
}

export const listReorderProvision: PluginCapabilityProvision<ListReorderCapabilityV1> = {
  capability: {
    pluginId: "pi-web", id: "list-reorder", version: 1,
    parse(value) {
      if (!isListReorder(value)) throw new TypeError("List reorder capability v1 is unavailable");
      return value;
    },
  },
  value: Object.freeze<ListReorderCapabilityV1>({
    supportsScopedLists: true,
    createController: (host, options) => new ListReorderController(host, options),
  }),
};
