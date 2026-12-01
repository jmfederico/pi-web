import { describe, expect, it, vi } from "vitest";
import { projectRuntimeLock, verifyRuntimeCooldown } from "./locked-runtime.mjs";

const now = Date.parse("2026-01-08T12:00:00Z");
const tarball = (name, version = "1.0.0") => ({
  version,
  resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
  integrity: "sha512-test",
});
const manifest = {
  name: "pi-web",
  version: "2.0.0",
  dependencies: { alias: "npm:upstream@^1.0.0" },
  optionalDependencies: { native: "^1.0.0" },
  devDependencies: { cli: "^1.0.0" },
  peerDependencies: { "@earendil-works/pi-coding-agent": "*" },
};
const lock = { lockfileVersion: 3, packages: {
  "": manifest,
  "node_modules/cli": { ...tarball("cli"), dev: true },
  "node_modules/@earendil-works/pi-coding-agent": { ...tarball("@earendil-works/pi-coding-agent"), dev: true },
  "node_modules/alias": { ...tarball("upstream"), name: "upstream", dependencies: { nested: "1.0.0" } },
  "node_modules/alias/node_modules/nested": tarball("nested"),
  "node_modules/native": { ...tarball("native"), optional: true, hasInstallScript: true },
} };

function packument(name, published) {
  const { resolved, integrity } = tarball(name);
  return { time: { "1.0.0": published }, versions: { "1.0.0": { dist: { tarball: resolved, integrity } } } };
}

const verify = (getPackument, exceptions = []) => verifyRuntimeCooldown(
  projectRuntimeLock(manifest, lock).versions, exceptions, { now, getPackument },
);

describe("locked runtime release", () => {
  it("keeps tested runtime paths including nested and optional dependencies, but excludes Pi and dev-only packages", () => {
    const { runtimeManifest, runtimeLock, versions } = projectRuntimeLock(manifest, lock);
    expect(runtimeManifest.dependencies).toEqual(manifest.dependencies);
    expect(runtimeManifest.optionalDependencies).toEqual(manifest.optionalDependencies);
    expect(runtimeManifest).not.toHaveProperty("devDependencies");
    expect(runtimeManifest).not.toHaveProperty("peerDependencies");
    expect(Object.keys(runtimeLock.packages)).toEqual([
      "", "node_modules/alias", "node_modules/alias/node_modules/nested", "node_modules/native",
    ]);
    expect(runtimeLock.packages["node_modules/native"]).toEqual(lock.packages["node_modules/native"]);
    expect([...versions.keys()]).toEqual(["upstream@1.0.0", "nested@1.0.0", "native@1.0.0"]);
  });

  it("rejects accidentally including Pi in the runtime tree", () => {
    const packages = { ...lock.packages, "node_modules/sdk-alias": {
      ...tarball("@earendil-works/pi-coding-agent"), name: "@earendil-works/pi-coding-agent",
    } };
    expect(() => projectRuntimeLock(manifest, { ...lock, packages })).toThrow(/must not ship.*pi-coding-agent/u);
  });

  it("accepts versions exactly seven days old and looks up aliases by their public name", async () => {
    const getPackument = vi.fn(async (name) => packument(name, "2026-01-01T12:00:00Z"));
    await expect(verify(getPackument)).resolves.toEqual([]);
    expect(getPackument.mock.calls.flat().sort()).toEqual(["native", "nested", "upstream"]);
  });

  it("rejects a young transitive version unless its exact version has a security exception", async () => {
    const getPackument = async (name) => packument(name, name === "nested" ? "2026-01-01T12:00:01Z" : "2025-12-01T00:00:00Z");
    const exception = { name: "nested", version: "1.0.0", reason: "Fixes an urgent security issue" };
    await expect(verify(getPackument, [{ ...exception, version: "0.9.9" }])).rejects.toThrow(
      "nested@1.0.0: eligible after 2026-01-08T12:00:01.000Z",
    );
    await expect(verify(getPackument, [exception])).resolves.toEqual(["nested@1.0.0: Fixes an urgent security issue"]);
  });

  it("fails closed when the registry cannot verify the lock, even with an exception", async () => {
    const getPackument = async (name) => {
      const metadata = packument(name, "2025-12-01T00:00:00Z");
      if (name === "nested") metadata.versions["1.0.0"].dist.integrity = "sha512-different";
      if (name === "native") delete metadata.time["1.0.0"];
      return metadata;
    };
    await expect(verify(getPackument, [{ name: "nested", version: "1.0.0", reason: "Urgent fix" }])).rejects.toThrow(
      /native@1\.0\.0: could not verify[^\n]*\nnested@1\.0\.0: could not verify/u,
    );
  });
});
