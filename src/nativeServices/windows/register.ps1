# Windows PowerShell 5.1. Only registration and removal require elevation.
param(
  [ValidateSet('install','uninstall','inspect','start','stop','restart','requestRestart')][string]$Action,
  [string]$Sid, [string]$HostPath, [string]$PlanPath,
  [ValidateSet('web','uiDev')][string]$WebId = 'web',
  [ValidateSet('sessiond','web','uiDev')][string]$Target,
  [PSCredential]$Credential
)
$ErrorActionPreference = 'Stop'
$owner = [Security.Principal.SecurityIdentifier]::new($Sid)
$account = $owner.Translate([Security.Principal.NTAccount]).Value
$sc = "$env:SystemRoot\System32\sc.exe"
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
  if ($service.Status -ne 'Stopped') {
    if ($service.Status -ne 'StopPending') { $service.Stop() }
    $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
  }
}
if ($Action -eq 'uninstall') {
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
# Only New-Service needs the secret. An empty (not null) value suppresses
# the installer's own credential dialog while it grants the logon right.
$logon.Password = ''
$saved = @{}
$created = @()
try {
  $logon.Install($saved)
  foreach ($id in 'sessiond',$WebId) {
    $name = "PiWeb-$Sid-$id"
    $command = CommandLine $name $id
    New-Service -Name $name -DisplayName "PI WEB $id ($account)" -BinaryPathName $command -Credential $Credential -StartupType Manual | Out-Null
    $created += $name
    # Do not give a programmable agent the impersonation privileges of a service.
    Invoke-Sc privs $name SeChangeNotifyPrivilege | Out-Null
    if ($WebId -eq 'web') { Invoke-Sc failure $name reset= 86400 actions= restart/3000 | Out-Null }
    # Preserve the manager's ACL and allow just this user to query, start, stop
    # and send the application control. Never grant change-config or deletion.
    $sddl = (Invoke-Sc sdshow $name | Where-Object { $_ -match '^D:' })
    $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($sddl)
    $ace = [Security.AccessControl.CommonAce]::new('None', 'AccessAllowed', 0x13d, $owner, $false, $null)
    $descriptor.DiscretionaryAcl.InsertAce($descriptor.DiscretionaryAcl.Count, $ace)
    Invoke-Sc sdset $name ($descriptor.GetSddlForm('Access')) | Out-Null
  }
  foreach ($name in $created) { Set-Service -Name $name -StartupType Automatic }
} catch {
  $failure = $_
  foreach ($name in $created) { Invoke-Sc delete $name | Out-Null }
  if ($saved.ContainsKey('hadServiceLogonRight')) { $logon.Rollback($saved) }
  throw $failure
}
