# Load Test Kit (k6 Lokal - 100% Gratis / Open Source)

Project ini menggunakan **Grafana k6 Open Source** yang dijalankan langsung di mesin lokal (Windows) maupun server **AWS EC2 (Ubuntu)** tanpa biaya cloud.

> **Penting:** Jalankan load test hanya pada endpoint milik Anda sendiri atau yang sudah memiliki izin resmi.

## 1. Struktur File

- `load-test.js` — Script k6 terpadu (mendukung Single URL *Brute VUs/RPS*, Multi URL dari file `.env`, simulasi *Breaking News* `UA_MODE` + `?utm_source`, *Bypass Cache*, serta laporan detail + log otomatis `reports-load-YYYYMMDD-HHmmss.log`).
- `start.bat` — Launcher **1-klik** untuk Windows (otomatis menjalankan `menu.ps1` tanpa error `ExecutionPolicy`).
- `menu.ps1` — Menu interaktif PowerShell untuk Windows.
- `menu.sh` — Menu interaktif Bash untuk Ubuntu EC2.
- `url.env` — Daftar URL target untuk mode Multi URL (`1 VU = 1 URL`).

## 2. Instalasi k6 (Gratis)

### Windows
```powershell
winget install k6 --source winget
```
Atau via Chocolatey: `choco install k6`. Verifikasi dengan `k6 version`.

### Ubuntu EC2
```bash
sudo gpg -k
sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" | sudo tee /etc/apt/sources.list.d/k6.list
sudo apt-get update && sudo apt-get install k6 -y
```

## 3. Cara Menjalankan (Menu Interaktif)

- **Windows:** Double-click `start.bat` dari Windows Explorer, atau jalankan `.\start.bat` di terminal.
- **Ubuntu EC2:** Jalankan `bash menu.sh` di folder `load-test-k6`.

Menu interaktif mencakup:
1. Single URL — Constant VUs (*Concurrency Test*)
2. Single URL — Target RPS (*Throughput Test*)
3. Single URL — `POST`/Custom dengan Header & Body JSON
4. Multi URL (`.env`) — 1 VU = 1 URL (`1x` / N Iterasi)
5. Multi URL (`.env`) — 1 VU = 1 URL (Loop Durasi)
6. Uji Cache *Breaking News* (`UA_MODE=mix` + `?utm_source=...`)
7. Uji *Bypass* CloudFront langsung ke Backend (`?cb=...`)
8. Single URL + Export JSON Summary (`--summary-export`)
9. Ramp-Up / Breakpoint Test (Naik bertahap via `STAGES`)

## 4. Contoh Perintah Manual (`k6 run`)

### Single URL — Constant VUs (`MODE=vus`, default)
```powershell
k6 run -e TARGET_URL="https://www.example.com/" -e VUS=300 -e DURATION="60s" -e TIMEOUT="60s" load-test.js
```

### Single URL — Target RPS (`MODE=rps`)
```powershell
k6 run -e MODE="rps" -e TARGET_URL="https://www.example.com/" -e TARGET_RPS=1000 -e VUS=200 -e MAX_VUS=1500 -e DURATION="60s" -e TIMEOUT="60s" load-test.js
```

### Single URL — `POST` dengan Header & Body JSON
```powershell
k6 run -e TARGET_URL="https://example.com/api/login" -e METHOD="POST" -e HEADERS='{"Content-Type":"application/json"}' -e BODY='{"username":"test","password":"123"}' -e VUS=100 -e DURATION="20s" load-test.js
```

### Multi URL (`1 VU = 1 URL`) dari `url.env` atau file lain
```powershell
# 1x per URL secara serentak
k6 run -e URL_FILE="./url.env" -e TIMEOUT="60s" load-test.js

# Diulang x kali per URL
k6 run -e URL_FILE="./url.env" -e ITERATIONS=5 -e TIMEOUT="60s" load-test.js

# Loop terus selama durasi tertentu
k6 run -e URL_FILE="./url.env" -e DURATION="60s" -e TIMEOUT="30s" load-test.js
```

### Simulasi *Breaking News* & Bypass Cache
```powershell
# Uji cache homepage dengan Mobile/Desktop UA (mix) & ?utm_source=...
k6 run -e TARGET_URL="https://www.example.com/" -e VUS=100 -e DURATION="30s" -e UA_MODE="mix" -e SIMULATE_UTM="true" load-test.js

# Paksa bypass cache CloudFront ke backend (?cb=...)
k6 run -e TARGET_URL="https://www.example.com/" -e VUS=50 -e DURATION="30s" -e BYPASS_CACHE="true" load-test.js
```

## 5. Daftar Environment Variable

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `TARGET_URL` | `http://localhost:3000/health` | URL endpoint target (mode Single URL) |
| `URL_FILE` | `""` | Path file daftar URL (otomatis mengaktifkan mode Multi URL) |
| `METHOD` | `GET` | HTTP method (`GET`, `POST`, `PUT`, `DELETE`, dll.) |
| `MODE` | `vus` | `vus`, `rps`, `multi`, `multi-shared`, atau `ramp` |
| `STAGES` | `""` | Tahap ramp-up (`50:20s,150:20s,300:20s,500:20s`) |
| `DELAY` | `""` | Jeda awal antar-VU (misal `1s` $\rightarrow$ VU 1=0s, VU 2=1s, dst.) |
| `VUS` | `200` | Jumlah VU (atau `preAllocatedVUs` pada mode `rps`) |
| `MAX_VUS` | `1000` | Batas maksimum VU pada mode `rps` |
| `TARGET_RPS` | `500` | Target request per detik pada mode `rps` |
| `DURATION` | `30s` (single) / `""` (multi) | Durasi tes (angka saja misal `60` otomatis jadi `60s`) |
| `ITERATIONS` | `1` | Jumlah iterasi per VU (mode Multi URL tanpa `DURATION`) |
| `SHARED_VUS` | `0` | Jumlah worker VU pada mode Multi URL (`shared-iterations`) untuk daftar URL besar |
| `TIMEOUT` | `10s` | Timeout per request (angka saja otomatis jadi detik) |
| `HEADERS` | `{}` | JSON string untuk custom HTTP headers |
| `BODY` | `null` | Request body (untuk `POST`/`PUT`/`PATCH`) |
| `UA_MODE` | `default` | `default`, `desktop`, `mobile`, atau `mix` (50:50 Desktop/Mobile) |
| `SIMULATE_UTM` | `false` | `true` untuk rotasi query tracking (`utm_source`, `fbclid`, `gclid`) guna menguji cache-key stripping |
| `SIMULATE_RSC` | `false` | `true` untuk mengirim header Next.js App Router (`rsc: 1`, `next-router-prefetch: 1`) |
| `BYPASS_CACHE` | `false` | `true` untuk menambahkan `?cb=...` guna mem-bypass CloudFront |
| `REPORT_FILE` | `reports-load-YYYYMMDD-HHmmss.log` | Nama/path file output log laporan |
