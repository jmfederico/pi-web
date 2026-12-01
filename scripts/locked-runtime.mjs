const REGISTRY = "https://registry.npmjs.org";
const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const HOST_PI_PACKAGES = new Set(["pi-coding-agent", "pi-agent-core", "pi-ai", "pi-tui"].map(
  (name) => `@earendil-works/${name}`,
));

// The installer uses this pair in a parent directory of the unmodified npm package.
// That keeps its shipped manifest (including the advisory Pi support floor) intact.
export function projectRuntimeLock(manifest, lock) {
  if (lock.lockfileVersion !== 3 || !lock.packages?.[""]) {
    throw new Error("Expected a version 3 repository package-lock.json");
  }
  const { name, version, dependencies, optionalDependencies, engines } = manifest;
  const runtimeManifest = { name, version, private: true, dependencies, optionalDependencies, engines };
  const packages = { "": { name, version, dependencies, optionalDependencies, engines } };
  const versions = new Map();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev) continue;
    const name = entry.name ?? path.split("node_modules/").at(-1);
    if (HOST_PI_PACKAGES.has(name)) throw new Error(`Locked install must not ship the host's ${name}`);
    const { version, resolved, integrity } = entry;
    if (!name || !version || !integrity || !resolved || entry.link || entry.inBundle) {
      throw new Error(`Expected a registry tarball with integrity for ${path}`);
    }
    const tarball = new URL(resolved);
    if (tarball.origin !== REGISTRY || tarball.username || tarball.password) {
      throw new Error(`Expected an npm public registry tarball for ${path}`);
    }
    const key = `${name}@${version}`;
    const existing = versions.get(key);
    if (existing && (existing.resolved !== resolved || existing.integrity !== integrity)) {
      throw new Error(`Inconsistent tarballs for ${key} in the repository lock`);
    }
    versions.set(key, { name, version, resolved, integrity });
    packages[path] = entry;
  }
  return { runtimeManifest, runtimeLock: { name, version, lockfileVersion: 3, requires: true, packages }, versions };
}

export async function verifyRuntimeCooldown(versions, exceptions, { now, getPackument }) {
  const exceptionsByVersion = new Map();
  if (!Array.isArray(exceptions)) throw new Error("Expected a list of locked runtime security exceptions");
  for (const { name, version, reason } of exceptions) {
    if (![name, version, reason].every((field) => typeof field === "string" && field.trim())) {
      throw new Error("Each cooldown exception must specify a package name, exact version, and security rationale");
    }
    const key = `${name}@${version}`;
    if (exceptionsByVersion.has(key)) throw new Error(`Duplicate cooldown exception for ${key}`);
    exceptionsByVersion.set(key, reason);
  }
  const byName = Map.groupBy(versions.values(), ({ name }) => name);
  const violations = [];
  const waived = [];
  const packages = [...byName.entries()];
  // One full registry response per package name. Bound concurrent downloads.
  for (let index = 0; index < packages.length; index += 8) {
    await Promise.all(packages.slice(index, index + 8).map(async ([name, entries]) => {
      const metadata = await getPackument(name);
      for (const { version, resolved, integrity } of entries) {
        const key = `${name}@${version}`;
        const dist = metadata.versions?.[version]?.dist;
        const published = Date.parse(metadata.time?.[version]);
        if (dist?.tarball !== resolved || dist?.integrity !== integrity || !Number.isFinite(published) || published > now) {
          violations.push(`${key}: could not verify locked tarball and publication time against npm`);
          continue;
        }
        if (now - published >= COOLDOWN_MS) continue;
        const reason = exceptionsByVersion.get(key);
        if (reason) waived.push(`${key}: ${reason}`);
        else violations.push(`${key}: eligible after ${new Date(published + COOLDOWN_MS).toISOString()}`);
      }
    }));
  }
  if (violations.length) throw new Error(`Locked runtime cooldown failed:\n${violations.sort().join("\n")}`);
  return waived.sort();
}

export async function fetchNpmPackument(name) {
  const response = await fetch(`${REGISTRY}/${encodeURIComponent(name)}`, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`npm metadata for ${name}: HTTP ${response.status}`);
  return response.json();
}
