# Windows PowerShell 5.1. Only registration and removal require elevation.
param(
  [ValidateSet('install','uninstall','inspect','start','stop','restart','requestRestart')][string]$Action,
  [string]$Sid, [string]$HostPath, [string]$PlanPath,
  [ValidateSet('web','uiDev')][string]$WebId = 'web',
  [ValidateSet('sessiond','web','uiDev')][string]$Target,
  [PSCredential]$Credential, [string]$Request
)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\Modules"
$fromRequest = $PSBoundParameters.ContainsKey('Request')
trap {
  if ($fromRequest) {
    [Console]::Error.WriteLine("PI WEB: $_")
    if (![Console]::IsInputRedirected) { Read-Host 'Press Enter to close' | Out-Null }
    exit 1
  }
  break
}
if ($fromRequest) {
  # The elevated helper takes only data, not a script or a caller-supplied password.
  $data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Request)) | ConvertFrom-Json
  if ($PSBoundParameters.Count -ne 1 -or $data -isnot [PSCustomObject]) { throw 'Invalid service request.' }
  foreach ($field in 'action','sid','host','plan','webId') {
    if ($data.$field -isnot [string]) { throw "Invalid service request field: $field" }
  }
  if ($data.action -cnotin 'install','uninstall' -or $data.webId -cnotin 'web','uiDev' -or
      $data.sid -cnotmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+\z') { throw 'Invalid service request.' }
  $Action = $data.action
  $WebId = $data.webId
  $Sid = $data.sid
  $HostPath = $data.host
  if ($HostPath -notmatch '^[a-z]:\\(?:[^\\]+\\)*PI WEB\\Services\\PiWebService\.exe\z' -or
      $HostPath.Substring(2) -match '[\p{Cc}"%:<>|?*/]' -or [IO.Path]::GetFullPath($HostPath) -ne $HostPath -or
      [IO.DriveInfo]::new($HostPath.Substring(0,3)).DriveType -notin 'Fixed','Removable','Ram') { throw 'Invalid local service host path.' }
  $PlanPath = [IO.Path]::Combine([IO.Path]::GetDirectoryName($HostPath), 'services.json')
  if (![string]::Equals($data.plan, $PlanPath, 'OrdinalIgnoreCase')) { throw 'Invalid service plan path.' }
}
$owner = [Security.Principal.SecurityIdentifier]::new($Sid)
$account = $owner.Translate([Security.Principal.NTAccount]).Value
if ($Action -in 'install','uninstall') {
  # UAC can change the process identity. Windows still knows which user owns
  # the interactive session, and SCM uses a separate, unfiltered logon token.
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Principal;
public static class PiWebRegistration {
    [DllImport("wtsapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool WTSQuerySessionInformation(IntPtr server, int session, int field, out IntPtr value, out int size);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr value);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool LogonUser(string user, string domain, IntPtr password, int type, int provider, out IntPtr token);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    static string SessionField(int field) {
        IntPtr value;
        int size;
        if (!WTSQuerySessionInformation(IntPtr.Zero, -1, field, out value, out size)) throw new Win32Exception();
        try { return Marshal.PtrToStringUni(value); }
        finally { WTSFreeMemory(value); }
    }
    public static string SessionSid() {
        string domain = SessionField(7), user = SessionField(5); // WTSDomainName, WTSUserName
        if (String.IsNullOrEmpty(domain) || String.IsNullOrEmpty(user)) throw new InvalidOperationException("No signed-in Windows user.");
        return new NTAccount(domain, user).Translate(typeof(SecurityIdentifier)).Value;
    }
    public static void CheckServiceAccount(string account, SecureString password, string sid) {
        int separator = account.IndexOf('\\');
        IntPtr secret = Marshal.SecureStringToGlobalAllocUnicode(password), token = IntPtr.Zero;
        try {
            if (!LogonUser(account.Substring(separator + 1), account.Substring(0, separator), secret, 5, 0, out token))
                throw new Win32Exception(); // LOGON32_LOGON_SERVICE
            using (var identity = new WindowsIdentity(token)) {
                if (identity.User.Value != sid || identity.IsSystem || new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                    throw new UnauthorizedAccessException("PI WEB requires a standard Windows service account.");
            }
        } finally {
            Marshal.ZeroFreeGlobalAllocUnicode(secret);
            if (token != IntPtr.Zero) CloseHandle(token);
        }
    }
}
'@
  if ($fromRequest) {
    $profileKey = "HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$Sid"
    $profilePath = [Microsoft.Win32.Registry]::GetValue($profileKey, 'ProfileImagePath', $null)
    if (!$profilePath -or ![string]::Equals($HostPath, [IO.Path]::Combine($profilePath, 'AppData\Local\PI WEB\Services\PiWebService.exe'), 'OrdinalIgnoreCase')) {
      throw 'Service files must be in the local profile of the requested account.'
    }
    $HostPath = [IO.Path]::Combine($profilePath, 'AppData\Local\PI WEB\Services\PiWebService.exe')
    $PlanPath = [IO.Path]::Combine([IO.Path]::GetDirectoryName($HostPath), 'services.json')
    if ([PiWebRegistration]::SessionSid() -ne $Sid) { throw 'The service account must be the signed-in user.' }
    Write-Host "PI WEB $Action for $account ($Sid)`nHost: $HostPath`nPlan: $PlanPath"
  } elseif (!$Credential -or $Credential.UserName -ne $account) {
    throw 'Direct administration requires an explicit service account credential.'
  }
}
$sc = "$env:SystemRoot\System32\sc.exe"
$recoveryDelayMs = 3000
function Invoke-Sc {
  $output = & $sc @args
  if ($LASTEXITCODE -ne 0) { throw ($output -join "`n") }
  $output
}
function CommandLine($name, $id) { '"{0}" {1} "{2}" {3}' -f $HostPath, $name, $PlanPath, $id }

# Validate the complete set before touching either service. Do not follow a
# replacement ImagePath, or manage a service running as another account.
$installed = @{}
foreach ($id in 'web','uiDev','sessiond') {
  $name = "PiWeb-$Sid-$id"
  $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey("SYSTEM\CurrentControlSet\Services\$name")
  if (!$key) { continue }
  try {
    # SCM can shorten the machine name to '.' for a local service account.
    $logonName = $key.GetValue('ObjectName') -replace '^\.\\', "$env:COMPUTERNAME\"
    $user = [Security.Principal.NTAccount]::new($logonName)
    if ($key.GetValue('ImagePath', $null, 'DoNotExpandEnvironmentNames') -cne (CommandLine $name $id) -or
        $user.Translate([Security.Principal.SecurityIdentifier]).Value -ne $Sid) {
      throw "Refusing to manage unrecognized Windows service: $name"
    }
    $installed[$id] = Get-Service -Name $name
  } finally { $key.Dispose() }
}
if ($Action -eq 'inspect') {
  $rows = @(foreach ($id in $installed.Keys) {
    $service = $installed[$id]
    @{ id = $id; state = $service.Status.ToString(); automatic = ($service.StartType -eq 'Automatic') }
  })
  ConvertTo-Json -Compress -InputObject $rows
  return
}
function Stop-Managed($service) {
  # A standard user cannot cancel an SCM restart already queued by a crash.
  # Require a full recovery interval plus scheduling margin in Stopped, even
  # when initially stopped. Stop a recovered instance before returning.
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $stoppedSince = $null
  while ($timer.ElapsedMilliseconds -lt 30000) {
    $service.Refresh()
    if ($service.Status -eq 'Stopped') {
      if ($installed.ContainsKey('uiDev')) { return }
      if ($null -eq $stoppedSince) { $stoppedSince = $timer.ElapsedMilliseconds }
      if ($timer.ElapsedMilliseconds - $stoppedSince -ge $recoveryDelayMs + 1000) { return }
    } else {
      $stoppedSince = $null
      if ($service.Status -notin 'StartPending','StopPending') {
        try { $service.Stop() } catch {
          # A concurrent transition can reject controls or stop the service.
          if ($_.Exception.GetBaseException().NativeErrorCode -notin 1061,1062) { throw }
        }
      }
    }
    Start-Sleep -Milliseconds 100
  }
  throw "Timed out waiting for $($service.ServiceName) to stay stopped."
}
if ($Action -eq 'uninstall') {
  if (!$fromRequest) { [PiWebRegistration]::CheckServiceAccount($account, $Credential.Password, $Sid) }
  foreach ($id in 'web','uiDev','sessiond') {
    $service = $installed[$id]
    if (!$service) { continue }
    Stop-Managed $service
    $name = $service.ServiceName
    $service.Dispose()
    Invoke-Sc delete $name | Out-Null
  }
  return
}
if ($Action -ne 'install') {
  $service = $installed[$Target]
  if (!$service) { throw "Missing PI WEB service: $Target" }
  if ($Action -eq 'requestRestart') {
    # The caller runs inside the tree being stopped. SCM owns the restart.
    $service.ExecuteCommand(128)
    return
  }
  if ($Action -ne 'start') { Stop-Managed $service }
  if ($Action -ne 'stop' -and $service.Status -ne 'Running') {
    if ($service.Status -ne 'StartPending') { $service.Start() }
    $service.WaitForStatus('Running', [TimeSpan]::FromSeconds(30))
  }
  return
}

if ($installed.Count) { throw 'PI WEB services already exist. Run pi-web uninstall before reinstalling.' }
if (!$Credential) {
  $password = Read-Host "Service logon: enter the Windows password for $account (not a PIN)" -AsSecureString
  $Credential = [PSCredential]::new($account, $password)
}
if ($Credential.UserName -ne $account -or !$Credential.Password.Length) { throw 'Expected the installing Windows user and a nonempty password.' }

# ServiceProcessInstaller grants SeServiceLogonRight if necessary. Keep the
# credential in this process only; Windows stores it for the service logon.
Add-Type -AssemblyName System.Configuration.Install, System.ServiceProcess
$logon = [System.ServiceProcess.ServiceProcessInstaller]::new()
$logon.Context = [System.Configuration.Install.InstallContext]::new()
$logon.Account = 'User'
$logon.Username = $account
# An empty (not null) value suppresses
# the installer's own credential dialog while it grants the logon right.
$logon.Password = ''
$saved = @{}
$created = @()
try {
  $logon.Install($saved)
  [PiWebRegistration]::CheckServiceAccount($account, $Credential.Password, $Sid)
  foreach ($id in 'sessiond',$WebId) {
    $name = "PiWeb-$Sid-$id"
    $command = CommandLine $name $id
    New-Service -Name $name -DisplayName "PI WEB $id ($account)" -BinaryPathName $command -Credential $Credential -StartupType Manual | Out-Null
    $created += $name
    # Do not give a programmable agent the impersonation privileges of a service.
    Invoke-Sc privs $name SeChangeNotifyPrivilege | Out-Null
    if ($WebId -eq 'web') { Invoke-Sc failure $name reset= 86400 actions= "restart/$recoveryDelayMs" | Out-Null }
    # SCM's default ACL lets other users send custom controls. Only SYSTEM and
    # Administrators get full access; the owner gets query, start, stop and custom controls.
    Invoke-Sc sdset $name "D:(A;;0xf01ff;;;SY)(A;;0xf01ff;;;BA)(A;;0x13d;;;$Sid)" | Out-Null
  }
  foreach ($name in $created) { Set-Service -Name $name -StartupType Automatic }
} catch {
  $failure = $_
  $cleanupErrors = @()
  foreach ($name in $created) {
    try { Invoke-Sc delete $name | Out-Null } catch { $cleanupErrors += "Delete ${name}: $_" }
  }
  if ($saved.ContainsKey('hadServiceLogonRight')) {
    try { $logon.Rollback($saved) } catch { $cleanupErrors += "Restore logon right for ${account}: $_" }
  }
  if ($cleanupErrors.Count) { throw "$failure`nRollback failed:`n$($cleanupErrors -join "`n")" }
  throw $failure
}
