import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fetchNpmPackument, projectRuntimeLock, verifyRuntimeCooldown } from "./locked-runtime.mjs";

const readJson = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const [manifest, lock, exceptions] = await Promise.all([
  readJson("../package.json"),
  readJson("../package-lock.json"),
  readJson("./locked-runtime-security-exceptions.json"),
]);
const { runtimeManifest, runtimeLock, versions } = projectRuntimeLock(manifest, lock);
const waived = await verifyRuntimeCooldown(versions, exceptions, { now: Date.now(), getPackument: fetchNpmPackument });
for (const exception of waived) console.log(`Locked runtime security exception: ${exception}`);

const output = new URL("../dist/locked-runtime/", import.meta.url);
await mkdir(output, { recursive: true });
// npm pack excludes package-lock.json; the installer restores npm's filenames.
for (const [filename, value] of [["manifest.json", runtimeManifest], ["lock.json", runtimeLock]]) {
  await writeFile(new URL(filename, output), `${JSON.stringify(value, null, 2)}\n`);
}
console.log(`Verified ${versions.size} locked runtime package versions.`);
