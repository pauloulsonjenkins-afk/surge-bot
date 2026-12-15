# Asks for secret settings in a small Windows box (pasting works there, and the value is never shown) and saves each
# one on the server with goalbrew-set (set-setting.sh). Run on the owner's PC, from the repo:
#   powershell -NoProfile -ExecutionPolicy Bypass -File ops\server\set-settings.ps1 engine SPACES_ACCESS_KEY_ID SPACES_SECRET_ACCESS_KEY site ADMIN_PASSWORD
# "engine" and "site" pick the settings file for the names after them. Cancel or an empty box leaves a setting as it was.
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Items)

Add-Type -AssemblyName System.Windows.Forms
# Send text to ssh as UTF-8 without a byte-order mark (Windows PowerShell's default would turn any non-ASCII into "?").
$OutputEncoding = New-Object System.Text.UTF8Encoding $false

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
