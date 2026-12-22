# RETIRED 22 Dec 2026: the goalbrew droplet was destroyed, so there is no server to save settings on.
Write-Error "GoalBrew was retired on 22 Dec 2026: the server is destroyed. See ops/reports/shutdown-checklist.md."
exit 1

# Asks for secret settings in a small Windows box (pasting works there, and the value is never shown) and saves each
# one on the server with goalbrew-set (set-setting.sh). Run on the owner's PC, from the repo:
#   powershell -NoProfile -ExecutionPolicy Bypass -File ops\server\set-settings.ps1 engine SPACES_ACCESS_KEY_ID SPACES_SECRET_ACCESS_KEY site ADMIN_PASSWORD
# "engine" and "site" pick the settings file for the names after them. Cancel or an empty box leaves a setting as it was.
#
# Moving settings across in one go:  ... set-settings.ps1 paste engine   (or: paste site)
# opens one larger box for NAME=value lines (e.g. copied from `env` in App Platform's console). Only the names in the
# lists below are taken; anything else is ignored. Values are sent to goalbrew-set in one call and never printed.
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Items)

Add-Type -AssemblyName System.Windows.Forms
# Send text to ssh as UTF-8 without a byte-order mark (Windows PowerShell's default would turn any non-ASCII into "?").
$OutputEncoding = New-Object System.Text.UTF8Encoding $false

$PasteNames = @{
  engine = @('TELEGRAM_API_ID', 'TELEGRAM_API_HASH', 'TELEGRAM_SESSION', 'TELEGRAM_SOURCE_CHAT_ID',
    'BF_USERNAME', 'BF_PASSWORD', 'BF_APP_KEY', 'BF_CERT_B64', 'BF_KEY_B64', 'BF_DIRECT_BETTING',
    'INPLAYGURU_WEBHOOK_PATH_TOKEN', 'INPLAYGURU_SIGNING_SECRET', 'INPLAYGURU_SIGNATURE_HEADER',
    'API_FOOTBALL_KEY', 'BETFAIR_IMPORT_TOKEN', 'TIPS_LOGIN_URL', 'TIPS_PAGE_URL', 'TIPS_EMAIL', 'TIPS_PASSWORD',
    'TIPS_IGNORE_CERT_ERRORS')
  site   = @('ADMIN_PASSWORD', 'AGENT_READ_KEY', 'HORSE_IMPORT_KEY', 'WIDGET_KEY')
}

function Read-Lines([string]$Which) {
  $form = New-Object System.Windows.Forms.Form
  $form.Text = "GoalBrew server: paste the $Which settings"
  $form.Width = 640
  $form.Height = 420
  $form.StartPosition = 'CenterScreen'
  $form.TopMost = $true

  $label = New-Object System.Windows.Forms.Label
  $label.Text = "Paste the NAME=value lines here (Ctrl+V or right-click > Paste), then OK. Other lines are ignored."
  $label.SetBounds(12, 12, 600, 20)

  $box = New-Object System.Windows.Forms.TextBox
  $box.Multiline = $true
  $box.ScrollBars = 'Both'
  $box.WordWrap = $false
  $box.Font = New-Object System.Drawing.Font('Consolas', 9)
  $box.SetBounds(12, 38, 600, 290)

  $ok = New-Object System.Windows.Forms.Button
  $ok.Text = 'OK'
  $ok.DialogResult = 'OK'
  $ok.SetBounds(456, 336, 75, 28)

  $cancel = New-Object System.Windows.Forms.Button
  $cancel.Text = 'Cancel'
  $cancel.DialogResult = 'Cancel'
  $cancel.SetBounds(537, 336, 75, 28)

  $form.Controls.AddRange(@($label, $box, $ok, $cancel))
  $form.CancelButton = $cancel
  $form.Add_Shown({ $form.Activate(); $box.Focus() })
  $answer = $form.ShowDialog()
  $text = $box.Text
  $form.Dispose()
  if ($answer -eq 'OK') { return $text }
  return $null
}

if ($Items.Count -ge 2 -and $Items[0] -eq 'paste') {
  $which = $Items[1]
  if (-not $PasteNames.ContainsKey($which)) { Write-Host 'Use: paste engine  or  paste site'; exit 1 }
  $text = Read-Lines $which
  if ([string]::IsNullOrWhiteSpace($text)) { Write-Host 'Nothing pasted: nothing changed.'; exit 0 }
  $names = @()
  $values = @()
  foreach ($line in ($text -split "`r?`n")) {
    $eq = $line.IndexOf('=')
    if ($eq -lt 1) { continue }
    $name = $line.Substring(0, $eq).Trim()
    $value = $line.Substring($eq + 1).Trim()
    if ($PasteNames[$which] -notcontains $name -or $names -contains $name -or $value -eq '') { continue }
    $names += $name
    $values += $value
  }
  $text = $null
  if ($names.Count -eq 0) { Write-Host 'None of the expected names were in what was pasted: nothing changed.'; exit 0 }
  $missing = $PasteNames[$which] | Where-Object { $names -notcontains $_ }
  Write-Host "Saving $($names.Count) settings: $($names -join ', ')"
  if ($missing) { Write-Host "Not in what was pasted (left as they were): $($missing -join ', ')" }
  ($values -join "`n") | ssh goalbrew "goalbrew-set $which $($names -join ' ')"
  $values = $null
  Write-Host 'Finished.'
  exit 0
}

function Read-Setting([string]$Name) {
  $form = New-Object System.Windows.Forms.Form
  $form.Text = "GoalBrew server: $Name"
  $form.Width = 480
  $form.Height = 170
  $form.StartPosition = 'CenterScreen'
  $form.FormBorderStyle = 'FixedDialog'
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.TopMost = $true

  $label = New-Object System.Windows.Forms.Label
  $label.Text = "Paste $Name here (Ctrl+V or right-click > Paste), then OK."
  $label.SetBounds(12, 12, 440, 20)

  $box = New-Object System.Windows.Forms.TextBox
  $box.UseSystemPasswordChar = $true
  $box.SetBounds(12, 38, 440, 24)

  $ok = New-Object System.Windows.Forms.Button
  $ok.Text = 'OK'
  $ok.DialogResult = 'OK'
  $ok.SetBounds(296, 78, 75, 28)

  $cancel = New-Object System.Windows.Forms.Button
  $cancel.Text = 'Cancel'
  $cancel.DialogResult = 'Cancel'
  $cancel.SetBounds(377, 78, 75, 28)

  $form.Controls.AddRange(@($label, $box, $ok, $cancel))
  $form.AcceptButton = $ok
  $form.CancelButton = $cancel
  $form.Add_Shown({ $form.Activate(); $box.Focus() })
  $answer = $form.ShowDialog()
  $text = $box.Text
  $form.Dispose()
  if ($answer -eq 'OK') { return $text }
  return $null
}

$which = $null
foreach ($item in $Items) {
  if ($item -eq 'engine' -or $item -eq 'site') { $which = $item; continue }
  if (-not $which) { Write-Host "Put engine or site before $item."; exit 1 }
  $value = Read-Setting $item
  if ([string]::IsNullOrWhiteSpace($value)) { Write-Host "${item}: nothing entered, left as it was."; continue }
  $value | ssh goalbrew "goalbrew-set $which $item"
  $value = $null
}
Write-Host 'Finished.'
