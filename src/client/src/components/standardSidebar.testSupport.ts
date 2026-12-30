import standardSidebar from "../../../../pi-web-plugins/standard-sidebar/pi-web-plugin";
import { adaptPublicPlugin } from "../plugins/publicContext";
import { PluginRegistry } from "../plugins/registry";
import type { PiWebApp } from "./PiWebApp";

/** Render-only fixtures skip manifest discovery, but use the real browser registration and admission path. */
export async function registerStandardSidebar(app: PiWebApp, machineIds: readonly string[] = ["local"]): Promise<void> {
  const registry: unknown = Reflect.get(app, "plugins");
  if (!(registry instanceof PluginRegistry)) throw new Error("Expected plugin registry");
  Reflect.set(app, "verifiedPluginModeByMachine", new Map(machineIds.map((id) => [id, "recovery-disabled"])));
  await registry.register({ id: "standard-sidebar", plugin: adaptPublicPlugin(standardSidebar) });
}
