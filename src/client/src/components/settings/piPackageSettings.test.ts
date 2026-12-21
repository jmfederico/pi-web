import { describe, expect, it } from "vitest";
import type { PiPackageInfo } from "../../api";
import { friendlyPiPackageErrorMessage, isPiPackageOperationPending, normalizePiPackageSource, piPackageFilteredLabel, piPackageMutationFollowUpMessage, piPackagesResponseAfterMutation, piPackageScopeLabel, piPackageSourceValidationMessage, piPackageTargetContext, piPackageTargetLabel, piPackageUpdateDisabledReason, type PiPackageTargetContext } from "./piPackageSettings";

const userPackage: PiPackageInfo = { source: "npm:@acme/tools", scope: "user", filtered: false, installedPath: "/home/test/.pi/packages/tools" };
const projectPackage: PiPackageInfo = { source: "../project-tools", scope: "project", filtered: true };
const localTarget: PiPackageTargetContext = { id: "local", name: "local", kind: "local" };
const remoteTarget: PiPackageTargetContext = { id: "remote-a", name: "Lab Mac", kind: "remote" };

describe("Pi package settings helpers", () => {
  it("normalizes and validates install sources without adding location choices", () => {
    expect(normalizePiPackageSource("  npm:@acme/tools  ")).toBe("npm:@acme/tools");
    expect(piPackageSourceValidationMessage("  npm:@acme/tools  ")).toBeUndefined();
    expect(piPackageSourceValidationMessage("   ")).toContain("Enter an npm package, Git URL, or local path");
  });

  it("formats package metadata with Pi package terminology", () => {
    expect(piPackageScopeLabel(userPackage)).toBe("User scope");
    expect(piPackageScopeLabel(projectPackage)).toBe("Project scope");
    expect(piPackageFilteredLabel(userPackage)).toBe("Available in this PI WEB process");
    expect(piPackageFilteredLabel(projectPackage)).toBe("Filtered by current Pi package settings");
  });

  it("allows updates for user-scope packages and explains project-scope limits", () => {
    expect(piPackageUpdateDisabledReason(userPackage)).toBeUndefined();
    expect(piPackageUpdateDisabledReason(projectPackage)).toContain("This view updates user packages only");
  });

  it("matches pending operations by action and source", () => {
    expect(isPiPackageOperationPending({ kind: "remove", source: "npm:@acme/tools" }, "remove", "npm:@acme/tools")).toBe(true);
    expect(isPiPackageOperationPending({ kind: "remove", source: "npm:@acme/tools" }, "remove", "npm:@acme/other")).toBe(false);
    expect(isPiPackageOperationPending({ kind: "update", source: "npm:@acme/tools" }, "update")).toBe(true);
  });

  it("labels package targets", () => {
    expect(piPackageTargetContext(undefined)).toEqual(localTarget);
    expect(piPackageTargetLabel(localTarget)).toBe("local (local gateway)");
    expect(piPackageTargetLabel(remoteTarget)).toBe("Lab Mac (remote machine)");
  });

  it("distinguishes session and browser reloads from possible server-plugin restarts", () => {
    const message = piPackageMutationFollowUpMessage("install");

    expect(message).toContain("Type /reload in each idle PI WEB session");
    expect(message).toContain("extensions, skills, prompts, and themes");
    expect(message).toContain("Reload this browser tab for PI WEB browser plugin changes");
    expect(message).toContain("may also need a session daemon restart");
    expect(message).toContain("interrupts active sessions");
  });

  it("scopes remote package mutation follow-up copy to the selected machine", () => {
    const message = piPackageMutationFollowUpMessage("update", remoteTarget);

    expect(message).toContain("Pi finished the update request on Lab Mac. Check for updates again to verify the result.");
    expect(message).toContain("each idle PI WEB session on Lab Mac");
    expect(message).toContain("PI WEB browser plugin changes served by Lab Mac");
  });

  it("carries a mutation's refreshed installable-known-package suggestions forward, omitting the field when absent", () => {
    const suggestion = { id: "@jmfederico/pi-relay", label: "Relays", description: "Relay method prompts and skill.", source: "/pi-web/dist/pi-packages/relays" };

    expect(piPackagesResponseAfterMutation({ packages: [userPackage], installableKnownPackages: [suggestion] })).toEqual({
      packages: [userPackage],
      installableKnownPackages: [suggestion],
    });
    expect(piPackagesResponseAfterMutation({ packages: [userPackage] })).toEqual({ packages: [userPackage] });
  });

  it("turns remote transport failures into package-management guidance", () => {
    expect(friendlyPiPackageErrorMessage("Not Found", remoteTarget)).toBe("Not Found");
    expect(friendlyPiPackageErrorMessage("Remote machine unavailable", remoteTarget)).toBe("Could not reach Lab Mac for Pi package management. Check the machine connection and try again.");
    expect(friendlyPiPackageErrorMessage("Remote machine timeout", remoteTarget)).toContain("may still be running remotely");
    expect(friendlyPiPackageErrorMessage("Not Found", localTarget)).toBe("Not Found");
  });
});
