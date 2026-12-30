import { MachineList } from "../../src/client/src/components/MachineList";

// Machine rows are owned by the host rather than the bundled sidebar.
const params = new URLSearchParams(location.search);
const style = document.createElement("style");
style.textContent = `
  :root { --pi-bg: #161616; --pi-surface: #252525; --pi-surface-hover: #303030; --pi-text: #eee; --pi-text-bright: #fff; --pi-border: #555; --pi-border-muted: #444; --pi-muted: #aaa; --pi-accent: #aaf; --pi-selection-bg: #303044; --pi-shadow: #0006; }
  body { margin: 0; background: var(--pi-bg); color: var(--pi-text); font-family: system-ui; }
  machine-list { margin: 20px; display: block; inline-size: min(340px, calc(100vw - 40px)); block-size: min(460px, 80dvh); }
`;
document.head.append(style);
const machines = new MachineList();
machines.machines = [1, 2, 3].map((number) => ({
  id: params.has("details") ? `01234567-89ab-cdef-0123-${String(number).padStart(12, "0")}` : String(number),
  name: `Machine ${String(number)}`, kind: params.has("noactions") ? "local" : "remote", baseUrl: "https://remote.invalid", createdAt: "", updatedAt: "",
}));
machines.onEdit = () => undefined;
machines.onRemove = () => undefined;
document.body.append(machines);
await machines.updateComplete;
document.body.dataset["ready"] = "true";
