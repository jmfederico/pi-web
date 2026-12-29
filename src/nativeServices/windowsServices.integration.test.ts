import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { SessionDaemonClient } from "../sessiond/sessionDaemonClient.js";
import type { WindowsServicePlan } from "./windowsPlan.js";
import { compileWindowsServiceHost, readWindowsServices } from "./windowsServices.js";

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

const fixtureUser = String.raw`
function New-FixtureUser($login, $password) {
  $user = New-LocalUser -Name $login -Password $password -Description $env:TEST_OWNER -AccountExpires ([DateTime]::Now.AddHours(1))
  # Start-Process -Credential needs interactive logon, unlike the service itself.
  $users = 'S-1-5-32-545'
  if ($user.SID -notin (Get-LocalGroupMember -SID $users).SID) { Add-LocalGroupMember -SID $users -Member $user }
  $user
}
`;

const install = String.raw`
${fixtureUser}
$password = ConvertTo-SecureString ([Console]::In.ReadToEnd()) -AsPlainText -Force
$user = New-FixtureUser $name $password
$sid = $user.SID.Value
$credential = [pscredential]::new($account, $password)
icacls.exe $root /grant "*$($sid):(OI)(CI)RX" /T | Out-Null
if ($LASTEXITCODE) { throw 'Cannot grant fixture read access' }
icacls.exe "$root\state" /grant "*$($sid):(OI)(CI)M" | Out-Null
if ($LASTEXITCODE) { throw 'Cannot grant fixture state access' }
& $env:TEST_REGISTER -Action install -Sid $sid -HostPath $exe -PlanPath $plan -WebId web -Credential $credential
`;

const otherUserControls = String.raw`
${fixtureUser}
$password = ConvertTo-SecureString ("Aa1!" + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
$other = New-FixtureUser "$name-b" $password
$credential = [pscredential]::new("$env:COMPUTERNAME\$($other.Name)", $password)
foreach ($s in $web,$daemon) {
  $result = Start-Process -FilePath "$env:SystemRoot\System32\sc.exe" -ArgumentList "control $s 128" -Credential $credential -WorkingDirectory $env:SystemRoot -Wait -PassThru
  if ($result.ExitCode -ne 5) { throw "Expected ERROR_ACCESS_DENIED for $s, got $($result.ExitCode)" }
}
`;

const cleanup = String.raw`
$other = Get-LocalUser -Name "$name-b" -ErrorAction SilentlyContinue
if ($other -and $other.Description -eq $env:TEST_OWNER) { Remove-LocalUser -SID $other.SID }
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
  Get-Process -Name $name,"PiWebService","node" -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -in $exe, $env:TEST_NODE } |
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
  if (Get-LocalUser | Where-Object { $_.SID.Value -eq $sid }) { throw "Fixture account still exists: $sid" }
}
`;

const packageRoot = process.env["PI_WEB_TEST_WINDOWS_PACKAGE_ROOT"];

it.runIf(process.platform === "win32" && process.env["PI_WEB_TEST_WINDOWS_SCM"] === "1")(
  packageRoot === undefined
    ? "runs isolated SCM services, recovers crashes, and tears down their independent process trees"
    : "installs the npm package as SCM services and preserves the live session and terminal across a web restart",
  async () => {
    // SCM can keep a deleted user's profile hive loaded until reboot. Only the
    // disposable runner VM owns that profile; never force-unload it on a host.
    if (process.env["GITHUB_ACTIONS"] !== "true" || process.env["RUNNER_ENVIRONMENT"] !== "github-hosted") {
      throw new Error("Run the Windows SCM integration test on a disposable GitHub-hosted Windows runner.");
    }
    const name = `pwt${randomBytes(6).toString("hex")}`;
    // Node resolves each ancestor of its entrypoint. A different account cannot
    // inspect the runner's private AppData, even with access to a temp subfolder.
    const shared = process.env["ProgramData"];
    if (shared === undefined || shared === "") throw new Error("Missing Windows ProgramData directory");
    const root = mkdtempSync(join(shared, "PI WEB SCM "));
    const node = join(root, packageRoot === undefined ? `${name}.exe` : "node.exe");
    const state = join(root, "state");
    // Match the CLI's LOCALAPPDATA layout. The host writes instance markers beside the plan.
    const services = join(state, "PI WEB", "Services");
    const exe = join(services, "PiWebService.exe");
    const planPath = join(services, "services.json");
    const register = packageRoot === undefined ? fileURLToPath(new URL("./windows/register.ps1", import.meta.url))
      : join(packageRoot, "dist", "nativeServices", "windows", "register.ps1");
    const script = join(root, "service fixture.mjs");
    const owner = randomBytes(16).toString("hex");
    // Only the registration and owner logon processes receive the password, over stdin.
    const password = `Aa1!${randomBytes(16).toString("hex")}`;
    const powershell = (command: string, input?: string) => execFileSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-Command", String.raw`
        $ErrorActionPreference = 'Stop'
        $env:PSModulePath = "$PSHOME\Modules"
        $root = $env:TEST_ROOT
        $name = $env:TEST_USER
        $account = "$env:COMPUTERNAME\$name"
        $exe = $env:TEST_EXE
        $plan = $env:TEST_PLAN
        ${command}
      `,
    ], {
      env: {
        ...process.env, TEST_ROOT: root, TEST_USER: name, TEST_OWNER: owner,
        TEST_REGISTER: register, TEST_EXE: exe, TEST_NODE: node, TEST_PLAN: planPath,
      },
      // Uninstall waits for two independent 30-second SCM stop budgets.
      input, encoding: "utf8", timeout: 70_000,
    }).trim();
    // Report cleanup separately so it cannot hide a service lifecycle failure.
    onTestFinished(() => {
      try {
        powershell(cleanup);
      } finally {
        rmSync(root, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
      }
    }, 60_000);
    const service = (command: string, input?: string) => powershell(`
      $user = Get-LocalUser -Name $name
      if ($user.Description -ne $env:TEST_OWNER) { throw 'Fixture account changed' }
      $sid = $user.SID.Value
      $web = "PiWeb-$sid-web"
      $daemon = "PiWeb-$sid-sessiond"
      ${command}
    `, input);
    const manage = (action: string) => action === "uninstall" ? service(`
      $password = ConvertTo-SecureString ([Console]::In.ReadToEnd()) -AsPlainText -Force
      $credential = [pscredential]::new($account, $password)
      & $env:TEST_REGISTER -Sid $sid -HostPath $exe -PlanPath $plan -Action uninstall -Credential $credential
    `, password) : service(`& $env:TEST_REGISTER -Sid $sid -HostPath $exe -PlanPath $plan -Action ${action}`);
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
      mkdirSync(services, { recursive: true });
      // Hosted Node can live in the runner's private tool cache.
      copyFileSync(process.execPath, node);
      if (packageRoot !== undefined) {
        await smokePackagedServices({
          packageRoot, root, state, node, exe, planPath, manage, service,
          withPassword: (command) => powershell(command, password),
        });
        return;
      }
      compileWindowsServiceHost(exe);
      writeFileSync(script, fixture);
      const plan: WindowsServicePlan = {
        node, packageRoot: root, workingDirectory: state, logDirectory: state,
        environment: {
          TEST_MARKER: owner, PI_WEB_WINDOWS_SERVICE: "1", PI_WEB_DATA_DIR: state, PI_WEB_CONFIG: join(state, "config.json"),
        },
        args: { sessiond: [script, "sessiond"], web: [script, "web"] },
      };
      writeFileSync(planPath, JSON.stringify(plan));
      powershell(install, password);
      // A regular CLI inspection by the runner must not pick up another user's services.
      expect(readWindowsServices()).toEqual([]);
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
      // Default SCM grants can include custom controls for interactive users.
      service(otherUserControls);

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

      // Enter stop while SCM has recovery queued, without a second PowerShell startup.
      // A replacement may start during stop, but must not be left running afterward.
      manage("start -Target web");
      const crashing = await started("web", 4);
      service(String.raw`
        $service = Get-Service $web
        [IO.File]::WriteAllText((Join-Path "$root\state" "${Number(crashing.pid)}.crash"), '')
        $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(10))
        & $env:TEST_REGISTER -Sid $sid -HostPath $exe -PlanPath $plan -Action stop -Target web
      `);
      expect(service("(Get-Service $web).Status")).toBe("Stopped");
      writeFileSync(join(state, `${recovered.pid}.crash`), "");
      await expectTrees(await started("sessiond", 4));
      expect(service("(Get-Service $web).Status")).toBe("Stopped");

      // The fixture uses ProgramData. A request from the desktop must never be
      // allowed to pair that directory with a different service account.
      for (const action of ["install", "uninstall"]) {
        expect(() => service(`
          $data = @{ action = '${action}'; sid = $sid; host = $exe; plan = $plan; webId = 'web' } | ConvertTo-Json -Compress
          & $env:TEST_REGISTER -Request ([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($data)))
        `)).toThrow("Service files must be in the local profile");
      }
      manage("uninstall");
      const statuses = () => service("foreach ($s in $web,$daemon) { sc.exe query $s | Out-Null; $LASTEXITCODE }");
      await expect.poll(() => statuses().split(/\s+/), { timeout: 10_000 }).toEqual(["1060", "1060"]); // ERROR_SERVICE_DOES_NOT_EXIST
      await expectTrees();
    } catch (error) {
      if (packageRoot === undefined) {
        console.error("SCM fixture logs:", { sessiond: starts("sessiond"), web: starts("web") });
      } else {
        for (const id of ["sessiond", "web"]) {
          const log = join(state, "logs", `${id}.log`);
          if (existsSync(log)) console.error(`${id}:`, readFileSync(log, "utf8").slice(-16_000));
        }
      }
      throw error;
    }
  }, 180_000,
);

async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve, reject) => server.close((error) => { if (error) reject(error); else resolve(); }));
  if (address === null || typeof address === "string") throw new Error("Could not allocate Windows smoke test port");
  return address.port;
}

async function smokePackagedServices(input: {
  packageRoot: string;
  root: string;
  state: string;
  node: string;
  exe: string;
  planPath: string;
  withPassword: (command: string) => string;
  manage: (action: string) => string;
  service: (command: string) => string;
}): Promise<void> {
  const { packageRoot, root, state, node, exe, planPath, manage, service } = input;
  const modules = join(packageRoot, "dist", "nativeServices");
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- Compile the shipped C# source via the installed build of this module.
  const packaged: typeof import("./windowsServices.js") = await import(pathToFileURL(join(modules, "windowsServices.js")).href);
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- The smoke test installs this checkout's build at a runtime-selected prefix.
  const { windowsServicePlan, windowsBash }: typeof import("./windowsPlan.js") = await import(pathToFileURL(join(modules, "windowsPlan.js")).href);
  packaged.compileWindowsServiceHost(exe);
  const port = await unusedPort();
  const pipe = `\\\\.\\pipe\\pi-web-smoke-${randomBytes(12).toString("hex")}`;
  const cwd = join(state, "workspace");
  const configPath = join(state, "config.json");
  mkdirSync(cwd);
  writeFileSync(configPath, "{}");
  const bash = windowsBash(process.env);
  const systemRoot = process.env["SystemRoot"] ?? "C:\\Windows";
  const toolPath = `${dirname(bash)};${dirname(node)};${systemRoot}\\System32`;
  const plan = windowsServicePlan({
    node, packageRoot, home: state, dataDirectory: state, configPath,
    piPackage: join(dirname(dirname(packageRoot)), "@earendil-works", "pi-coding-agent"),
    environment: {
      PATH: toolPath, LOCALAPPDATA: state,
      PI_WEB_HOST: "127.0.0.1", PI_WEB_PORT: String(port), PI_WEB_SESSIOND_SOCKET: pipe, PI_WEB_SKIP_VERSION_CHECK: "1",
      PI_CODING_AGENT_DIR: join(state, "agent"),
    },
  });
  plan.environment["SHELL"] = bash;
  writeFileSync(planPath, JSON.stringify(plan));
  // Use the npm shim with the same Git Bash and Node available to the services.
  const shim = join(packageRoot, "..", "..", "..", "pi-web.cmd");
  writeFileSync(join(root, "owner.cmd"), [
    "@echo off",
    `set "LOCALAPPDATA=${state}"`,
    `set "PATH=${toolPath}"`,
    `call "${shim}" %* > "${state}\\cli.log" 2>&1`,
    "exit /b %ERRORLEVEL%",
  ].join("\r\n"));
  const cli = (args: "status" | "restart web") => input.withPassword(String.raw`
    $password = ConvertTo-SecureString ([Console]::In.ReadToEnd()) -AsPlainText -Force
    $credential = [pscredential]::new($account, $password)
    $process = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/d /c owner.cmd ${args}' -Credential $credential -WorkingDirectory $root -Wait -PassThru
    $output = Get-Content -LiteralPath "$root\state\cli.log" -Raw
    if ($process.ExitCode -ne 0) { throw "pi-web ${args} failed ($($process.ExitCode)): $output" }
    $output
  `);
  input.withPassword(install);
  expect(JSON.parse(manage("inspect"))).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "sessiond", automatic: true }),
    expect.objectContaining({ id: "web", automatic: true }),
  ]));

  const webUrl = `http://127.0.0.1:${String(port)}`;
  const web = async (path: string, body?: unknown): Promise<unknown> => {
    const response = await fetch(webUrl + path, {
      signal: AbortSignal.timeout(5_000),
      ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const text = await response.text();
    expect(response.ok, `${path}: ${text}`).toBe(true);
    return JSON.parse(text);
  };
  const daemon = new SessionDaemonClient({ socketPath: pipe });
  const daemonJson = async (path: string, body?: unknown): Promise<unknown> => {
    const result = await daemon.request(body === undefined ? "GET" : "POST", path, body, { signal: AbortSignal.timeout(5_000) });
    expect(result.statusCode, `${path}: ${result.body}`).toBeGreaterThanOrEqual(200);
    expect(result.statusCode, `${path}: ${result.body}`).toBeLessThan(300);
    return JSON.parse(result.body);
  };
  const ready = () => expect.poll(() => web("/api/pi-web/version"), { timeout: 45_000 }).toMatchObject({
    components: { web: { available: true }, sessiond: { available: true } },
  });
  manage("start -Target sessiond");
  manage("start -Target web");
  await ready();
  expect((await fetch(webUrl, { signal: AbortSignal.timeout(5_000) })).ok).toBe(true);
  const session = await daemonJson("/sessions", { cwd });
  expect(field(session, "sessionId") ?? field(session, "id")).toEqual(expect.any(String));
  const project = await daemonJson("/projects", { path: cwd, name: "Windows smoke" });
  const projectId = encodeURIComponent(stringField(project, "id"));
  const catalog = await web(`/api/projects/${projectId}/workspaces`);
  const workspaces = field(catalog, "workspaces");
  if (!Array.isArray(workspaces)) throw new Error("Missing workspaces in project catalog");
  const workspaceId = encodeURIComponent(stringField(workspaces[0], "id"));
  const manifest = await web("/pi-web-plugins/manifest.json");
  const plugins = field(manifest, "plugins");
  if (!Array.isArray(plugins)) throw new Error("Missing plugins in plugin manifest");
  const revision = stringField(plugins.find((plugin: unknown) => field(plugin, "id") === "pi-web.terminal"), "backendRevision");
  const path = `/api/paired-plugin-backends/pi-web.terminal/projects/${projectId}/workspaces/${workspaceId}/terminal`;
  const terminalId = stringField(await web(`${path}.create`, { revision, input: {} }), "id");
  const daemonPid = () => service("(Get-CimInstance Win32_Service -Filter \"Name='$daemon'\").ProcessId");
  const pid = daemonPid();
  expect(Number(pid)).toBeGreaterThan(0);
  const status = cli("status");
  expect(status).toContain("web: Running");
  expect(status).toContain("sessiond: Running");
  const webInstance = () => readFileSync(`${planPath}.web.instance`, "utf8").trim();
  const instance = webInstance();
  cli("restart web");
  await ready();
  expect(webInstance()).not.toBe(instance);
  expect(daemonPid()).toBe(pid);
  expect(await daemonJson("/health")).toMatchObject({ activeSessions: 1 });
  expect(await web(`${path}.list`, { revision, input: null })).toContainEqual(expect.objectContaining({ id: terminalId, exited: false }));
  await web(`${path}.close`, { revision, input: { terminalId } });
  manage("uninstall");
  for (const id of ["web", "sessiond"]) {
    expect(readFileSync(join(state, "logs", `${id}.log`), "utf8")).not.toContain("Graceful shutdown timed out");
  }
  expect(JSON.parse(manage("inspect"))).toEqual([]);
  expect(readFileSync(configPath, "utf8")).toBe("{}");
}

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object" ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
}

function stringField(value: unknown, key: string): string {
  const entry = field(value, key);
  if (typeof entry !== "string") throw new Error(`Missing ${key} in ${JSON.stringify(value)}`);
  return entry;
}
