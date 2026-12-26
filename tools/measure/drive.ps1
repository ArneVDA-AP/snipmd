<#
.SYNOPSIS
  Shared by the scripts that drive the real SnipMD on Windows (retest.ps1, owner-rows.ps1): starts and
  stops the app on its own data folder, sends keys, reads the disk and session.json, and writes the
  verdict of each block. Dot-sourced, not run: the caller has $Exe and $Out as parameters and sets
  $Suite, the first part of every result file's name.
#>
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class RWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern uint GetLongPathName(string s, StringBuilder l, uint n);
  public static uint FgPid() { uint p; GetWindowThreadProcessId(GetForegroundWindow(), out p); return p; }
  public static string Long(string s) { var b = new StringBuilder(1024); return GetLongPathName(s, b, 1024) > 0 ? b.ToString() : s; }
}
'@
[void][RWin]::SetProcessDPIAware()

if (-not (Test-Path $Exe)) { throw "No SnipMD exe at $Exe" }
$Exe = (Resolve-Path $Exe).Path
if (Get-Process snip-md -ErrorAction SilentlyContinue) { throw 'Close SnipMD first: a running instance would take the launches.' }
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out = (Resolve-Path $Out).Path
$report = Join-Path $Out "$Suite.txt"
$snapDir = Join-Path $Out "$Suite-session"
# Results of an earlier run in the same folder must not sit next to this run's verdicts.
Remove-Item -Recurse -Force $report, $snapDir, (Join-Path $Out "$Suite-*.png") -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $snapDir | Out-Null

# One spelling of every path (the long one, not RUNNER~1): the app compares paths as strings.
$tmp = [RWin]::Long([IO.Path]::GetTempPath().TrimEnd('\'))
$root = Join-Path $tmp ("snipmd-$Suite-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$data = Join-Path $root 'data'
$notes = Join-Path $root 'notes'
New-Item -ItemType Directory -Path $data, $notes | Out-Null
$sessionFile = Join-Path $data 'session.json'
$perfLog = Join-Path $data 'perf.log'
$shell = New-Object -ComObject WScript.Shell
# Extra environment variables for every SnipMD this script starts.
$script:appEnv = @{}

function Say([string]$line) {
  Write-Host $line
  $line | Out-File -FilePath $report -Append -Encoding Unicode
}

# ---- the app ----
$script:app = $null
$script:hwnd = [IntPtr]::Zero
# Every snip-md this script started. Cleanup stops only these, never an instance someone else started.
$script:started = New-Object System.Collections.Generic.List[int]

function Foreign { @(Get-Process snip-md -ErrorAction SilentlyContinue | Where-Object { -not $script:started.Contains($_.Id) }) }

# A launch next to an instance the script did not start would be forwarded to it (single instance).
function Start-Snip([string[]]$files) {
  if ((Foreign).Count -gt 0) { throw 'a SnipMD this script did not start is running; nothing was launched' }
  $p = [System.Diagnostics.Process]::Start((New-Psi $files))
  $script:started.Add($p.Id)
  return $p
}

function Ready-Count { if (Test-Path $perfLog) { @(Get-Content $perfLog | Where-Object { $_ -like "ready`t*" }).Count } else { 0 } }

function New-Psi([string[]]$files) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo $Exe
  $psi.Arguments = ($files | ForEach-Object { '"' + $_ + '"' }) -join ' '
  $psi.UseShellExecute = $false
  $psi.EnvironmentVariables['SNIPMD_TRACE'] = '1'
  $psi.EnvironmentVariables['SNIPMD_DATA_DIR'] = $data
  foreach ($k in $script:appEnv.Keys) { $psi.EnvironmentVariables[$k] = $script:appEnv[$k] }
  return $psi
}

function Start-App {
  $before = Ready-Count
  $script:app = Start-Snip @()
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ((Ready-Count) -le $before) {
    if ($sw.ElapsedMilliseconds -gt 30000) { throw 'SnipMD did not report ready within 30 s' }
    Start-Sleep -Milliseconds 50
  }
  while ($script:app.MainWindowHandle -eq [IntPtr]::Zero) {
    if ($sw.ElapsedMilliseconds -gt 35000) { throw 'SnipMD has no window' }
    Start-Sleep -Milliseconds 50; $script:app.Refresh()
  }
  $script:hwnd = $script:app.MainWindowHandle
  Start-Sleep -Milliseconds 700
}

function Stop-App {
  if (-not $script:app -or $script:app.HasExited) { return 'not running' }
  $null = $script:app.CloseMainWindow()
  if ($script:app.WaitForExit(10000)) { return 'closed' }
  $script:app.Kill(); return 'killed after 10 s'
}

function Focus-Snip {
  for ($i = 0; $i -lt 20; $i++) {
    [void][RWin]::SetForegroundWindow($script:hwnd)
    $null = $shell.AppActivate($script:app.Id)
    Start-Sleep -Milliseconds 150
    if ([RWin]::FgPid() -eq $script:app.Id) { return }
  }
  throw 'SKIP: SnipMD did not get the foreground; no keys were sent'
}

function Keys([string]$keys, [int]$after = 250) {
  Focus-Snip
  $shell.SendKeys($keys)
  Start-Sleep -Milliseconds $after
}

# Text typed as text: SendKeys' own characters are escaped.
function Type-Text([string]$text) { Keys ([regex]::Replace($text, '[+^%~(){}\[\]]', '{$0}')) 400 }

# Window blur and focus: minimize and restore. The page writes dirty notes and the session on blur.
function Blur-Snip {
  [void][RWin]::ShowWindow($script:hwnd, 6)
  Start-Sleep -Milliseconds 900
  [void][RWin]::ShowWindow($script:hwnd, 9)
  Start-Sleep -Milliseconds 300
  Focus-Snip
  Start-Sleep -Milliseconds 900
}

function Shot([string]$name) {
  try {
    $r = New-Object RWin+RECT
    [void][RWin]::GetWindowRect($script:hwnd, [ref]$r)
    $w = $r.R - $r.L; $h = $r.B - $r.T
    if ($w -le 0 -or $h -le 0) { return }
    $img = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($img)
    $g.CopyFromScreen($r.L, $r.T, 0, 0, $img.Size)
    $g.Dispose()
    $img.Save((Join-Path $Out "$Suite-$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $img.Dispose()
  } catch { Write-Host "no shot for ${name}: $_" }
}

# ---- disk and session ----
function Norm([string]$p) { if ($p) { $p.Replace('\', '/').TrimEnd('/') } else { '' } }
function Same([string]$a, [string]$b) { $a -and $b -and ((Norm $a) -eq (Norm $b)) } # -eq ignores case, as Windows does

# A file read so that the app can replace it meanwhile: a plain read would make its write fail.
function Read-Shared([string]$path) {
  $f = New-Object IO.FileStream $path, 'Open', 'Read', 'ReadWrite, Delete'
  try { return (New-Object IO.StreamReader $f).ReadToEnd() } finally { $f.Dispose() }
}
function Read-Session {
  for ($i = 0; $i -lt 5; $i++) {
    try { return (Read-Shared $sessionFile | ConvertFrom-Json) } catch { Start-Sleep -Milliseconds 60 }
  }
  return $null
}
# Always an array (the comma keeps it one): in Windows PowerShell 5.1 a lone object has no .Count.
function OpenAt($s, [string]$path) { , @(@($s.tabs) | Where-Object { Same $_.filePath $path }) }
function ClosedAt($s, [string]$path) { , @(@($s.closedTabs) | Where-Object { Same $_.tab.filePath $path }) }
function Titled($s, [string]$title) { , @(@($s.tabs) | Where-Object { $_.title -eq $title }) }

# Polls session.json until $cond holds; the session or $null after the timeout.
function Wait-Session([scriptblock]$cond, [int]$timeoutMs = 6000) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  do {
    $s = Read-Session
    if ($s -and (& $cond $s)) { return $s }
    Start-Sleep -Milliseconds 100
  } while ($sw.ElapsedMilliseconds -lt $timeoutMs)
  return $null
}

function Read-Note([string]$path) {
  for ($i = 0; $i -lt 5; $i++) {
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    try { return Read-Shared $path } catch { Start-Sleep -Milliseconds 60 }
  }
  return $null
}
function Show([string]$text) {
  if ($null -eq $text) { return '(no file)' }
  $t = $text.Replace("`r", '\r').Replace("`n", '\n')
  if ($t.Length -gt 100) { $t = $t.Substring(0, 100) + '...' }
  return '"' + $t + '"'
}
function Note-Path([string]$name) { Join-Path $notes $name }

# ---- blocks ----
$script:ev = $null
$script:bad = $false
$passed = @{}
$verdicts = New-Object System.Collections.Generic.List[string]

function Note([string]$s) { $script:ev.Add($s) }
function Expect($ok, [string]$what) {
  if (-not $ok) { $script:bad = $true }
  if ($ok) { Note "[ok] $what" } else { Note "[x]  $what" }
}
function Note-File([string]$label, [string]$path) {
  $t = Read-Note $path
  $size = if ($null -eq $t) { '-' } else { (Get-Item -LiteralPath $path).Length }
  Note ("{0}: {1} bytes {2}" -f $label, $size, (Show $t))
}

function Block([string]$id, [string]$title, [string[]]$needs, [scriptblock]$body) {
  $script:ev = New-Object System.Collections.Generic.List[string]
  $script:bad = $false
  $verdict = 'OK'
  $missing = @($needs | Where-Object { $_ -and -not $passed[$_] })
  if ($missing.Count -gt 0) {
    $verdict = 'SKIPPED'; Note ("needs {0}, which was not OK" -f ($missing -join ', '))
  } else {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    try {
      if (-not $script:app -or $script:app.HasExited) { Note 'app was not running; started it'; Start-App }
      & $body
      if ($script:bad) { $verdict = 'FOUT' }
    } catch {
      $msg = "$($_.Exception.Message)"
      if ($msg.StartsWith('SKIP: ')) { $verdict = 'SKIPPED'; Note $msg.Substring(6) }
      else { $verdict = 'FOUT'; Note "error: $msg" }
    }
    Note ("took {0:N1} s" -f $sw.Elapsed.TotalSeconds)
    if ($verdict -ne 'OK') { Shot ($id -replace '[^A-Za-z0-9-]', '-') }
    # A hung app would take every later block with it: kill it, the next block starts it again.
    if ($script:app -and -not $script:app.HasExited) {
      $script:app.Refresh()
      if (-not $script:app.Responding) { $script:app.Kill(); Note 'app stopped responding; killed it' }
    }
  }
  if (Test-Path $sessionFile) { Copy-Item $sessionFile (Join-Path $snapDir (($id -replace '[^A-Za-z0-9-]', '-') + '.json')) -Force }
  if ($verdict -eq 'OK') { $passed[$id] = $true }
  $verdicts.Add($verdict)
  Say ("{0,-8} {1} {2}" -f $verdict, $id, $title)
  foreach ($e in $script:ev) { Say "         $e" }
}

# The tab with this file becomes the active one, through Ctrl+<its place in the strip>.
function Select-Tab([string]$path) {
  $s = Read-Session
  $tabs = @($s.tabs)
  for ($i = 0; $i -lt $tabs.Count; $i++) {
    if (Same $tabs[$i].filePath $path) {
      if ($s.activeTabId -eq $tabs[$i].id) { return }
      if ($i -ge 9) { throw "tab $path is past Ctrl+9" }
      Keys ('^' + ($i + 1))
      $id = $tabs[$i].id
      if (-not (Wait-Session { param($x) $x.activeTabId -eq $id } 3000)) { throw "could not make $path the active tab" }
      return
    }
  }
  throw "no open tab for $path"
}

function Session-Time { (Get-Item -LiteralPath $sessionFile).LastWriteTimeUtc }

$seedId = 'seed-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
# Written as text: a tabs list of one must stay a list (the page ignores a session without tabs).
$seed = '{"version":3,"activeTabId":"ID","lastFolder":FOLDER,"tabs":[{"id":"ID","title":"Untitled-1","filePath":null,"content":"","dirty":false,"mode":"edit","cursor":0,"scrollTop":0,"disk":null,"format":null}],"closedTabs":[],"settings":{}}'
[IO.File]::WriteAllText($sessionFile, $seed.Replace('ID', $seedId).Replace('FOLDER', ($notes | ConvertTo-Json)))
$scriptStart = Get-Date

function Say-Head([string]$title) {
  Say "$title $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
  Say "exe: $Exe ($((Get-Item $Exe).VersionInfo.ProductVersion))"
  Say "data: $data"
  Say "notes: $notes"
  Say "seeded session.json: one empty untitled tab ($seedId), lastFolder = the notes folder"
}

# The first start. If the app did not take the seed, its first saves would go into Documents\Notes:
# its own rewrite of session.json with the seed shows it took it.
function Start-Seeded {
  $seeded = Session-Time
  Start-App
  $taken = Wait-Session { param($x) (Session-Time) -gt $seeded -and @(@($x.tabs) | Where-Object { $_.id -eq $seedId }).Count -eq 1 -and (Same $x.lastFolder $notes) } 8000
  if (-not $taken) {
    Say 'FOUT     setup: the app did not rewrite session.json with the seeded tab and lastFolder; no block ran'
    $verdicts.Add('FOUT')
    throw 'seeded session not taken'
  }
}

# For the caller's finally: no SnipMD of this script survives a stop, or the caller of the script
# waits on the output pipe that process holds.
function Clean-Up {
  $how = Stop-App
  Write-Host "final close: $how"
  # Only what this script started (its name and start time guard against a reused process id).
  foreach ($id in $script:started) {
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -eq 'snip-md' -and $p.StartTime -ge $scriptStart) { $p.Kill() }
  }
  foreach ($p in (Foreign)) { Say "left running: snip-md $($p.Id), which this script did not start" }
  Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue
}

# The last line of the result file; returns the exit code.
function Sum-Up {
  $fout = @($verdicts | Where-Object { $_ -eq 'FOUT' }).Count
  $ok = @($verdicts | Where-Object { $_ -eq 'OK' }).Count
  $skipped = @($verdicts | Where-Object { $_ -eq 'SKIPPED' }).Count
  Say ''
  Say "${Suite}: $ok OK, $fout FOUT, $skipped SKIPPED"
  return [int]($fout -gt 0)
}
