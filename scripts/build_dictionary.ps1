# TerraFlow — build SMART_DICT from the CRM Excel workbook.
# Usage: .\scripts\build_dictionary.ps1 [-ExcelPath C:\...\CRM_GPT_Immobilier_Employees_V8_10_2_2.xlsx] [-OutDir apps\web\public]
param(
  [string]$ExcelPath = "C:\Users\USER\Desktop\CRM_GPT_Immobilier_Employees_V8_10_2_2.xlsx",
  [string]$OutDir = "$PSScriptRoot\..\apps\web\public"
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $ExcelPath)) { throw "Excel not found: $ExcelPath" }

$tmp = Join-Path $env:TEMP ("tf_dict_" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  $zip = Join-Path $tmp 'book.zip'
  Copy-Item -LiteralPath $ExcelPath -Destination $zip
  Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
  $out = Join-Path (Resolve-Path $OutDir) 'dictionary.js'
  node "$PSScriptRoot\build_dictionary.js" $tmp $out
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}