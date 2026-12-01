import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const installer = resolve(dirname(fileURLToPath(import.meta.url)), "..", "install.sh");
const exec = promisify(execFile);

describe.skipIf(process.platform === "win32")("locked install script", () => {
  it("rejects a pre-lock release without installing dependencies or activating anything", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-web-install-script-"));
    try {
      const tools = join(root, "tools");
      const invoked = join(root, "tool-invoked");
      const packageDir = join(root, "package");
      const tarball = join(root, "pre-lock.tgz");
      const data = join(root, "data");
      await mkdir(tools);
      await mkdir(packageDir);
      await writeFile(join(packageDir, "package.json"), JSON.stringify({ name: "@jmfederico/pi-web", version: "1.0.0" }));
      for (const command of ["npm", "pi-web"]) {
        await writeFile(join(tools, command), '#!/bin/sh\ntouch "$INSTALL_TEST_INVOKED"\nexit 1\n', { mode: 0o700 });
      }
      await exec("tar", ["-czf", tarball, "-C", root, "package"]);

      await expect(exec("sh", [installer, "--tarball", tarball], {
        env: { ...process.env, PATH: `${tools}:${dirname(process.execPath)}:${process.env["PATH"] ?? ""}`,
          XDG_DATA_HOME: data, INSTALL_TEST_INVOKED: invoked },
      })).rejects.toThrow("does not provide a locked runtime");
      await expect(access(invoked)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(access(join(data, "pi-web", "locked", "current"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
