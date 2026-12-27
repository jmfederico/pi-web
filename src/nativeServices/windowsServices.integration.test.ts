import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import type { WindowsServicePlan } from "./windowsPlan.js";
import { compileWindowsServiceHost } from "./windowsServices.js";

// The descendant deliberately outlives its parent unless the service job closes.
const fixture = String.raw`
import { spawn } from "node:child_process";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { createInterface } from "node:readline";
const id = process.argv[2];
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 180000)"], { stdio: "ignore" });
createInterface({ input: process.stdin }).once("line", () => {
  writeFileSync(process.pid + ".stopped", "");
  process.exit(0);
});
setTimeout(() => process.exit(0), 180000);
setInterval(() => {
  for (const [action, code] of [[".crash", 7], [".exit", 0]]) {
    const request = process.pid + action;
    if (!existsSync(request)) continue;
    unlinkSync(request);
    process.exit(code);
  }
}, 100);
console.log(id, userInfo().username, process.env.TEST_MARKER, process.pid, child.pid);
`;

const install = String.raw`
$password = ConvertTo-SecureString ("Aa1!" + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
$user = New-LocalUser -Name $name -Password $password -Description $env:TEST_OWNER -AccountExpires ([DateTime]::Now.AddHours(1))
$sid = $user.SID.Value
$credential = [pscredential]::new($account, $password)
icacls.exe $root /grant "*$($sid):(OI)(CI)RX" /T | Out-Null
if ($LASTEXITCODE) { throw 'Cannot grant fixture read access' }
icacls.exe "$root\state" /grant "*$($sid):(OI)(CI)M" | Out-Null
if ($LASTEXITCODE) { throw 'Cannot grant fixture state access' }
& $env:TEST_REGISTER -Action install -Sid $sid -HostPath $exe -PlanPath $plan -WebId web -Credential $credential
`;

const cleanup = String.raw`
$user = Get-LocalUser -Name $name -ErrorAction SilentlyContinue
if (!$user -or $user.Description -ne $env:TEST_OWNER) { exit 0 }
$sid = $user.SID.Value
try {
  # Also handle partial registration, test failures and uninstall failures.
  $failed = @()
  foreach ($service in "PiWeb-$sid-web", "PiWeb-$sid-sessiond") {
    sc.exe stop $service | Out-Null
    sc.exe delete $service | Out-Null
    if ($LASTEXITCODE -notin 0,1060,1072) { $failed += $service }
  }
  Get-Process -Name $name,"$name-host" -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -in $exe, "$root\$name.exe" } |
    Stop-Process -Force -ErrorAction Continue -ErrorVariable processErrors
  # Normal uninstall preserves shared logon rights. This new account had none.
  Add-Type -AssemblyName System.Configuration.Install, System.ServiceProcess
  $state = @{ Account = [System.ServiceProcess.ServiceAccount]::User; Username = $account; hadServiceLogonRight = $false }
  [System.Configuration.Install.Installer]::new().Install($state)
  try { [System.ServiceProcess.ServiceProcessInstaller]::new().Rollback($state) }
  catch {
    # Installation may already have rolled back the account right (ERROR_FILE_NOT_FOUND).
    if ($_.Exception.GetBaseException().NativeErrorCode -ne 2) { throw }
  }
  if ($failed -or $processErrors) { throw "Could not clean up fixture: $failed $processErrors" }
} finally {
  Remove-LocalUser -SID $user.SID
  # The profile service can retain the hive after SCM has stopped both jobs.
  # Never try to delete a loaded profile. Retry only a transient sharing violation.
  $deadline = [DateTime]::UtcNow.AddSeconds(75)
  while ($true) {
    $userProfile = Get-CimInstance Win32_UserProfile -Filter "SID='$sid'"
    if (!$userProfile) { break }
    if (!$userProfile.Loaded) {
      try { $userProfile | Remove-CimInstance; break }
      catch {
        if ($_.FullyQualifiedErrorId -notlike 'HRESULT 0x80070020,*' -or [DateTime]::UtcNow -ge $deadline) { throw }
      }
    }
    if ([DateTime]::UtcNow -ge $deadline) { throw "Windows did not release fixture profile $sid" }
    Start-Sleep -Milliseconds 500
  }
}
`;

it.runIf(process.platform === "win32" && process.env["PI_WEB_TEST_WINDOWS_SCM"] === "1")(
  "runs isolated SCM services, recovers crashes, and tears down their independent process trees",
  async () => {
    const name = `pwt${randomBytes(6).toString("hex")}`;
    // Node resolves each ancestor of its entrypoint. A different account cannot
    // inspect the runner's private AppData, even with access to a temp subfolder.
    const shared = process.env["ProgramData"];
    if (shared === undefined || shared === "") throw new Error("Missing Windows ProgramData directory");
    const root = mkdtempSync(join(shared, "PI WEB SCM "));
    const exe = join(root, `${name}-host.exe`);
    const node = join(root, `${name}.exe`);
    const state = join(root, "state");
    const script = join(root, "service fixture.mjs");
    const owner = randomBytes(16).toString("hex");
    const powershell = (command: string, timeout = 45_000) => execFileSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-Command", String.raw`
        $ErrorActionPreference = 'Stop'
        $env:PSModulePath = "$PSHOME\Modules"
        $root = $env:TEST_ROOT
        $name = $env:TEST_USER
        $account = "$env:COMPUTERNAME\$name"
        $exe = "$root\$name-host.exe"
        $plan = "$root\plan.json"
        ${command}
      `,
    ], {
      env: {
        ...process.env, TEST_ROOT: root, TEST_USER: name, TEST_OWNER: owner,
        TEST_REGISTER: fileURLToPath(new URL("./windows/register.ps1", import.meta.url)),
      },
      encoding: "utf8", timeout,
    }).trim();
    // Report cleanup separately so it cannot hide a service lifecycle failure.
    onTestFinished(() => {
      try {
        powershell(cleanup, 100_000);
      } finally {
        rmSync(root, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
      }
    }, 110_000);
    const service = (command: string) => powershell(`
      $user = Get-LocalUser -Name $name
      if ($user.Description -ne $env:TEST_OWNER) { throw 'Fixture account changed' }
      $sid = $user.SID.Value
      $web = "PiWeb-$sid-web"
      $daemon = "PiWeb-$sid-sessiond"
      ${command}
    `);
    const manage = (action: string) => service(`& $env:TEST_REGISTER -Sid $sid -HostPath $exe -PlanPath $plan -Action ${action}`);
    const starts = (id: string) => {
      const log = join(state, `${id}.log`);
      if (!existsSync(log)) return [];
      return readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean);
    };
    const started = async (id: string, count: number) => {
      await expect.poll(() => starts(id), { timeout: 20_000 }).toHaveLength(count);
      const line = starts(id)[count - 1];
      if (line === undefined) throw new Error(`Missing ${id} launch in the service log`);
      const [serviceId, user, marker, pid, child] = line.split(" ");
      expect([serviceId, user, marker]).toEqual([id, name, owner]);
      if (pid === undefined || child === undefined) throw new Error(`Missing fixture PIDs: ${line}`);
      return { pid, child };
    };
    const expectTrees = async (...trees: { pid: string; child: string }[]) => {
      // Restrict process inspection to the uniquely named copy of Node.
      await expect.poll(() => powershell("@(Get-Process -Name $name -ErrorAction SilentlyContinue).Id -join ' '")
        .split(/\s+/).filter(Boolean).sort(), { timeout: 10_000 })
        .toEqual(trees.flatMap(({ pid, child }) => [pid, child]).sort());
    };
    try {
      mkdirSync(state);
      // Hosted Node can live in the runner's private tool cache.
      copyFileSync(process.execPath, node);
      compileWindowsServiceHost(exe);
      writeFileSync(script, fixture);
      const plan: WindowsServicePlan = {
        node, packageRoot: root, workingDirectory: state, logDirectory: state,
        environment: {
          TEST_MARKER: owner, PI_WEB_WINDOWS_SERVICE: "1", PI_WEB_DATA_DIR: state, PI_WEB_CONFIG: join(state, "config.json"),
        },
        args: { sessiond: [script, "sessiond"], web: [script, "web"] },
      };
      writeFileSync(join(root, "plan.json"), JSON.stringify(plan));
      powershell(install);
      expect(JSON.parse(manage("inspect"))).toEqual(expect.arrayContaining([
        { id: "sessiond", state: "Stopped", automatic: true },
        { id: "web", state: "Stopped", automatic: true },
      ]));
      // The elevated fixture can control services regardless of their ACL. Verify
      // the owner also has lifecycle controls, but no change-config or deletion.
      const grants = service(`
        foreach ($s in $web,$daemon) {
          $sddl = sc.exe sdshow $s | Where-Object { $_ -match '^D:' }
          $acl = [Security.AccessControl.RawSecurityDescriptor]::new($sddl).DiscretionaryAcl
          ($acl | Where-Object { $_.SecurityIdentifier.Value -eq $sid -and $_.AceType -eq 'AccessAllowed' }).AccessMask
        }
      `);
      expect(grants.split(/\s+/).map(Number)).toEqual([0x13d, 0x13d]);
      manage("start -Target sessiond");
      manage("start -Target web");
      const daemon = await started("sessiond", 1);
      const web = await started("web", 1);
      await expectTrees(daemon, web);

      manage("restart -Target web");
      const restarted = await started("web", 2);
      expect(existsSync(join(state, `${web.pid}.stopped`))).toBe(true);
      await expectTrees(daemon, restarted);

      manage("stop -Target web");
      expect(existsSync(join(state, `${restarted.pid}.stopped`))).toBe(true);
      await expectTrees(daemon);
      manage("start -Target web");
      const running = await started("web", 3);

      manage("requestRestart -Target sessiond");
      const replacement = await started("sessiond", 2);
      expect(existsSync(join(state, `${daemon.pid}.stopped`))).toBe(true);
      await expectTrees(replacement, running);

      writeFileSync(join(state, `${running.pid}.exit`), "");
      await expect.poll(() => service("(Get-Service $web).Status"), { timeout: 10_000 }).toBe("Stopped");

      // Observe a full recovery interval without a sleep: only the crashed service returns.
      writeFileSync(join(state, `${replacement.pid}.crash`), "");
      const recovered = await started("sessiond", 3);
      await expectTrees(recovered);
      expect(service("(Get-Service $web).Status")).toBe("Stopped");
      expect(starts("web")).toHaveLength(3);

      manage("uninstall");
      const statuses = () => service("foreach ($s in $web,$daemon) { sc.exe query $s | Out-Null; $LASTEXITCODE }");
      await expect.poll(() => statuses().split(/\s+/), { timeout: 10_000 }).toEqual(["1060", "1060"]); // ERROR_SERVICE_DOES_NOT_EXIST
      await expectTrees();
    } catch (error) {
      console.error("SCM fixture logs:", { sessiond: starts("sessiond"), web: starts("web") });
      throw error;
    }
  }, 180_000,
);
