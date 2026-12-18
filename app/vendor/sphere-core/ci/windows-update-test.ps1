<#
.SYNOPSIS
  Update aus der echten App heraus unter Windows prüfen (für die Release-Workflows der Sphere-Apps).

.DESCRIPTION
  Startet die gebaute App mit dem Test-Schalter --sphere-update-test=<datei>. Er wirkt nur zusammen mit der
  Umgebungsvariable SPHERE_UPDATE_TEST_OUT=<ergebnis.json>. Die App legt die Datei wie ein geladenes Update
  bereit, schreibt das Ergebnis und beendet sich wie bei «Jetzt neu starten». Dieses Skript prüft danach, ob das
  Update wirklich eingespielt und die App neu gestartet wurde.

  -Mode installer  -App = Setup-EXE. Installiert still (/S), legt eine Markierung in den Programmordner und spielt
                   das Setup als Update ein. Erwartet: Markierung weg, App läuft mit --updated, Status «started».
  -Mode portable   -App = portable EXE. Legt sie als alte und als neue Version in einen Ordner mit Leerzeichen.
                   Erwartet: Protokoll «Update eingespielt», versteckte Sicherung, neue EXE am Platz, App läuft mit
                   --updated, Status «done».
  -Mode ordner     -App = Ordner-ZIP. Entpackt sie in einen Ordner mit Leerzeichen, legt Daten (-Keep), eine fremde
                   Datei und eine Markierung in «resources» an. Erwartet: Protokoll «Update eingespielt», versteckte
                   Sicherung mit der Markierung, Daten und fremde Datei unverändert, App läuft mit --updated.

  Läuft mit PowerShell 7 (GitHub Actions: shell: pwsh). Bei einem Fehler: Ausnahme, Exitcode 1.

.EXAMPLE
  pwsh -File vendor/sphere-core/ci/windows-update-test.ps1 -Mode portable -App release/Zenit-x64.exe -AppId zenit -ExeName Zenit.exe
.EXAMPLE
  pwsh -File vendor/sphere-core/ci/windows-update-test.ps1 -Mode ordner -App out/release/Batzen-1.0.5-x64-Ordner.zip -AppId batzen -ExeName Batzen.exe -Keep Batzen-Daten -Version 1.0.5
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][ValidateSet('installer', 'portable', 'ordner')][string]$Mode,
  [Parameter(Mandatory = $true)][string]$App,
  [Parameter(Mandatory = $true)][ValidatePattern('^[a-z0-9][a-z0-9-]{0,39}$')][string]$AppId,
  [Parameter(Mandatory = $true)][ValidatePattern('^[^\\/:*?"<>|]+\.exe$')][string]$ExeName,
  [string]$Version = '',
  [string[]]$Keep = @(),
  [string]$WorkDir = '',
  [int]$TimeoutSec = 150,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$TestFlag = '--sphere-update-test='
$TestEnv = 'SPHERE_UPDATE_TEST_OUT'

function Fail([string]$Message) { throw "Update-Test ($Mode): $Message" }
function Step([string]$Message) { Write-Host "== $Message" }

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { Fail 'läuft nur unter Windows' }
$App = (Resolve-Path -LiteralPath $App).Path
if (-not $WorkDir) { if ($env:RUNNER_TEMP) { $WorkDir = $env:RUNNER_TEMP } else { $WorkDir = $env:TEMP } }
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
$ExeBase = [IO.Path]::GetFileNameWithoutExtension($ExeName)
$DefaultLog = Join-Path $env:TEMP "$AppId-update.log"

function Get-ProcsByPath([string]$ExePath) {
  @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq $ExePath) })
}

function Stop-App([string]$ExePath) {
  foreach ($p in (Get-ProcsByPath $ExePath)) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  Get-Process -Name $ExeBase -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
}

function Wait-Relaunch([string]$ExePath, [scriptblock]$Ready) {
  $until = (Get-Date).AddSeconds($TimeoutSec)
  $found = $null
  while ((Get-Date) -lt $until) {
    $found = Get-ProcsByPath $ExePath | Where-Object { $_.CommandLine -like '*--updated*' } | Select-Object -First 1
    if ($found -and (& $Ready)) { break }
    Start-Sleep -Seconds 1
  }
  if ($found) { Write-Host "Neu gestartet: $($found.CommandLine)" }
  return $found
}

function Invoke-UpdateTest([string]$Exe, [string]$File, [string]$Out, [int]$WaitSec) {
  Remove-Item -LiteralPath $Out -ErrorAction SilentlyContinue
  Set-Item -Path "Env:$TestEnv" -Value $Out
  try {
    $p = Start-Process -FilePath $Exe -ArgumentList "$TestFlag`"$File`"" -PassThru
  } finally {
    Remove-Item -Path "Env:$TestEnv" -ErrorAction SilentlyContinue
  }
  if (-not $p.WaitForExit($WaitSec * 1000)) {
    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    Fail "$([IO.Path]::GetFileName($Exe)) hat sich für das Update nicht beendet"
  }
  if (-not (Test-Path -LiteralPath $Out)) { Fail "Ergebnis der App fehlt ($TestFlag eingebaut?)" }
  $r = Get-Content -LiteralPath $Out -Raw | ConvertFrom-Json
  Write-Host (Get-Content -LiteralPath $Out -Raw)
  if (-not $r.ok) { Fail "App meldet: $($r.error)" }
  if ($r.mode -ne $Mode) { Fail "App hat sich als «$($r.mode)» erkannt statt als «$Mode»" }
  return $r
}

function Show-Result($R) {
  if ($R.logFile -and (Test-Path -LiteralPath $R.logFile)) { Write-Host "--- Protokoll $($R.logFile)"; Write-Host (Get-Content -LiteralPath $R.logFile -Raw) }
  if ($R.statusFile -and (Test-Path -LiteralPath $R.statusFile)) { Write-Host "--- Status $($R.statusFile)"; Write-Host (Get-Content -LiteralPath $R.statusFile -Raw) }
}

function Test-Status($R, [string[]]$States, [string[]]$Modes) {
  if (-not $R.statusFile -or -not (Test-Path -LiteralPath $R.statusFile)) {
    Write-Host 'Status wurde von der neu gestarteten App bereits ausgewertet'
    return
  }
  $st = Get-Content -LiteralPath $R.statusFile -Raw | ConvertFrom-Json
  if ($States -notcontains $st.state) { Fail "Status «$($st.state)» ($($st.error))" }
  if ($Modes -notcontains $st.mode) { Fail "Status-Art «$($st.mode)»" }
  if ($st.to -ne $R.version) { Fail "Status-Version «$($st.to)» statt «$($R.version)»" }
}

function Test-Hidden([string]$Path) {
  return [bool]((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::Hidden)
}

# Versionen so vergleichen, wie Windows sie anzeigt: electron-builder schreibt «1.2.3.0» in ProductVersion, Apps mit
# eigenem afterPack (z. B. Zenit) «1.2.3» – beides ist 1.2.3. Fehlende Teile zählen als 0.
function ConvertTo-Version4([string]$Text) {
  $parts = @(([string]$Text) -split '[^0-9]+' | Where-Object { $_ -ne '' } | Select-Object -First 4 | ForEach-Object { [int]$_ })
  while ($parts.Count -lt 4) { $parts += 0 }
  return ($parts -join '.')
}

function Test-Version([string]$Exe) {
  if (-not $Version) { return }
  $actual = (Get-Item -LiteralPath $Exe).VersionInfo.ProductVersion
  if ((ConvertTo-Version4 $actual) -ne (ConvertTo-Version4 $Version)) { Fail "Version $actual statt $Version" }
}

$stopPath = $null
try {
  if ($Mode -eq 'installer') {
    Step 'Still installieren (pro Benutzer, ohne Adminrechte)'
    $p = Start-Process -FilePath $App -ArgumentList '/S' -Wait -PassThru
    if ($p.ExitCode -ne 0) { Fail "Installer Exit $($p.ExitCode)" }
    Start-Sleep -Seconds 3
    $exe = Get-ChildItem -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs') -Recurse -Filter $ExeName -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $exe) { Fail "Installierte $ExeName nicht gefunden" }
    $exePath = $exe.FullName
    $stopPath = $exePath
    $dir = $exe.DirectoryName
    Write-Host "Installiert in $dir"
    $uninst = Get-ChildItem -LiteralPath $dir -Filter 'Uninstall *.exe' -File | Select-Object -First 1
    if (-not $uninst) { Fail 'Deinstaller fehlt – die App erkennt sich sonst nicht als installiert' }
    Test-Version $exePath
    Stop-App $exePath

    Step 'Update aus der installierten App heraus einspielen'
    $marker = Join-Path $dir 'update-test-marker.txt'
    Set-Content -LiteralPath $marker -Value 'vor dem Update'
    $setupCopy = Join-Path $env:TEMP "$AppId-update-test-setup.exe"
    Copy-Item -LiteralPath $App -Destination $setupCopy -Force
    $r = Invoke-UpdateTest $exePath $setupCopy (Join-Path $WorkDir "$AppId-update-test-installer.json") 90
    # Update-Kern 1.2.0: Solange das Setup läuft, ist seine Datei gesperrt – daran erkennt eine zu früh wieder
    # geöffnete App «wird gerade aktualisiert» (installInProgress) statt fälschlich «ging nicht» zu melden.
    if ($r.statusFile -and (Test-Path -LiteralPath $r.statusFile)) {
      $st0 = Get-Content -LiteralPath $r.statusFile -Raw | ConvertFrom-Json
      if ($st0.state -eq 'started' -and $st0.file) {
        $gesperrt = $false
        try { $fs = [IO.File]::Open([string]$st0.file, 'Open', 'ReadWrite', 'ReadWrite'); $fs.Close() } catch { $gesperrt = $true }
        if ($gesperrt) { Write-Host 'OK: Setup-Datei gesperrt, solange das Setup läuft' }
        else { Write-Host '::warning::Setup-Datei war schon frei (Setup bereits fertig?) – Sperre nicht geprüft' }
      }
    }
    $re = Wait-Relaunch $exePath { -not (Test-Path -LiteralPath $marker) }
    Show-Result $r
    if (Test-Path -LiteralPath $marker) { Fail 'Setup hat nicht neu installiert (Markierung im Programmordner ist noch da)' }
    if (-not (Test-Path -LiteralPath $exePath)) { Fail "Nach dem Update fehlt $ExeName" }
    Test-Version $exePath
    if (-not $re) { Fail 'App wurde nach dem Update nicht mit --updated neu gestartet' }
    Test-Status $r @('started', 'done') @('installer', 'installed')
    Stop-App $exePath

    if ($Uninstall) {
      Step 'Still deinstallieren'
      Start-Process -FilePath $uninst.FullName -ArgumentList '/S' -Wait | Out-Null
      for ($i = 0; $i -lt 60 -and (Test-Path -LiteralPath $exePath); $i++) { Start-Sleep -Seconds 1 }
      if (Test-Path -LiteralPath $exePath) { Fail "Deinstallation hat $ExeName nicht entfernt" }
    }
  }
  elseif ($Mode -eq 'portable') {
    Step 'Portable EXE als alte und neue Version in einen Ordner mit Leerzeichen legen'
    $pdir = Join-Path $WorkDir "$AppId portabel test"
    Remove-Item -LiteralPath $pdir -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $pdir | Out-Null
    $target = Join-Path $pdir $ExeName
    $stopPath = $target
    $neu = Join-Path $pdir ".$AppId-update-test.exe"
    Copy-Item -LiteralPath $App -Destination $target
    Copy-Item -LiteralPath $App -Destination $neu
    Remove-Item -LiteralPath $DefaultLog -ErrorAction SilentlyContinue

    Step 'Update aus der portablen App heraus einspielen (Helfer, Tausch, Neustart)'
    $r = Invoke-UpdateTest $target $neu (Join-Path $WorkDir "$AppId-update-test-portable.json") 120
    $backup = Join-Path $pdir ".$ExeBase.vorherige-version.exe"
    $re = Wait-Relaunch $target { (Test-Path -LiteralPath $backup) -and -not (Test-Path -LiteralPath $neu) }
    Show-Result $r
    $log = ''
    if (Test-Path -LiteralPath $r.logFile) { $log = Get-Content -LiteralPath $r.logFile -Raw }
    if ($log -notmatch 'Update eingespielt') { Fail 'Der Helfer meldet kein eingespieltes Update' }
    if (-not (Test-Path -LiteralPath $backup)) { Fail 'Keine Sicherung der alten EXE' }
    if (-not (Test-Hidden $backup)) { Fail 'Sicherung ist nicht versteckt' }
    if (Test-Path -LiteralPath $neu) { Fail 'Neue EXE wurde nicht an ihren Platz gelegt' }
    if (-not (Test-Path -LiteralPath $target)) { Fail "$ExeName fehlt nach dem Update" }
    if ((Get-FileHash -LiteralPath $target).Hash -ne (Get-FileHash -LiteralPath $App).Hash) { Fail 'Am Platz liegt nicht die neue EXE' }
    if (-not $re) { Fail 'App wurde nach dem Update nicht mit --updated neu gestartet' }
    Test-Status $r @('done') @('portable')
    Stop-App $target
  }
  else {
    Step 'Ordner-Version in einen Ordner mit Leerzeichen entpacken, Daten und Markierungen anlegen'
    $root = Join-Path $WorkDir "$AppId ordner test"
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $root | Out-Null
    $unz = Join-Path $root 'Programm Ordner'
    Expand-Archive -LiteralPath $App -DestinationPath $unz
    $dir = $null
    if (Test-Path -LiteralPath (Join-Path $unz $ExeName)) { $dir = $unz }
    else {
      $subs = @(Get-ChildItem -LiteralPath $unz -Directory)
      if ($subs.Count -eq 1 -and (Test-Path -LiteralPath (Join-Path $subs[0].FullName $ExeName))) { $dir = $subs[0].FullName }
    }
    if (-not $dir) { Fail "$ExeName nicht im Archiv gefunden" }
    $exePath = Join-Path $dir $ExeName
    $stopPath = $exePath
    foreach ($k in $Keep) {
      New-Item -ItemType Directory -Force -Path (Join-Path $dir $k) | Out-Null
      Set-Content -LiteralPath (Join-Path (Join-Path $dir $k) 'update-test-daten.txt') -Value 'meine Daten'
    }
    $fremd = Join-Path $dir 'update-test-fremd.txt'
    Set-Content -LiteralPath $fremd -Value 'fremde Datei'
    $res = Join-Path $dir 'resources'
    if (-not (Test-Path -LiteralPath $res)) { Fail 'Ordner «resources» fehlt in der Ordner-Version' }
    $marker = Join-Path $res 'update-test-marker.txt'
    Set-Content -LiteralPath $marker -Value 'vor dem Update'
    $zip = Join-Path $root 'update-test.zip'
    Copy-Item -LiteralPath $App -Destination $zip
    Remove-Item -LiteralPath $DefaultLog -ErrorAction SilentlyContinue

    Step 'Update aus der Ordner-Version heraus einspielen (neue Version als Helfer, Tausch, Neustart)'
    $r = Invoke-UpdateTest $exePath $zip (Join-Path $WorkDir "$AppId-update-test-ordner.json") 180
    $backup = Join-Path $dir ".$ExeBase.vorherige-version"
    $work = Join-Path $dir ".$ExeBase.neue-version"
    $re = Wait-Relaunch $exePath { (Test-Path -LiteralPath $backup) -and -not (Test-Path -LiteralPath $work) }
    Show-Result $r
    $log = ''
    if (Test-Path -LiteralPath $r.logFile) { $log = Get-Content -LiteralPath $r.logFile -Raw }
    if ($log -notmatch 'Update eingespielt') { Fail 'Der Helfer meldet kein eingespieltes Update' }
    if (-not (Test-Path -LiteralPath $backup)) { Fail 'Keine Sicherung der alten Version' }
    if (-not (Test-Hidden $backup)) { Fail 'Sicherung ist nicht versteckt' }
    if (Test-Path -LiteralPath $work) { Fail 'Arbeitsordner wurde nicht aufgeräumt' }
    if (-not (Test-Path -LiteralPath $exePath)) { Fail "$ExeName fehlt nach dem Update" }
    if (Test-Path -LiteralPath $marker) { Fail '«resources» wurde nicht ersetzt (Markierung ist noch da)' }
    if (-not (Test-Path -LiteralPath (Join-Path (Join-Path $backup 'resources') 'update-test-marker.txt'))) { Fail 'Alte Version fehlt in der Sicherung' }
    foreach ($k in $Keep) {
      $f = Join-Path (Join-Path $dir $k) 'update-test-daten.txt'
      if (-not (Test-Path -LiteralPath $f) -or (Get-Content -LiteralPath $f -Raw).Trim() -ne 'meine Daten') { Fail "Daten in «$k» verändert!" }
    }
    if ((Get-Content -LiteralPath $fremd -Raw).Trim() -ne 'fremde Datei') { Fail 'Fremde Datei im Programmordner verändert' }
    Test-Version $exePath
    if (-not $re) { Fail 'App wurde nach dem Update nicht mit --updated neu gestartet' }
    Test-Status $r @('done') @('ordner')
    Stop-App $exePath
  }
  Write-Host "Update-Test ($Mode): eingespielt und neu gestartet – alles in Ordnung"
}
finally {
  if ($stopPath) { Stop-App $stopPath }
}
exit 0
