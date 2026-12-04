#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="$SCRIPT_DIR/load-test.js"

if ! command -v k6 >/dev/null 2>&1; then
  echo "ERROR: k6 tidak ditemukan di PATH."
  exit 1
fi

read_default() {
  local prompt="$1"
  local def="$2"
  local val
  read -r -p "$prompt [$def]: " val
  if [[ -z "$val" ]]; then
    echo "$def"
  else
    echo "$val"
  fi
}

add_sim_args() {
  local def_ua="${1:-default}"
  local def_utm="${2:-false}"
  local def_bypass="${3:-false}"
  local def_rsc="${4:-false}"
  local ua utm bypass rsc
  ua=$(read_default "UA_MODE (default/desktop/mobile/mix)" "$def_ua")
  utm=$(read_default "SIMULATE_UTM (true/false)" "$def_utm")
  bypass=$(read_default "BYPASS_CACHE (true/false)" "$def_bypass")
  rsc=$(read_default "SIMULATE_RSC (true/false - Next.js App Router)" "$def_rsc")
  ARGS+=(-e "UA_MODE=$ua" -e "SIMULATE_UTM=$utm" -e "BYPASS_CACHE=$bypass" -e "SIMULATE_RSC=$rsc")
}

while true; do
  echo ""
  echo "===================================================="
  echo "              QA IDN - K6 LOAD TEST                 "
  echo "===================================================="
  echo "1. Single URL - Constant VUs (Concurrency Test)"
  echo "2. Single URL - Target RPS (Throughput Test)"
  echo "3. Single URL - POST/Custom dengan Header & Body JSON"
  echo "4. Multi URL (File .env) - 1 VU = 1 URL (1x / N Iterasi)"
  echo "5. Multi URL (File .env) - 1 VU = 1 URL (Loop Durasi)"
  echo "6. Uji Cache Breaking News (Mix UA + ?utm_source)"
  echo "7. Uji Bypass CloudFront Langsung ke Backend (?cb=...)"
  echo "8. Single URL + Export JSON Summary (--summary-export)"
  echo "9. Ramp-Up / Breakpoint Test (Naik Bertahap via STAGES)"
  echo "0. Keluar"
  echo "----------------------------------------------------"

  read -r -p "Pilih menu [0-9]: " choice
  [[ "$choice" == "0" ]] && break

  ARGS=("run")

  case "$choice" in
    1)
      url=$(read_default "TARGET_URL" "https://www.example.com/")
      vus=$(read_default "VUS" "300")
      dur=$(read_default "DURATION" "60s")
      to=$(read_default "TIMEOUT" "60s")
      ARGS+=(-e "MODE=vus" -e "TARGET_URL=$url" -e "VUS=$vus" -e "DURATION=$dur" -e "TIMEOUT=$to")
      add_sim_args
      ;;
    2)
      url=$(read_default "TARGET_URL" "https://www.example.com/")
      rps=$(read_default "TARGET_RPS" "1000")
      vus=$(read_default "VUS (preAllocated)" "200")
      max=$(read_default "MAX_VUS" "1500")
      dur=$(read_default "DURATION" "60s")
      to=$(read_default "TIMEOUT" "60s")
      ARGS+=(-e "MODE=rps" -e "TARGET_URL=$url" -e "TARGET_RPS=$rps" -e "VUS=$vus" -e "MAX_VUS=$max" -e "DURATION=$dur" -e "TIMEOUT=$to")
      add_sim_args
      ;;
    3)
      url=$(read_default "TARGET_URL" "https://example.com/api/login")
      method=$(read_default "METHOD" "POST")
      hdrs=$(read_default "HEADERS (JSON)" '{"Content-Type":"application/json"}')
      body=$(read_default "BODY (JSON)" '{"username":"test","password":"123"}')
      vus=$(read_default "VUS" "100")
      dur=$(read_default "DURATION" "20s")
      to=$(read_default "TIMEOUT" "30s")
      ARGS+=(-e "MODE=vus" -e "TARGET_URL=$url" -e "METHOD=$method" -e "HEADERS=$hdrs" -e "BODY=$body" -e "VUS=$vus" -e "DURATION=$dur" -e "TIMEOUT=$to")
      add_sim_args
      ;;
    4)
      file=$(read_default "URL_FILE" "./url.env")
      iter=$(read_default "ITERATIONS" "1")
      shared=$(read_default "SHARED_VUS (0 = 1 VU per URL, >0 = worker pool shared-iterations)" "0")
      delay=$(read_default "DELAY antar VU (misal 0s atau 1s)" "0s")
      to=$(read_default "TIMEOUT" "60s")
      ARGS+=(-e "MODE=multi" -e "URL_FILE=$file" -e "ITERATIONS=$iter" -e "SHARED_VUS=$shared" -e "DELAY=$delay" -e "TIMEOUT=$to")
      add_sim_args
      ;;
    5)
      file=$(read_default "URL_FILE" "./url.env")
      dur=$(read_default "DURATION" "60s")
      delay=$(read_default "DELAY antar VU (misal 0s atau 1s)" "0s")
      to=$(read_default "TIMEOUT" "30s")
      ARGS+=(-e "MODE=multi" -e "URL_FILE=$file" -e "DURATION=$dur" -e "DELAY=$delay" -e "TIMEOUT=$to")
      add_sim_args
      ;;
    6)
      url=$(read_default "TARGET_URL" "https://www.example.com/")
      vus=$(read_default "VUS" "100")
      dur=$(read_default "DURATION" "30s")
      to=$(read_default "TIMEOUT" "30s")
      ARGS+=(-e "MODE=vus" -e "TARGET_URL=$url" -e "VUS=$vus" -e "DURATION=$dur" -e "TIMEOUT=$to")
      add_sim_args "mix" "true" "false"
      ;;
    7)
      url=$(read_default "TARGET_URL" "https://www.example.com/")
      vus=$(read_default "VUS" "50")
      dur=$(read_default "DURATION" "30s")
      to=$(read_default "TIMEOUT" "30s")
      ARGS+=(-e "MODE=vus" -e "TARGET_URL=$url" -e "VUS=$vus" -e "DURATION=$dur" -e "TIMEOUT=$to")
      add_sim_args "default" "false" "true"
      ;;
    8)
      url=$(read_default "TARGET_URL" "http://localhost:3000/health")
      vus=$(read_default "VUS" "100")
      dur=$(read_default "DURATION" "30s")
      json=$(read_default "File JSON Summary" "summary.json")
      ARGS+=("--summary-export=$json" -e "MODE=vus" -e "TARGET_URL=$url" -e "VUS=$vus" -e "DURATION=$dur")
      add_sim_args
      ;;
    9)
      url=$(read_default "TARGET_URL (kosongkan jika pakai URL_FILE)" "https://www.example.com/")
      file=$(read_default "URL_FILE (kosongkan jika Single URL)" "")
      stages=$(read_default "STAGES (target:durasi,...)" "50:20s,150:20s,300:20s,500:20s")
      to=$(read_default "TIMEOUT" "30s")
      ARGS+=(-e "MODE=ramp" -e "STAGES=$stages" -e "TIMEOUT=$to")
      if [[ -z "$file" ]]; then
        ARGS+=(-e "TARGET_URL=$url")
      else
        ARGS+=(-e "URL_FILE=$file")
      fi
      add_sim_args
      ;;
    *)
      echo "Pilihan tidak valid."
      continue
      ;;
  esac

  ARGS+=("$SCRIPT_PATH")
  echo ""
  echo "Menjalankan: k6 ${ARGS[*]}"
  echo ""
  k6 "${ARGS[@]}"
done
