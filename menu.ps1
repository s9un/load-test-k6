$ErrorActionPreference = "Stop"

# Refresh PATH & temukan k6
$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
$k6 = Get-Command k6 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source
if (-not $k6 -and (Test-Path "C:\Program Files\k6\k6.exe")) { $k6 = "C:\Program Files\k6\k6.exe" }
if (-not $k6) {
  Write-Host "ERROR: k6 tidak ditemukan. Install dulu dengan: winget install k6 --source winget" -ForegroundColor Red
  exit 1
}

$scriptPath = Join-Path $PSScriptRoot "load-test.js"

function Read-Default($prompt, $defaultVal) {
  $inputVal = Read-Host "$prompt [$defaultVal]"
  if ([string]::IsNullOrWhiteSpace($inputVal)) { return $defaultVal }
  return $inputVal.Trim()
}

function Add-SimulationArgs($argList, $defUa = "default", $defUtm = "false", $defBypass = "false", $defRsc = "false") {
  $ua     = Read-Default "UA_MODE (default/desktop/mobile/mix)" $defUa
  $utm    = Read-Default "SIMULATE_UTM (true/false)" $defUtm
  $bypass = Read-Default "BYPASS_CACHE (true/false)" $defBypass
  $rsc    = Read-Default "SIMULATE_RSC (true/false - Next.js App Router)" $defRsc
  return $argList + @("-e", "UA_MODE=$ua", "-e", "SIMULATE_UTM=$utm", "-e", "BYPASS_CACHE=$bypass", "-e", "SIMULATE_RSC=$rsc")
}

while ($true) {
  Write-Host ""
  Write-Host "====================================================" -ForegroundColor Cyan
  Write-Host "              QA IDN - K6 LOAD TEST                 " -ForegroundColor Cyan
  Write-Host "====================================================" -ForegroundColor Cyan
  Write-Host "1. Single URL - Constant VUs (Concurrency Test)"
  Write-Host "2. Single URL - Target RPS (Throughput Test)"
  Write-Host "3. Single URL - POST/Custom dengan Header & Body JSON"
  Write-Host "4. Multi URL (File .env) - 1 VU = 1 URL (1x / N Iterasi)"
  Write-Host "5. Multi URL (File .env) - 1 VU = 1 URL (Loop Durasi)"
  Write-Host "6. Uji Cache Breaking News (Mix UA + ?utm_source)"
  Write-Host "7. Uji Bypass CloudFront Langsung ke Backend (?cb=...)"
  Write-Host "8. Single URL + Export JSON Summary (--summary-export)"
  Write-Host "9. Ramp-Up / Breakpoint Test (Naik Bertahap via STAGES)"
  Write-Host "0. Keluar"
  Write-Host "----------------------------------------------------"

  $choice = Read-Host "Pilih menu [0-9]"
  if ($choice -eq "0") { break }

  $args = @("run")

  switch ($choice) {
    "1" {
      $url = Read-Default "TARGET_URL" "https://www.example.com/"
      $vus = Read-Default "VUS" "300"
      $dur = Read-Default "DURATION" "60s"
      $to  = Read-Default "TIMEOUT" "60s"
      $args += @("-e", "MODE=vus", "-e", "TARGET_URL=$url", "-e", "VUS=$vus", "-e", "DURATION=$dur", "-e", "TIMEOUT=$to")
      $args = Add-SimulationArgs $args
    }
    "2" {
      $url = Read-Default "TARGET_URL" "https://www.example.com/"
      $rps = Read-Default "TARGET_RPS" "1000"
      $vus = Read-Default "VUS (preAllocated)" "200"
      $max = Read-Default "MAX_VUS" "1500"
      $dur = Read-Default "DURATION" "60s"
      $to  = Read-Default "TIMEOUT" "60s"
      $args += @("-e", "MODE=rps", "-e", "TARGET_URL=$url", "-e", "TARGET_RPS=$rps", "-e", "VUS=$vus", "-e", "MAX_VUS=$max", "-e", "DURATION=$dur", "-e", "TIMEOUT=$to")
      $args = Add-SimulationArgs $args
    }
    "3" {
      $url    = Read-Default "TARGET_URL" "https://example.com/api/login"
      $method = Read-Default "METHOD" "POST"
      $hdrs   = Read-Default "HEADERS (JSON)" '{"Content-Type":"application/json"}'
      $body   = Read-Default "BODY (JSON)" '{"username":"test","password":"123"}'
      $vus    = Read-Default "VUS" "100"
      $dur    = Read-Default "DURATION" "20s"
      $to     = Read-Default "TIMEOUT" "30s"
      $env:HEADERS = $hdrs
      $env:BODY = $body
      $args += @("-e", "MODE=vus", "-e", "TARGET_URL=$url", "-e", "METHOD=$method", "-e", "VUS=$vus", "-e", "DURATION=$dur", "-e", "TIMEOUT=$to")
      $args = Add-SimulationArgs $args
    }
    "4" {
      $file   = Read-Default "URL_FILE" "./url.env"
      $iter   = Read-Default "ITERATIONS" "1"
      $shared = Read-Default "SHARED_VUS (0 = 1 VU per URL, >0 = worker pool shared-iterations)" "0"
      $delay  = Read-Default "DELAY antar VU (misal 0s atau 1s)" "0s"
      $to     = Read-Default "TIMEOUT" "60s"
      $args += @("-e", "MODE=multi", "-e", "URL_FILE=$file", "-e", "ITERATIONS=$iter", "-e", "SHARED_VUS=$shared", "-e", "DELAY=$delay", "-e", "TIMEOUT=$to")
      $args = Add-SimulationArgs $args
    }
    "5" {
      $file  = Read-Default "URL_FILE" "./url.env"
      $dur   = Read-Default "DURATION" "60s"
      $delay = Read-Default "DELAY antar VU (misal 0s atau 1s)" "0s"
      $to    = Read-Default "TIMEOUT" "30s"
      $args += @("-e", "MODE=multi", "-e", "URL_FILE=$file", "-e", "DURATION=$dur", "-e", "DELAY=$delay", "-e", "TIMEOUT=$to")
      $args = Add-SimulationArgs $args
    }
    "6" {
      $url = Read-Default "TARGET_URL" "https://www.example.com/"
      $vus = Read-Default "VUS" "100"
      $dur = Read-Default "DURATION" "30s"
      $to  = Read-Default "TIMEOUT" "30s"
      $args += @("-e", "MODE=vus", "-e", "TARGET_URL=$url", "-e", "VUS=$vus", "-e", "DURATION=$dur", "-e", "TIMEOUT=$to")
      $args = Add-SimulationArgs $args "mix" "true" "false"
    }
    "7" {
      $url = Read-Default "TARGET_URL" "https://www.example.com/"
      $vus = Read-Default "VUS" "50"
      $dur = Read-Default "DURATION" "30s"
      $to  = Read-Default "TIMEOUT" "30s"
      $args += @("-e", "MODE=vus", "-e", "TARGET_URL=$url", "-e", "VUS=$vus", "-e", "DURATION=$dur", "-e", "TIMEOUT=$to")
      $args = Add-SimulationArgs $args "default" "false" "true"
    }
    "8" {
      $url  = Read-Default "TARGET_URL" "http://localhost:3000/health"
      $vus  = Read-Default "VUS" "100"
      $dur  = Read-Default "DURATION" "30s"
      $json = Read-Default "File JSON Summary" "summary.json"
      $args += @("--summary-export=$json", "-e", "MODE=vus", "-e", "TARGET_URL=$url", "-e", "VUS=$vus", "-e", "DURATION=$dur")
      $args = Add-SimulationArgs $args
    }
    "9" {
      $url    = Read-Default "TARGET_URL (kosongkan jika pakai URL_FILE)" "https://www.example.com/"
      $file   = Read-Default "URL_FILE (kosongkan jika Single URL)" ""
      $stages = Read-Default "STAGES (target:durasi,...)" "50:20s,150:20s,300:20s,500:20s"
      $to     = Read-Default "TIMEOUT" "30s"
      $args += @("-e", "MODE=ramp", "-e", "STAGES=$stages", "-e", "TIMEOUT=$to")
      if ([string]::IsNullOrWhiteSpace($file)) {
        $args += @("-e", "TARGET_URL=$url")
      } else {
        $args += @("-e", "URL_FILE=$file")
      }
      $args = Add-SimulationArgs $args
    }
    default {
      Write-Host "Pilihan tidak valid." -ForegroundColor Yellow
      continue
    }
  }

  $args += $scriptPath
  Write-Host "`nMenjalankan: k6 $($args -join ' ')`n" -ForegroundColor Green
  try {
    & $k6 @args
  } finally {
    Remove-Item Env:HEADERS, Env:BODY -ErrorAction SilentlyContinue
  }
}
