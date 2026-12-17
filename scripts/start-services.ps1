# Relay local services supervisor.
# Keeps the relay server, public tunnel, and host agent running on this PC.
# Started at logon by "Relay Services.vbs" in the user's Startup folder.

$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

$LogDir = Join-Path $Root "logs"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

$Bun = Join-Path $env:LOCALAPPDATA "Programs\@codebufffreebuff-desktop\resources\bun\bun.exe"
if (-not (Test-Path -LiteralPath $Bun)) {
  $cmd = Get-Command bun -ErrorAction SilentlyContinue
  if ($cmd) { $Bun = $cmd.Source }
}
$Python = Join-Path $Root "agent\.venv\Scripts\python.exe"
$AgentExe = Join-Path $Root "release\Relay-Agent.exe"
$Cloudflared = Join-Path $Root "tools\cloudflared.exe"
$RelayUrl = "http://127.0.0.1:8787"

# Read the access key from .env so it stays out of scripts and logs.
$env:RELAY_ACCESS_KEY = ""
$envFile = Join-Path $Root ".env"
if (Test-Path -LiteralPath $envFile) {
  foreach ($line in Get-Content -LiteralPath $envFile) {
    if ($line -match '^\s*RELAY_ACCESS_KEY\s*=\s*(.+?)\s*$') {
      $env:RELAY_ACCESS_KEY = $Matches[1].Trim().Trim('"').Trim("'")
    }
  }
}

function Start-Service-Process {
  param(
    [string]$File,
    [string[]]$Arguments,
    [string]$OutLog,
    [string]$ErrLog
  )
  return Start-Process -FilePath $File -ArgumentList $Arguments `
    -WorkingDirectory $Root -WindowStyle Hidden `
    -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog -PassThru
}

function Test-Relay {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri "$RelayUrl/api/health" -TimeoutSec 2
    return $r.StatusCode -eq 200
  } catch {
    return $false
  }
}

$relay = $null
$tunnel = $null
$agent = $null

while ($true) {
  if ((-not $relay -or $relay.HasExited) -and -not (Test-Relay)) {
    $relay = Start-Service-Process -File $Bun `
      -Arguments @("run", "server/index.ts") `
      -OutLog (Join-Path $LogDir "relay.out.log") `
      -ErrLog (Join-Path $LogDir "relay.err.log")
    for ($i = 0; $i -lt 20; $i++) {
      if (Test-Relay) { break }
      Start-Sleep -Milliseconds 500
    }
  }

  if (-not $tunnel -or $tunnel.HasExited) {
    $tunOut = Join-Path $LogDir "tunnel.out.log"
    $tunErr = Join-Path $LogDir "tunnel.err.log"
    Set-Content -LiteralPath $tunOut -Value "" -ErrorAction SilentlyContinue
    Set-Content -LiteralPath $tunErr -Value "" -ErrorAction SilentlyContinue
    $tunnel = Start-Service-Process -File $Cloudflared `
      -Arguments @("tunnel", "--url", $RelayUrl, "--no-autoupdate") `
      -OutLog $tunOut -ErrLog $tunErr
    $url = $null
    for ($i = 0; $i -lt 30; $i++) {
      Start-Sleep -Milliseconds 500
      $text = ""
      try { $text += Get-Content -LiteralPath $tunErr -Raw -ErrorAction SilentlyContinue } catch {}
      try { $text += Get-Content -LiteralPath $tunOut -Raw -ErrorAction SilentlyContinue } catch {}
      if ($text -match 'https://[a-z0-9-]+\.trycloudflare\.com') {
        $url = $Matches[0]
        break
      }
    }
    if ($url) {
      Set-Content -LiteralPath (Join-Path $LogDir "tunnel-url.txt") -Value $url -Encoding ASCII
    }
  }

  if (-not $agent -or $agent.HasExited) {
    if (Test-Path -LiteralPath $AgentExe) {
      $agent = Start-Service-Process -File $AgentExe `
        -Arguments @("--server", $RelayUrl, "--no-pause") `
        -OutLog (Join-Path $LogDir "agent.out.log") `
        -ErrLog (Join-Path $LogDir "agent.err.log")
    } else {
      $agent = Start-Service-Process -File $Python `
        -Arguments @("agent/agent.py", "--server", $RelayUrl) `
        -OutLog (Join-Path $LogDir "agent.out.log") `
        -ErrLog (Join-Path $LogDir "agent.err.log")
    }
  }

  Start-Sleep -Seconds 2
}
