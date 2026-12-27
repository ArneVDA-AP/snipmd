<#
.SYNOPSIS
  Drives the real SnipMD through the rows T5, T7, T7b, T8, T9 and T10 of the Windows owner test, and
  judges each one by what the window shows, what is on disk and what is on the clipboard.

.DESCRIPTION
  The app gets its own data folder, notes folder and WebView2 profile under %TEMP%. Keys and mouse
  clicks are real input and are only sent while SnipMD has the foreground. What the window shows (bar
  texts, the match count, check marks) is read through WebView2's debug port, which this script opens
  for the SnipMD it starts; the page is read, never driven, through it. Spell check lines are not in
  the page, so they are counted as red pixels on the screen. Files go to the Recycle Bin and back as
  Explorer does it. A note is opened by starting SnipMD with its path, as Explorer does on a
  double-click; the file association itself is not tested.
  Each row writes OK, FOUT or SKIPPED with its evidence to <Out>\owner-rows.txt, and window shots next
  to it. The script exits 1 unless every row is OK. It takes the desktop for about 2 minutes, replaces
  the clipboard and closes the browser window it opened. SnipMD must not be running.
  WebView2 takes the debug port from an environment variable, but ignores that in an elevated process
  (as on a GitHub runner). There the caller sets the machine policy AdditionalBrowserArguments and
  passes its port as -DebugPort; see .github/workflows/windows-run.yml.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\measure\owner-rows.ps1 -Exe src-tauri\target\release\snip-md.exe -Out results\windows-ci
#>
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$DebugPort = 0
)
$ErrorActionPreference = 'Stop'
$Suite = 'owner-rows'
. (Join-Path $PSScriptRoot 'drive.ps1')
Add-Type -AssemblyName Microsoft.VisualBasic
Add-Type -ReferencedAssemblies System, System.Core, System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
public static class Screen2 {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
  public static POINT ToScreen(IntPtr h, double x, double y) {
    var p = new POINT { X = (int)Math.Round(x), Y = (int)Math.Round(y) };
    ClientToScreen(h, ref p);
    return p;
  }
  public static void Click(IntPtr h, double x, double y) {
    var p = ToScreen(h, x, y);
    SetCursorPos(p.X, p.Y); Thread.Sleep(60);
    mouse_event(2, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(40);
    mouse_event(4, 0, 0, 0, UIntPtr.Zero);
  }
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  /// Presses these keys one after the other and lets go in the reverse order, as a hand does for a shortcut.
  public static void Chord(byte[] keys) {
    foreach (var k in keys) { keybd_event(k, (byte)MapVirtualKey(k, 0), 0, UIntPtr.Zero); Thread.Sleep(30); }
    Array.Reverse(keys);
    foreach (var k in keys) { keybd_event(k, (byte)MapVirtualKey(k, 0), 2, UIntPtr.Zero); Thread.Sleep(30); }
  }
  /// Windows gives the foreground only to the process of the last input, so this makes an empty mouse move first.
  public static void Front(IntPtr h) { mouse_event(1, 0, 0, 0, UIntPtr.Zero); SetForegroundWindow(h); }
  /// Clearly red pixels in a part of the window's client area.
  public static int Red(IntPtr h, double x, double y, double w, double ht) {
    var p = ToScreen(h, x, y);
    int n = 0;
    using (var b = new Bitmap((int)Math.Ceiling(w), (int)Math.Ceiling(ht))) {
      using (var g = Graphics.FromImage(b)) g.CopyFromScreen(p.X, p.Y, 0, 0, b.Size);
      for (int i = 0; i < b.Width; i++) for (int j = 0; j < b.Height; j++) {
        var c = b.GetPixel(i, j);
        if (c.R >= 190 && c.G <= 120 && c.B <= 120) n++;
      }
    }
    return n;
  }
  /// Visible top-level windows of these processes (a drop-down list of the webview is one).
  public static int Windows(int[] pids) {
    var set = new HashSet<int>(pids); int n = 0;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (IsWindowVisible(h) && set.Contains((int)p)) n++; return true; }, IntPtr.Zero);
    return n;
  }
}
/// The languages that Windows itself can spell check; the webview uses these.
public static class Spelling {
  [ComImport, Guid("8E018A9D-2415-4677-BF08-794EA61F94BB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFactory { System.Runtime.InteropServices.ComTypes.IEnumString Languages(); }
  [ComImport, Guid("7AB36653-1796-484B-BDFA-E74F1DB7C1DC")] class Factory { }
  public static string Languages() {
    var all = new List<string>(); var one = new string[1];
    var e = ((IFactory)new Factory()).Languages();
    while (e.Next(1, one, IntPtr.Zero) == 0) all.Add(one[0]);
    return string.Join(", ", all);
  }
}
/// The least of the DevTools protocol that reads a page: one socket, Runtime.evaluate.
public static class Cdp {
  static ClientWebSocket ws; static int id;
  static CancellationToken Soon() { return new CancellationTokenSource(10000).Token; }
  public static void Open(string url) {
    if (ws != null) ws.Dispose();
    ws = new ClientWebSocket();
    ws.ConnectAsync(new Uri(url), Soon()).GetAwaiter().GetResult();
  }
  static string Quote(string s) {
    var b = new StringBuilder("\"");
    foreach (char c in s) { if (c < ' ' || c == '"' || c == '\\' || c > '~') b.AppendFormat("\\u{0:x4}", (int)c); else b.Append(c); }
    return b.Append('"').ToString();
  }
  public static string Eval(string js) {
    int n = ++id;
    var msg = Encoding.UTF8.GetBytes("{\"id\":" + n + ",\"method\":\"Runtime.evaluate\",\"params\":{\"returnByValue\":true,\"expression\":" + Quote(js) + "}}");
    ws.SendAsync(new ArraySegment<byte>(msg), WebSocketMessageType.Text, true, Soon()).GetAwaiter().GetResult();
    var buf = new byte[65536];
    while (true) {
      using (var all = new MemoryStream()) {
        WebSocketReceiveResult r;
        do {
          r = ws.ReceiveAsync(new ArraySegment<byte>(buf), Soon()).GetAwaiter().GetResult();
          if (r.MessageType == WebSocketMessageType.Close) throw new IOException("the page closed the debug connection");
          all.Write(buf, 0, r.Count);
        } while (!r.EndOfMessage);
        var text = Encoding.UTF8.GetString(all.ToArray());
        if (text.StartsWith("{\"id\":" + n + ",")) return text;
      }
    }
  }
}
'@

# ---- the page ----
$listener = New-Object System.Net.Sockets.TcpListener ([Net.IPAddress]::Loopback), $DebugPort
$listener.Start(); $port = $listener.LocalEndpoint.Port; $listener.Stop()
$script:appEnv['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = "--remote-debugging-port=$port"
# Its own profile: a WebView2 that already runs on the usual one would refuse other arguments.
$script:appEnv['WEBVIEW2_USER_DATA_FOLDER'] = Join-Path $root 'webview'
$script:pageOf = 0

# What the page functions below use. `log` holds each key press and each change of the match count with
# its time, taken in the page itself: a poll from here would be too coarse for 0.3 s.
$pageHelpers = @'
window.__t = {
  log: [], mouse: null,
  q: (s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0) || null,
  count: () => { const c = __t.q('.cm-search-count'); return c && c.textContent; },
  note: () => [...document.querySelectorAll('#editorPane .cm-line')].map((l) => l.textContent).join('\n'),
  bars: () => [...document.querySelectorAll('.infobar')].map((b) => ({
    text: b.querySelector('.infobar-text').textContent,
    buttons: [...b.querySelectorAll('button')].map((x) => x.textContent).filter(Boolean)
  })),
  button: (label) => [...document.querySelectorAll('.infobar button')].find((x) => x.textContent === label) || null,
  row: () => {
    const rows = [...document.querySelectorAll('.cmdmenu-row')];
    const r = rows.find((x) => x.querySelector('.cmdmenu-title').textContent === 'Spell check');
    return r ? { selected: r.classList.contains('selected'), mark: r.querySelector('.cmdmenu-check').textContent } : null;
  }
};
(() => {
  let last = null;
  const add = (kind, text) => __t.log.push({ t: performance.now(), kind, text });
  addEventListener('keydown', (e) => add('key', (e.ctrlKey ? '^' : '') + (e.shiftKey ? '+' : '') + e.key.toLowerCase()), true);
  for (const type of ['mousemove', 'pointerdown']) addEventListener(type, (e) => (__t.mouse = { x: e.clientX, y: e.clientY }), true);
  new MutationObserver(() => {
    const now = __t.count();
    if (now !== last) add('count', (last = now));
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
})();
'@

function Connect-Page {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $why = 'no answer'
  while ($sw.ElapsedMilliseconds -lt 15000) {
    try {
      $list = (New-Object Net.WebClient).DownloadString("http://127.0.0.1:$port/json/list") | ConvertFrom-Json
      $pages = @($list | Where-Object { $_.type -eq 'page' })
      if ($pages.Count -eq 1) {
        [Cdp]::Open($pages[0].webSocketDebuggerUrl)
        $null = [Cdp]::Eval($pageHelpers)
        $script:pageOf = $script:app.Id
        return
      }
      $why = "$($pages.Count) pages"
    } catch { $why = "$($_.Exception.Message)" }
    Start-Sleep -Milliseconds 300
  }
  throw "the page could not be read through debug port ${port}: $why"
}

# The value of a function body that runs in the page. Reads only: every change comes from keys and clicks.
function Page([string]$js) {
  if ($script:pageOf -ne $script:app.Id) { Connect-Page }
  $r = [Cdp]::Eval("JSON.stringify({ v: (() => { $js })() })") | ConvertFrom-Json
  if ($r.result.exceptionDetails) { throw "page: $($r.result.exceptionDetails.exception.description)" }
  return ($r.result.result.value | ConvertFrom-Json).v
}

# Polls the page until $js gives something true; that value, or $null after the timeout.
function Wait-Page([string]$js, [int]$timeoutMs = 5000) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  do {
    $v = Page $js
    if ($v) { return $v }
    Start-Sleep -Milliseconds 100
  } while ($sw.ElapsedMilliseconds -lt $timeoutMs)
  return $null
}

# A shortcut as real key presses: SendKeys was seen to lose its Ctrl on a runner, which typed a T into the note.
# The page must have seen it, or what follows would say something about the keys and not about the app.
$sendKeys = ${function:Keys}
function Keys([string]$keys, [int]$after = 250) {
  if ($keys -notmatch '^\^(\+?)([a-z0-9])$') { & $sendKeys $keys $after; return }
  $vk = [byte[]]@(0x11) + $(if ($Matches[1]) { [byte]0x10 }) + [byte][char]$Matches[2].ToUpper()
  $from = Page 'return __t.log.length'
  Focus-Snip
  [Screen2]::Chord($vk)
  if (-not (Wait-Page "return __t.log.slice($from).some((e) => e.text === '$keys')" 2000)) { throw "the page did not see the shortcut $keys" }
  Start-Sleep -Milliseconds $after
}

# A real click on the middle of the element $el (a page expression), or just after its text with -AtEnd.
function Click([string]$el, [switch]$AtEnd) {
  $r = Page @"
const e = $el;
if (!e) return null;
let b = e.getBoundingClientRect(), x = b.left + b.width / 2;
if ($(if ($AtEnd) { 'true' } else { 'false' })) { const g = document.createRange(); g.selectNodeContents(e); b = g.getBoundingClientRect(); x = b.right + 4; }
const y = b.top + b.height / 2, hit = document.elementFromPoint(x, y);
__t.mouse = null;
return { x, y, d: devicePixelRatio, hit: !!hit && (e.contains(hit) || hit.contains(e)) };
"@
  if (-not $r) { throw "nothing to click: $el" }
  if (-not $r.hit) { throw "something covers what should be clicked: $el" }
  Focus-Snip
  [Screen2]::Click($script:hwnd, $r.x * $r.d, $r.y * $r.d)
  Start-Sleep -Milliseconds 250
  $m = Page 'return __t.mouse'
  if (-not $m -or [Math]::Abs($m.x - $r.x) -gt 2 -or [Math]::Abs($m.y - $r.y) -gt 2) { throw "the click on $el did not land there (page saw: $($m.x), $($m.y); meant: $($r.x), $($r.y))" }
}

# Red pixels in the box around the elements of a selector: the lines of a spell check, or none.
function Red-In([string]$selector) {
  $r = Page @"
const b = [...document.querySelectorAll('$selector')].map((e) => e.getBoundingClientRect());
const l = Math.min(...b.map((r) => r.left)), t = Math.min(...b.map((r) => r.top));
return { l, t, w: Math.max(...b.map((r) => r.right)) - l, h: Math.max(...b.map((r) => r.bottom)) - t, d: devicePixelRatio };
"@
  Focus-Snip
  return [Screen2]::Red($script:hwnd, $r.l * $r.d, $r.t * $r.d, $r.w * $r.d, $r.h * $r.d)
}

# Text typed key by key, as a quick typist does, not in one burst.
function Type-Paced([string]$text) {
  Focus-Snip
  foreach ($c in $text.ToCharArray()) { $shell.SendKeys([string]$c); Start-Sleep -Milliseconds 60 }
}

function Has-Bar([string]$text) { "return __t.bars().find((b) => b.text === '$text') || null" }
function Bars-Text { $b = @(Page 'return __t.bars()'); if ($b.Count) { ($b | ForEach-Object { "'$($_.text)' [$($_.buttons -join ', ')]" }) -join ' + ' } else { 'none' } }

# ---- the notes, Explorer and the Recycle Bin ----
function Write-Test([string]$name, [string]$text) { [IO.File]::WriteAllText((Note-Path $name), $text) }
function File-Text([string]$path) { $t = Read-Note $path; if ($null -eq $t) { '(no file)' } else { $t.TrimEnd() } }

function Open-Note([string]$path) {
  $p = Start-Snip @($path)
  if (-not $p.WaitForExit(10000)) { $p.Kill(); throw 'the second SnipMD did not hand its note over within 10 s' }
  if (-not (Wait-Session { param($s) $a = OpenAt $s $path; $a.Count -eq 1 -and $s.activeTabId -eq $a[0].id } 6000)) { throw "$path did not open" }
  Focus-Snip
}

$shellApp = New-Object -ComObject Shell.Application
$script:explorer = $null
# To Explorer and back to SnipMD, each with time for what the app does when it loses or gets the focus.
function To-Explorer {
  if (-not $script:explorer) {
    $shellApp.Open($notes)
    for ($i = 0; $i -lt 50 -and -not $script:explorer; $i++) {
      Start-Sleep -Milliseconds 200
      $script:explorer = @($shellApp.Windows() | Where-Object { $_.Document -and (Same $_.Document.Folder.Self.Path $notes) })[0]
    }
    if (-not $script:explorer) { throw 'Explorer did not open the notes folder' }
  }
  for ($i = 0; $i -lt 20; $i++) {
    [Screen2]::Front([IntPtr]$script:explorer.HWND)
    Start-Sleep -Milliseconds 150
    if ([RWin]::GetForegroundWindow() -eq [IntPtr]$script:explorer.HWND) { Start-Sleep -Milliseconds 1200; return }
  }
  throw 'SKIP: Explorer did not get the foreground'
}
function To-Snip { Focus-Snip; Start-Sleep -Milliseconds 1200 }

function Recycled([string]$path) {
  $name = Split-Path $path -Leaf
  $names = @($name, [IO.Path]::GetFileNameWithoutExtension($name)) # Explorer may hide the extension
  $bin = $shellApp.Namespace(10)
  @($bin.Items() | Where-Object { $names -contains $_.Name -and (Same $bin.GetDetailsOf($_, 1) $notes) })
}
function To-Bin([string]$path) {
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($path, 'OnlyErrorDialogs', 'SendToRecycleBin')
  if ((Test-Path -LiteralPath $path) -or @(Recycled $path).Count -ne 1) { throw "$path did not go to the Recycle Bin" }
}
function From-Bin([string]$path) {
  @(Recycled $path)[0].InvokeVerb('undelete')
  for ($i = 0; $i -lt 50 -and -not (Test-Path -LiteralPath $path); $i++) { Start-Sleep -Milliseconds 100 }
  if (-not (Test-Path -LiteralPath $path)) { throw "$path did not come back from the Recycle Bin" }
}

# Steps 2 and 3 of T7 and T7b: the note goes to the bin, gets more text and is closed.
function Bin-Type-Close([string]$path, [string]$was) {
  $name = Split-Path $path -Leaf
  To-Explorer; To-Bin $path; To-Snip
  Expect (Wait-Page (Has-Bar "$name is no longer on disk.")) "(2) the bar '$name is no longer on disk.' (bars: $(Bars-Text))"
  Click '__t.q("#editorPane .cm-line")' -AtEnd
  Type-Text ' nog iets'
  $text = Page 'return __t.note()'
  Expect ($text.TrimEnd() -eq "$was nog iets") "(3) the note reads '$was nog iets': $(Show $text)"
  Keys '^w' 300
  $bar = Wait-Page (Has-Bar "$name was closed with changes that are not on disk.")
  Expect ($bar -and @($bar.buttons) -contains 'Restore') "(3) the warning '$name was closed with changes that are not on disk.' with Restore (bars: $(Bars-Text))"
}

$script:opened = @()
# Browser processes that were started with, or show, the page of c123.md's link.
function Browsers {
  @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe' OR Name='firefox.exe' OR Name='iexplore.exe'" | Where-Object { "$($_.CommandLine)" -like '*example.com*' }) +
  @(Get-Process msedge, chrome, firefox, iexplore -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*Example Domain*' })
}

# Row T4: the test notes, as the plan writes them. c120.md and c120b.md belong to rows that stay by hand.
Write-Test 'c110.md' ''
Write-Test 'c121.md' "drie`r`n"
Write-Test 'c121r.md' "vier`r`n"
Write-Test 'c122.md' "snip snip snip`r`n"
Write-Test 'c123.md' (@(
    '- [ ] taak van de app', '',
    '<input type="checkbox"> <input type="text"> <button>knop</button> <select><option>optie</option></select> <textarea>tekst</textarea>', '',
    '<a href="https://example.com"><button>knop in link</button></a>', '',
    '```', 'code', '```', '') -join "`r`n")
$c110 = Note-Path 'c110.md'; $c121 = Note-Path 'c121.md'; $c121r = Note-Path 'c121r.md'; $c122 = Note-Path 'c122.md'; $c123 = Note-Path 'c123.md'

Say-Head 'SnipMD owner test rows'
Say 'The numbers in brackets are the steps of the row in the test plan.'
Say ''

try {
  Start-Seeded

  Block 'T5' 'spell check is off, and a toggle in the command menu' @() {
    $languages = try { [Spelling]::Languages() } catch { "unknown ($($_.Exception.Message))" }
    Note "Windows can spell check: $languages; the webview's language: $(Page 'return navigator.languages.join(", ")')"
    # Spell check -> its row in the menu before and after Enter; the menu is closed again.
    function Toggle-Spell {
      Keys '^+p' 400; Type-Text 'spell'
      $before = Page 'return __t.row()'
      Keys '{ENTER}' 400
      $after = Page 'return __t.row()'
      Keys '{ESC}' 300
      if (-not $before.selected) { throw "typing 'spell' did not select the row Spell check" }
      if (Page 'return __t.q(".cmdmenu")') { throw 'Escape did not close the command menu' }
      return @{ before = $before; after = $after }
    }
    Open-Note $c110
    Click '__t.q("#editorPane .cm-line")'
    Type-Text 'Morgen vergadert de werkgroep over de nieuwe uurroosters.'
    Start-Sleep -Milliseconds 4000
    $red = Red-In '#editorPane .cm-line'
    Shot 'T5-1-off'
    Expect ($red -eq 0) "(1) no red lines under the Dutch sentence: $red red pixels"
    $t = Toggle-Spell
    Expect ($t.before.mark -eq '') "(2) Spell check has no check mark at first"
    Expect ($t.after -and $t.after.mark -eq [string][char]0x2713) '(2) after Enter it has one, and the menu is still open'
    Keys '{ENTER}' 100; Type-Text 'De vergadering begint morgen om negen uur.'
    $sw = [Diagnostics.Stopwatch]::StartNew()
    do { Start-Sleep -Milliseconds 500; $red = Red-In '#editorPane .cm-line' } while ($red -lt 50 -and $sw.ElapsedMilliseconds -lt 15000)
    Shot 'T5-3-on'
    Note "the note's text has spellcheck=$(Page 'return document.querySelector("#editorPane .cm-content").spellcheck')"
    Expect ($red -ge 50) "(3) red lines under Dutch words: $red red pixels"
    if ($red -lt 50) {
      # A note that got its focus from script is not checked by WebView2 until a click elsewhere and back
      # (MicrosoftEdge/WebView2Feedback#5728). Red lines after that click tell this from a check that never works.
      Keys '^f' 400; Click '__t.q(".cm-search input[name=search]")'
      Click '[...document.querySelectorAll("#editorPane .cm-line")].pop()' -AtEnd
      Type-Text ' Dat duurt vandaag misschien langer.'
      Start-Sleep -Milliseconds 4000
      Note "after a click in the find field and back in the note: $(Red-In '#editorPane .cm-line') red pixels"
      Shot 'T5-3-after-click'
      Keys '{ESC}' 300
    }
    $t = Toggle-Spell
    Expect ($t.after -and $t.after.mark -eq '') '(4) Enter takes the check mark away'
    Keys '{ENTER}' 100; Type-Text 'Daarna gaat iedereen gewoon weer verder.'
    Start-Sleep -Milliseconds 4000
    $red = Red-In '#editorPane .cm-line'
    Shot 'T5-4-off'
    Expect ($red -eq 0) "(4) no red lines any more: $red red pixels"
    Expect (@((Page 'return __t.note()').Split("`n")).Count -eq 3) 'the note holds the three sentences'
  }

  Block 'T7' 'a closed tab does not write itself when its file comes back' @() {
    Open-Note $c121
    Bin-Type-Close $c121 'drie'
    $how = Stop-App
    Expect ($how -eq 'closed') "(4) SnipMD closed: $how"
    Start-App
    Click '__t.q("#editorPane .cm-content")'
    Start-Sleep -Milliseconds 1500
    To-Explorer; From-Bin $c121
    To-Snip; To-Explorer; To-Snip; To-Explorer; To-Snip
    $text = File-Text $c121
    Expect ($text -eq 'drie') "(6) c121.md holds only 'drie': $(Show $text)"
    Expect (-not (Page "return __t.bars().some((b) => b.text.includes('c121.md'))")) "(6) no bar about c121.md (bars: $(Bars-Text))"
    Keys '^+t' 500
    To-Explorer; To-Snip
    $s = Wait-Session { param($x) $a = OpenAt $x $c121; $a.Count -eq 1 -and $x.activeTabId -eq $a[0].id -and $a[0].dirty -eq $false }
    $shown = Page 'return __t.note()'
    Expect ($s -and $shown.TrimEnd() -eq 'drie nog iets') "(7) the tab is back with 'drie nog iets': $(Show $shown)"
    Expect (-not (Page "return __t.bars().some((b) => b.text.includes('c121.md'))")) "(7) no conflict bar (bars: $(Bars-Text))"
    $text = File-Text $c121
    Expect ($text -eq 'drie nog iets') "(7) c121.md holds that text: $(Show $text)"
  }

  Block 'T7b' 'a closed tab whose file was changed outside SnipMD asks what to keep' @() {
    Open-Note $c121r
    Bin-Type-Close $c121r 'vier'
    Write-Test 'c121r.md' "anders`r`n"
    Keys '^+t' 3000
    $shown = Page 'return __t.note()'
    Expect ($shown.TrimEnd() -eq 'vier nog iets') "(5) the tab is back with 'vier nog iets': $(Show $shown)"
    $bar = Page (Has-Bar 'c121r.md was changed outside SnipMD and you have changes too.')
    Expect ($bar -and ($bar.buttons -join ', ') -eq 'Open disk version, Reload, Keep mine') "(5) the changed bar with its three choices (bars: $(Bars-Text))"
    $text = File-Text $c121r
    Expect ($text -eq 'anders') "(5) c121r.md still holds 'anders': $(Show $text)"
    if (-not $bar) { return }
    Click '__t.button("Keep mine")'
    $null = Wait-Session { param($x) $a = OpenAt $x $c121r; $a.Count -eq 1 -and $a[0].dirty -eq $false }
    Expect (-not (Page 'return __t.bars().length')) "(6) the bar is gone (bars: $(Bars-Text))"
    $text = File-Text $c121r
    Expect ($text -eq 'vier nog iets') "(6) c121r.md holds 'vier nog iets': $(Show $text)"
  }

  Block 'T8' 'find counts once typing pauses' @() {
    $field = '__t.q(".cm-search input[name=search]")'
    # What the page logged from entry $from on: every new count with the time since the last key before it.
    function Counts([int]$from) {
      $key = $null
      foreach ($e in @(Page "return __t.log.slice($from)")) {
        if ($e.kind -eq 'key') { $key = $e.t } elseif ($null -ne $key) { [pscustomobject]@{ text = $e.text; after = [Math]::Round($e.t - $key) } }
      }
    }
    function Told($counts) { if (@($counts).Count) { (@($counts) | ForEach-Object { "'$($_.text)' $($_.after) ms after the last key" }) -join ', ' } else { 'no new count' } }
    Open-Note $c122
    Click '__t.q("#editorPane .cm-line")' -AtEnd
    Keys '^f' 500; Type-Text 'snip'
    Expect (Wait-Page 'return __t.count() === "3 matches"') "(1) the count is '3 matches': '$(Page 'return __t.count()')'"
    Click '__t.q("#editorPane .cm-line")' -AtEnd
    $from = Page 'return __t.log.length'
    Type-Paced ' snip snip snip'
    $null = Wait-Page 'return __t.count() === "6 matches"' 3000
    $c = @(Counts $from)
    # A count that comes less than the pause after a key was made while typing. A slow typist's own pause may give one early.
    Expect ($c.Count -ge 1 -and @($c | Where-Object { $_.after -lt 280 }).Count -eq 0) "(2) no new count while typing: $(Told $c)"
    Expect ($c.Count -ge 1 -and $c[-1].text -eq '6 matches' -and $c[-1].after -le 700) "(2) '6 matches' about 0.3 s after the last key"
    Click $field
    $from = Page 'return __t.log.length'
    Keys '{ENTER}' 1000
    $c = @(Counts $from)
    Expect ($c.Count -eq 1 -and $c[0].text -eq '1 of 6' -and $c[0].after -lt 280) "(3) '1 of 6' without a wait: $(Told $c)"
    Click '__t.q(".cm-search input[name=replace]")'
    Type-Text 'x'; Start-Sleep -Milliseconds 800
    Click '__t.q(".cm-search button[name=replace]")'
    $null = Wait-Page 'return __t.count() === "1 of 5"' 2000
    $text = (Page 'return __t.note()').TrimEnd()
    Expect ($text -eq 'x snip snip snip snip snip') "(4) the first snip became x: $(Show $text)"
    Expect ((Page 'return __t.count()') -eq '1 of 5') "(4) the count is '1 of 5': '$(Page 'return __t.count()')'"
  }

  Block 'T9' 'the find bar after a tab switch' @() {
    $field = '__t.q(".cm-search input[name=search]")'
    function Webview-Windows { [Screen2]::Windows(@(Get-Process snip-md, msedgewebview2 -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })) }
    Select-Tab $c110
    Select-Tab $c122
    $null = Wait-Page 'return __t.count() === "5 matches"' 3000
    $term = Page "const f = $field; return f && f.value"
    Expect ($term -eq 'snip') "(1) the find bar is still there with 'snip': '$term'"
    Expect ((Page 'return __t.count()') -eq '5 matches') "(1) the count is '5 matches': '$(Page 'return __t.count()')'"
    $windows = Webview-Windows
    Click $field
    Keys '^a' 150; Type-Paced 'tekts'
    $null = Wait-Page 'return __t.count() === "No matches"' 3000
    Expect ((Page 'return __t.count()') -eq 'No matches') "(2) 'No matches' for 'tekts': '$(Page 'return __t.count()')'"
    Start-Sleep -Milliseconds 2000
    $red = Red-In '.cm-search input[name=search]'
    Shot 'T9-2-tekts'
    Expect ($red -eq 0) "(2) no red line in the find field: $red red pixels"
    $now = Webview-Windows
    $auto = Page "return $field.autocomplete"
    Expect ($now -eq $windows -and $auto -eq 'off') "(2) no list with earlier entries: $now windows of the app before and after typing ($windows), autocomplete '$auto'"
    Keys '^a' 150; Type-Paced 'snip'
    Expect (Wait-Page 'return __t.count() === "5 matches"' 3000) "(2) 'snip' gives '5 matches' again: '$(Page 'return __t.count()')'"
    Click '__t.q(".cm-search button[name=next]")'
    $n = Wait-Page 'const c = __t.count(); return /^[1-5] of 5$/.test(c) && c' 2000
    Expect $n "(3) Next chooses a match: '$(Page 'return __t.count()')'"
    Keys '{ESC}' 400
    Expect (-not (Page 'return !!__t.q(".cm-search")')) '(3) Escape closes the find bar'
  }

  Block 'T10' 'controls of the note itself are off in read mode; the app''s own work (in part)' @() {
    Note 'for the owner: (1) whether the controls look disabled (grey), in owner-rows-T10-1-read.png'
    $own = @{
      box = '__t.q("article.read-view p > input[type=checkbox]")'; text = '__t.q("article.read-view p > input[type=text]")'
      knop = '__t.q("article.read-view p > button")'; select = '__t.q("article.read-view select")'; area = '__t.q("article.read-view textarea")'
    }
    $state = "return [$($own.box).checked, $($own.text).value, $($own.select).value, $($own.area).value, $($own.knop).textContent].join('|')"
    Open-Note $c123
    Keys '^e' 300
    if (-not (Wait-Page 'return !!__t.q("article.read-view .code-copy")')) { throw 'the note did not show in read mode' }
    Shot 'T10-1-read'
    foreach ($k in 'box', 'text', 'select', 'area', 'knop') { Expect (Page "return $($own[$k]).disabled") "(1) disabled: $k" }
    $was = Page $state
    $file = File-Text $c123
    Click $own.box; Click $own.text; Type-Text 'abc'; Click $own.knop
    $is = Page $state
    Expect ($is -eq $was) "(2) clicks and typing change nothing: $was -> $is"
    Start-Sleep -Milliseconds 1500
    Expect ((File-Text $c123) -eq $file) '(2) the file is unchanged'
    Click '__t.q("article.read-view li input[type=checkbox]")'
    Keys '^e' 600
    $line = (Page 'return __t.note()').Split("`n")[0]
    Expect ($line -eq '- [x] taak van de app') "(3) the app's own check mark works: '$line'"
    Keys '^e' 600
    Set-Clipboard 'not copied yet'
    Click '__t.q("article.read-view .code-copy")'
    Start-Sleep -Milliseconds 500
    $clip = Get-Clipboard -Raw
    Expect ($clip -ceq 'code') "(4) Copy puts 'code' on the clipboard: $(Show $clip)"
    if (@(Browsers).Count) { throw 'a browser already shows example.com' }
    Click '__t.q("article.read-view a > button")'
    Start-Sleep -Milliseconds 4000
    $b = @(Browsers)
    Expect ($b.Count -eq 0) "(5) the click on 'knop in link' opens nothing ($($b.Count) browser processes)"
    $script:opened = $b
    if ($b.Count) { return }
    for ($i = 0; $i -lt 15 -and -not (Page 'return document.activeElement.matches("article.read-view a")'); $i++) { Keys '{TAB}' 120 }
    Expect (Page 'return document.activeElement.matches("article.read-view a")') "(5) Tab reaches the link (Tab pressed $i times)"
    Keys '{ENTER}' 500
    for ($i = 0; $i -lt 30 -and $b.Count -eq 0; $i++) { Start-Sleep -Milliseconds 500; $b = @(Browsers) }
    $script:opened = $b
    Expect ($b.Count -gt 0) "(5) Enter on the link opens the browser: $(($b | ForEach-Object { $_.Name } | Select-Object -Unique) -join ', ')"
  }
} finally {
  Clean-Up
  foreach ($b in $script:opened) { Stop-Process -Id $(if ($b.ProcessId) { $b.ProcessId } else { $b.Id }) -Force -ErrorAction SilentlyContinue }
  if ($script:explorer) { try { $script:explorer.Quit() } catch {} }
  # What this run left in the Recycle Bin: the file and its $I record.
  foreach ($i in @(Recycled $c121) + @(Recycled $c121r)) { Remove-Item -LiteralPath $i.Path, $i.Path.Replace('\$R', '\$I') -Force -ErrorAction SilentlyContinue }
  # WebView2 lets go of its profile a moment after the app is gone.
  Start-Sleep -Seconds 2
  Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue
}

$null = Sum-Up
# A skipped row is not proven, so it fails the run too.
exit [int](@($verdicts | Where-Object { $_ -ne 'OK' }).Count -gt 0)
