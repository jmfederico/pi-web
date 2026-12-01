import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** A locked process uses the physical release path, but native service definitions must outlive it. */
export function lockedInstallationRoot(packageRoot: string): string | undefined {
  const release = dirname(packageRoot);
  const releases = dirname(release);
  if (basename(packageRoot) !== "package" || basename(releases) !== "releases"
    || !/^release\.[a-zA-Z0-9]+$/u.test(basename(release))
    || !existsSync(join(release, ".pi-web-locked-release"))) return undefined;
  return dirname(releases);
}
