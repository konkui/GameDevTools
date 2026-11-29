param(
  [Parameter(Position = 0)]
  [ValidateSet('start', 'stop', 'status', 'logs')]
  [string]$Action = 'status'
)

$ErrorActionPreference = 'Stop'
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$runtime = Join-Path $root 'runtime\ComfyUI'
$python = Join-Path $runtime '.venv-runtime\Scripts\python.exe'
$pidFile = Join-Path $runtime 'comfyui.pid'
$stdoutLog = Join-Path $runtime 'server.stdout.log'
$stderrLog = Join-Path $runtime 'server.stderr.log'
$url = 'http://127.0.0.1:8188'

function Get-ManagedProcessId {
  if (-not (Test-Path $pidFile)) { return $null }
  $value = Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
  $processId = 0
  if (-not [int]::TryParse($value, [ref]$processId)) { return $null }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue
  if (-not $process -or $process.CommandLine -notlike "*$runtime*") { return $null }
  return $processId
}

switch ($Action) {
  'start' {
    $existing = Get-ManagedProcessId
    if ($existing) {
      Write-Output "ComfyUI is already running (PID $existing)."
      exit 0
    }
    if (-not (Test-Path $python)) {
      throw "ComfyUI Python environment not found: $python"
    }
    $envFile = Join-Path $runtime '.env'
    if (Test-Path $envFile) {
      Get-Content $envFile | ForEach-Object {
        if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
          $name = $Matches[1]
          $value = $Matches[2].Trim().Trim('"').Trim("'")
          [Environment]::SetEnvironmentVariable($name, $value, 'Process')
        }
      }
    }
    $process = Start-Process -FilePath $python -ArgumentList @(
      'main.py', '--listen', '127.0.0.1', '--port', '8188',
      '--disable-all-custom-nodes', '--whitelist-custom-nodes', 'gdk-cloud-models', '--enable-cors-header'
    ) -WorkingDirectory $runtime -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog -PassThru
    Set-Content -Path $pidFile -Value $process.Id
    Write-Output "ComfyUI started (PID $($process.Id)) at $url"
    Write-Output "View logs: npm run comfyui:logs"
  }
  'stop' {
    $managedId = Get-ManagedProcessId
    if (-not $managedId) {
      Write-Output 'No project-managed ComfyUI process is running.'
      exit 0
    }
    Stop-Process -Id $managedId -ErrorAction Stop
    Write-Output "ComfyUI stopped (PID $managedId)."
  }
  'status' {
    $managedId = Get-ManagedProcessId
    if ($managedId) { Write-Output "Project-managed process: PID $managedId" }
    try {
      $stats = Invoke-RestMethod -Uri "$url/system_stats" -TimeoutSec 4
      Write-Output "ComfyUI $($stats.system.comfyui_version) is reachable at $url"
      $stats.devices | ForEach-Object { Write-Output "Device: $($_.name)" }
    } catch {
      Write-Output "ComfyUI is not reachable at $url"
      exit 1
    }
  }
  'logs' {
    if (-not (Test-Path $stdoutLog)) { throw "Log file not found: $stdoutLog" }
    Write-Output "Following $stdoutLog (Ctrl+C stops viewing only)"
    Get-Content $stdoutLog -Tail 30 -Wait
  }
}
