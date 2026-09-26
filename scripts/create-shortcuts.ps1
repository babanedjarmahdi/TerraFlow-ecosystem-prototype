# TerraFlow Desktop shortcuts — safe to re-run (idempotent).
$ErrorActionPreference = 'Stop'
$ws = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$base = 'C:\Users\USER\Desktop\CRM_PRO\TerraFlow ecosystem prototype'
$nodeIcon = 'C:\Program Files\nodejs\node.exe'

function New-Launcher([string]$Name, [string]$Target, [bool]$Icon) {
  $path = Join-Path $desktop ($Name + '.lnk')
  $lnk = $ws.CreateShortcut($path)
  $lnk.TargetPath = $Target
  $lnk.WorkingDirectory = $base
  $lnk.Description = 'TerraFlow Gallery'
  if ($Icon -and (Test-Path -LiteralPath $nodeIcon)) { $lnk.IconLocation = $nodeIcon }
  $lnk.Save()
  Write-Output ("created: " + $path)
}

New-Launcher 'TerraFlow' (Join-Path $base 'TerraFlow.bat') $true
New-Launcher 'TerraFlow Stop' (Join-Path $base 'TerraFlow Stop.bat') $false