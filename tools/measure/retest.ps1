<#
.SYNOPSIS
  Drives the real SnipMD through the saving, Save again, one-tab-per-note and closed-tab scenarios
  of the Windows test plan, and judges each one by what is on disk and in session.json.

.DESCRIPTION
  The app gets its own data folder (SNIPMD_DATA_DIR) and notes folder under %TEMP%, with a seeded
  session.json: one empty untitled tab and lastFolder set to that notes folder, so the first-save bar
  proposes it. Keys are only sent while SnipMD has the foreground. Nothing is read from the window:
  bar texts, dialogs and the look are not judged. Each block writes OK, FOUT or SKIPPED with its
  evidence to <Out>\retest.txt (UTF-16, like the other result files) and copies session.json to
  <Out>\retest-session\; a block that is not OK also gets a window shot in <Out>. The script exits 1
  when any block is FOUT. SnipMD must not be running (single instance would forward to it).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\measure\retest.ps1 -Exe src-tauri\target\release\snip-md.exe -Out results\windows-ci
#>
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
$Suite = 'retest'
# The shared helpers, and the app on its own seeded data folder.
. (Join-Path $PSScriptRoot 'drive.ps1')
New-Item -ItemType Directory -Path (Join-Path $notes 'sub') | Out-Null

# A new tab with $text, saved through the first-save bar under $name (the proposed name when empty).
function New-SavedNote([string]$text, [string]$name) {
  Keys '^t' 500
  Type-Text $text
  Keys '^s' 900
  if ($name) { Keys '^a' 150; Type-Text $name; Start-Sleep -Milliseconds 600 }
  Keys '{ENTER}' 300
}

# Saves a new note (typed name $name, or the proposed one when empty) and waits for its tab on $file;
# retries Enter once when the bar had not enabled Save yet. The session or $null.
function Save-Note([string]$text, [string]$name, [string]$file = $name) {
  New-SavedNote $text $name
  $path = Note-Path $file
  $s = Wait-Session { param($x) (OpenAt $x $path).Count -ge 1 } 5000
  if (-not $s) { Keys '{ENTER}' 300; $s = Wait-Session { param($x) (OpenAt $x $path).Count -ge 1 } 5000 }
  return $s
}

# Deletes a note and waits until its tab turns dirty: the gone bar was raised (it marks the tab dirty).
function Remove-AndWaitGone([string]$path) {
  Remove-Item -LiteralPath $path
  Focus-Snip # the watcher only checks while the window has focus
  return Wait-Session { param($x) $t = OpenAt $x $path; $t.Count -eq 1 -and $t[0].dirty -eq $true } 8000
}

function Ms-Of([string]$path) { ([DateTimeOffset](Get-Item -LiteralPath $path).LastWriteTimeUtc).ToUnixTimeMilliseconds() }

Say-Head 'SnipMD retest'
Say 'S4b, S5b and O2 are additions to the test plan, not rows of it.'
Say ''

$hertest = Note-Path 'hertest-een.md'
$u1 = Note-Path 'u1.md'; $u2 = Note-Path 'u2.md'; $u3 = Note-Path 'u3.md'; $u4 = Note-Path 'u4.md'
$w1 = Note-Path 'w1.md'

try {
  Start-Seeded

  Block 'S1' 'first save through the bar' @() {
    $s = Save-Note '# Hertest een' '' 'hertest-een.md'
    $t = Read-Note $hertest
    Note-File 'hertest-een.md' $hertest
    Expect ($null -ne $t -and $t.Contains('# Hertest een')) 'hertest-een.md is in the notes folder with the heading'
    $tab = if ($s) { (OpenAt $s $hertest)[0] } else { $null }
    Expect ($tab -and $tab.title -eq 'hertest-een.md' -and $tab.dirty -eq $false) "session: a clean tab titled hertest-een.md on that file (title: $($tab.title))"
  }

  Block 'S2' 'autosave' @('S1') {
    Select-Tab $hertest
    Keys '^{END}' 150; Keys '{ENTER}' 150; Type-Text 'Autosave regel'
    Start-Sleep -Milliseconds 2500
    $t = Read-Note $hertest
    Note-File 'hertest-een.md after 2.5 s' $hertest
    Expect ($null -ne $t -and $t.Contains('Autosave regel')) 'the file holds the typed line'
    # The session must have been written after that save: the tab's stamp is the file's size and mtime now.
    $s = Wait-Session { param($x) $a = OpenAt $x $hertest; $a.Count -eq 1 -and $a[0].dirty -eq $false -and $a[0].disk -and
      [long]$a[0].disk.size -eq (Get-Item -LiteralPath $hertest).Length -and [Math]::Abs([double]$a[0].disk.mtimeMs - (Ms-Of $hertest)) -le 1 } 3000
    $d = (OpenAt (Read-Session) $hertest)[0].disk
    Note ("session stamp: size {0}, mtimeMs {1}; file: size {2}, mtimeMs {3}" -f $d.size, $d.mtimeMs, (Get-Item -LiteralPath $hertest).Length, (Ms-Of $hertest))
    Expect ($null -ne $s) 'session rewritten after the autosave: the tab is clean with the stamp of the new file'
  }

  Block 'G1-G2' 'closed tab comes back' @('S1') {
    $s0 = Read-Session
    $tabs0 = @($s0.tabs).Count; $closed0 = @($s0.closedTabs).Count
    Select-Tab $hertest
    Keys '^w' 300
    $s1 = Wait-Session { param($x) (ClosedAt $x $hertest).Count -eq 1 -and (OpenAt $x $hertest).Count -eq 0 } 4000
    if ($s1) { Note ("after Ctrl+W: tabs {0} -> {1}, closedTabs {2} -> {3}" -f $tabs0, @($s1.tabs).Count, $closed0, @($s1.closedTabs).Count) }
    Expect ($s1 -and @($s1.closedTabs).Count -eq $closed0 + 1 -and @($s1.tabs).Count -eq $tabs0 - 1) 'Ctrl+W: closedTabs grows by one with hertest-een.md, tabs shrinks by one'
    $cursor = if ($s1) { (ClosedAt $s1 $hertest)[0].tab.cursor } else { $null }
    Keys '^+t' 300
    $s2 = Wait-Session { param($x) (OpenAt $x $hertest).Count -eq 1 -and (ClosedAt $x $hertest).Count -eq 0 } 4000
    if ($s2) { Note ("after Ctrl+Shift+T: tabs {0}, closedTabs {1}" -f @($s2.tabs).Count, @($s2.closedTabs).Count) }
    Expect ($s2 -and @($s2.closedTabs).Count -eq $closed0 -and @($s2.tabs).Count -eq $tabs0) 'Ctrl+Shift+T: the tab is back on the same filePath, both counts as before'
    $back = if ($s2) { (OpenAt $s2 $hertest)[0].cursor } else { $null }
    Expect ($cursor -gt 0 -and $back -eq $cursor) "the cursor is where it was: $cursor at the close, $back after the restore"
  }

  Block 'S4b' '(addition, not a plan row) Save again writes a gone note back' @() {
    $s = Save-Note 'twee' 'u2.md'
    Note-File 'u2.md after the save' $u2
    if (-not $s -or $null -eq (Read-Note $u2)) { throw 'could not create u2.md through the bar' }
    $g = Remove-AndWaitGone $u2
    Expect ($null -ne $g) 'after deleting u2.md the tab turned dirty (the gone bar was raised)'
    if (-not $g) { return }
    # The gone bar is the newest top bar; F6 focuses its only button, Save again.
    Keys '{F6}' 400; Keys '{ENTER}' 300
    $s2 = Wait-Session { param($x) $a = OpenAt $x $u2; $a.Count -eq 1 -and $a[0].dirty -eq $false } 5000
    $t = Read-Note $u2
    Note-File 'u2.md after F6, Enter' $u2
    Expect ($null -ne $t -and $t.Contains('twee')) 'u2.md is back with the tab''s text'
    Expect ($null -ne $s2) 'session: the u2.md tab is clean'
  }

  Block 'S4' 'a deleted note raises the gone state' @() {
    $s = Save-Note 'oud' 'u1.md'
    Note-File 'u1.md after the save' $u1
    if (-not $s -or $null -eq (Read-Note $u1)) { throw 'could not create u1.md through the bar' }
    $g = Remove-AndWaitGone $u1
    Expect ($null -ne $g) 'session: the u1.md tab turned dirty (the gone bar was raised)'
    $content = if ($g) { (OpenAt $g $u1)[0].content } else { $null }
    Expect ($content -eq 'oud') "the tab keeps its text: $(Show $content)"
    # The tab is in conflict now: neither the watch, autosave nor the blur flush may write it back.
    Start-Sleep -Milliseconds 2500
    Blur-Snip
    Expect (-not (Test-Path -LiteralPath $u1)) 'u1.md is still gone 2.5 s and a blur later: the app did not recreate it'
  }

  Block 'S5/S5b' 'a new tab cannot be saved onto the path of an open tab (S5b is an addition)' @('S4') {
    New-SavedNote 'nieuw-s5' 'u1.md'
    Start-Sleep -Milliseconds 1500
    # While the bar is open, typing goes into its name field; once Enter closed it, back into the note.
    # So ' na' in the note's text proves the save was tried (and, with no filePath, refused).
    Type-Text ' na'
    Blur-Snip
    $s = Wait-Session { param($x) @(@($x.tabs) | Where-Object { "$($_.content)".Contains('nieuw-s5 na') }).Count -ge 1 } 4000
    Expect ($null -ne $s) 'the bar closed on Enter: typing after it went back into the note (text "nieuw-s5 na")'
    if (-not $s) { $s = Read-Session }
    Note-File 'u1.md' $u1
    Expect (-not (Test-Path -LiteralPath $u1)) 'no u1.md appeared on disk'
    $new = @(@($s.tabs) | Where-Object { "$($_.content)".Contains('nieuw-s5') })[0]
    Expect ($new -and $null -eq $new.filePath -and $new.title -like 'Untitled-*') "session after a blur: the new tab is still untitled with its text (title: $($new.title), filePath: $($new.filePath))"
    Expect ($s -and (OpenAt $s $u1).Count -eq 1) 'session: still exactly one tab on u1.md'
    # Closing the refused tab also removes its error bar, so u1.md's gone bar is the newest again (S6).
    if ($new) {
      Keys '^w' 300
      $null = Wait-Session { param($x) @(@($x.tabs) | Where-Object { $_.id -eq $new.id }).Count -eq 0 } 3000
    }
  }

  Block 'S6' 'Save again does not overwrite a newer file' @('S4', 'S5/S5b') {
    [IO.File]::WriteAllText($u1, "van buiten`r`n")
    $stamp = (Get-Item -LiteralPath $u1).LastWriteTimeUtc
    Note "wrote u1.md from outside: $(Show (Read-Note $u1))"
    Keys '{F6}' 400; Keys '{ENTER}' 300 # Save again on the gone bar
    Start-Sleep -Milliseconds 2500
    Blur-Snip
    Note-File 'u1.md after Save again and a blur' $u1
    $t = Read-Note $u1
    Expect ($t -eq "van buiten`r`n" -and (Get-Item -LiteralPath $u1).LastWriteTimeUtc -eq $stamp) 'u1.md keeps the outside content, unwritten'
    $s = Read-Session
    $tab = (OpenAt $s $u1)[0]
    Expect ($tab -and $tab.dirty -eq $true -and "$($tab.content)".Contains('oud')) 'session: the u1.md tab is still dirty with its own text'
    # The refused write raises the changed bar (only Save again can raise it now: the watch skips a tab
    # in conflict). Its first button, Open disk version, opens the file in a read tab: proof it was pressed.
    Keys '{F6}' 400; Keys '{ENTER}' 300
    $d = Wait-Session { param($x) (Titled $x 'u1.md (disk)').Count -ge 1 } 4000
    $copy = if ($d) { (Titled $d 'u1.md (disk)')[0] } else { $null }
    Expect ($copy -and "$($copy.content)".Contains('van buiten')) "the changed bar was up: Open disk version opened 'u1.md (disk)' with $(if ($copy) { Show $copy.content } else { 'nothing' })"
  }

  Block 'G3-G5' 'closed tab with unwritten edits, then a new note on its path, then restore' @() {
    $s = Save-Note 'drie' 'u3.md'
    if (-not $s -or $null -eq (Read-Note $u3)) { throw 'could not create u3.md through the bar' }
    $g = Remove-AndWaitGone $u3
    if (-not $g) { throw 'u3.md tab did not turn dirty after the delete' }
    Select-Tab $u3
    Keys '^{END}' 150; Type-Text ' nog oud'
    $null = Wait-Session { param($x) $a = OpenAt $x $u3; $a.Count -eq 1 -and "$($a[0].content)".Contains('nog oud') } 3000
    Keys '^w' 300
    $c = Wait-Session { param($x) (ClosedAt $x $u3).Count -eq 1 } 4000
    $closed = if ($c) { (ClosedAt $c $u3)[0].tab } else { $null }
    Expect ($closed -and $closed.dirty -eq $true -and "$($closed.content)".Contains('nog oud')) "G3: closedTabs holds u3.md, dirty, with $(if ($closed) { Show $closed.content } else { 'nothing' })"
    Expect (-not (Test-Path -LiteralPath $u3)) 'G3: the close wrote no u3.md'
    $s4 = Save-Note 'nieuw-g4' 'u3.md'
    $t = Read-Note $u3
    Note-File 'u3.md after G4' $u3
    Expect ($s4 -and $null -ne $t -and $t.Contains('nieuw-g4')) 'G4: the new tab saved as u3.md holds its text'
    # Ctrl+Shift+T, where the plan clicks Restore in the G3 warning: both call the same restore.
    Keys '^+t' 300
    $null = Wait-Session { param($x) (Titled $x 'u3.md (closed)').Count -ge 1 } 5000
    Blur-Snip
    $s5 = Read-Session
    $copy = (Titled $s5 'u3.md (closed)')[0]
    Note ("G5: tabs on u3.md: {0}, closed entries on u3.md: {1}" -f (OpenAt $s5 $u3).Count, (ClosedAt $s5 $u3).Count)
    Expect ((OpenAt $s5 $u3).Count -eq 1 -and (ClosedAt $s5 $u3).Count -eq 0) 'G5: no second tab on u3.md, the closed entry is used up'
    Expect ($copy -and $null -eq $copy.filePath -and $copy.mode -eq 'read' -and "$($copy.content)".Contains('nog oud')) "G5: its unsaved text is in an untitled read-only tab u3.md (closed) (mode: $($copy.mode))"
    Note-File 'u3.md after G5 and a blur' $u3
    $t = Read-Note $u3
    Expect ($null -ne $t -and $t.Contains('nieuw-g4') -and -not $t.Contains('nog oud')) 'G5: u3.md still holds the newer tab''s text'
  }

  Block 'O1/O2' 'one tab per note on open, second launch forwarded (O2 is an addition)' @('S1') {
    function Done($procs) {
      foreach ($p in $procs) {
        if ($p.WaitForExit(10000)) { continue }
        $p.Kill(); Expect $false "a second launch ($($p.Id)) did not exit within 10 s: it became a second instance; killed it"
      }
    }
    $h = (OpenAt (Read-Session) $hertest)[0].id
    Done @((Start-Snip @($hertest)), (Start-Snip @($hertest)))
    $null = Wait-Session { param($x) $x.activeTabId -eq $h } 5000
    Start-Sleep -Milliseconds 1200
    $s = Read-Session
    Expect ($s -and $s.activeTabId -eq $h -and (OpenAt $s $hertest).Count -eq 1) "O1 open note twice: one tab on hertest-een.md ($((OpenAt $s $hertest).Count)), and it is active"
    [IO.File]::WriteAllText($w1, "# W1`r`n")
    Done @((Start-Snip @($w1)), (Start-Snip @($w1)))
    $null = Wait-Session { param($x) (OpenAt $x $w1).Count -ge 1 } 6000
    Start-Sleep -Milliseconds 1500
    $s = Read-Session
    Expect ((OpenAt $s $w1).Count -eq 1) "O1 new note twice: one tab on w1.md ($((OpenAt $s $w1).Count))"
    $dots = Join-Path $notes 'sub\..\hertest-een.md'
    Done @(Start-Snip @($dots))
    $null = Wait-Session { param($x) $x.activeTabId -eq $h } 5000
    Start-Sleep -Milliseconds 1200
    $s = Read-Session
    Expect ($s -and $s.activeTabId -eq $h -and (OpenAt $s $hertest).Count -eq 1 -and @(@($s.tabs) | Where-Object { "$($_.filePath)" -like '*..*' }).Count -eq 0) "O2 $dots : the open tab became active, still one tab ($((OpenAt $s $hertest).Count)), no path with .. in the session"
    Expect (@(Get-Process snip-md -ErrorAction SilentlyContinue).Count -eq 1) 'one snip-md process left'
  }

  Block 'K1' 'restart brings the same tabs back; no gone or closed note is written' @() {
    $s = Save-Note 'vier' 'u4.md'
    if (-not $s -or $null -eq (Read-Note $u4)) { throw 'could not create u4.md through the bar' }
    if (-not (Remove-AndWaitGone $u4)) { throw 'u4.md tab did not turn dirty after the delete' }
    # Closed with its unwritten text, so a closed entry with a path crosses the restart.
    Select-Tab $u4
    Keys '^w' 300
    if (-not (Wait-Session { param($x) $c = ClosedAt $x $u4; $c.Count -eq 1 -and $c[0].tab.dirty -eq $true } 4000)) { throw 'u4.md did not become a dirty closed entry' }
    $u1Before = Read-Note $u1; $u3Before = Read-Note $u3
    $tag = { param($t) $(if ($t.filePath) { Norm $t.filePath } else { $t.title }) + $(if ($t.dirty) { ' (dirty)' } else { '' }) }
    $key = { param($x) ((@($x.tabs) | ForEach-Object { & $tag $_ }) -join ' | ') + ' || closed: ' + ((@($x.closedTabs) | ForEach-Object { & $tag $_.tab }) -join ' | ') }
    $how = Stop-App
    Note "close: $how"
    Expect ($how -eq 'closed') 'the window closed within 10 s'
    $before = & $key (Read-Session)
    $closedWrite = Session-Time
    Start-App
    # The restarted app writes the session once its restore is done; until then the file is the old one.
    # Time first, then the read, then the time again: content read before a newer write must not count as it.
    $fresh = $null
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while (-not $fresh -and $sw.ElapsedMilliseconds -lt 8000) {
      $t1 = Session-Time
      if ($t1 -gt $closedWrite) { $x = Read-Session; if ($x -and (Session-Time) -eq $t1) { $fresh = $x } }
      if (-not $fresh) { Start-Sleep -Milliseconds 100 }
    }
    Note "tabs before: $before"
    if ($fresh) {
      $after = & $key $fresh
      Note "tabs after:  $after"
      Expect ($before -eq $after) 'the restarted app wrote the same tabs and closed entries, in the same order, with the same dirty flags'
    } else {
      Expect $false 'session.json not rewritten after restart'
    }
    for ($i = 0; $i -lt 3; $i++) { Blur-Snip }
    # Ctrl+Shift+T until the closed list is empty: no reopened tab may write over a note.
    for ($i = 0; $i -lt 6 -and @((Read-Session).closedTabs).Count -gt 0; $i++) { Keys '^+t' 1200 }
    Blur-Snip
    $s = Read-Session
    Note ("closedTabs left: {0}" -f @($s.closedTabs).Count)
    Expect ((OpenAt $s $u4).Count -eq 1) 'the sweep reopened the closed u4.md tab'
    Expect (-not (Test-Path -LiteralPath $u4)) 'u4.md (gone and closed before the restart) was not written'
    Expect ((Read-Note $u1) -eq $u1Before) "u1.md unchanged: $(Show (Read-Note $u1))"
    Expect ((Read-Note $u3) -eq $u3Before) "u3.md unchanged: $(Show (Read-Note $u3))"
  }
} finally {
  Clean-Up
}

exit (Sum-Up)
