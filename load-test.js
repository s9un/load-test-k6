import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import exec from 'k6/execution';

const URL_FILE = __ENV.URL_FILE || '';
const TARGET_URL = __ENV.TARGET_URL || 'http://localhost:3000/health';
const REPORT_FILE = __ENV.REPORT_FILE || '';
const METHOD = (__ENV.METHOD || 'GET').toUpperCase();
const RAW_MODE = (__ENV.MODE || '').toLowerCase(); // 'vus' | 'rps' | 'multi'
const VUS = Number(__ENV.VUS || 200);
const MAX_VUS = Number(__ENV.MAX_VUS || 1000);
const TARGET_RPS = Number(__ENV.TARGET_RPS || 500);
function normalizeDuration(val, fallback) {
  const s = String(val || fallback).trim();
  if (!s) return '';
  return /^\d+(\.\d+)?$/.test(s) ? `${s}s` : s;
}

const DURATION = __ENV.DURATION ? normalizeDuration(__ENV.DURATION, '') : '';
const ITERATIONS = Number(__ENV.ITERATIONS || 1);
const TIMEOUT = normalizeDuration(__ENV.TIMEOUT, '10s');
const DELAY_RAW = __ENV.DELAY ? normalizeDuration(__ENV.DELAY, '') : '';
const STAGES_RAW = __ENV.STAGES || '';
const BODY = __ENV.BODY || null;
const UA_MODE = (__ENV.UA_MODE || 'default').toLowerCase(); // 'default' | 'desktop' | 'mobile' | 'mix'
const SIMULATE_UTM = (__ENV.SIMULATE_UTM || 'false').toLowerCase() === 'true';
const SIMULATE_RSC = (__ENV.SIMULATE_RSC || 'false').toLowerCase() === 'true';
const BYPASS_CACHE = (__ENV.BYPASS_CACHE || 'false').toLowerCase() === 'true';
const SHARED_VUS = Number(__ENV.SHARED_VUS || 0);

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

let HEADERS = {};
if (__ENV.HEADERS) {
  try {
    HEADERS = JSON.parse(__ENV.HEADERS);
  } catch (err) {
    throw new Error(`Invalid HEADERS JSON: ${err.message}`);
  }
}

const isMultiUrl = Boolean(URL_FILE) || RAW_MODE === 'multi' || RAW_MODE === 'multi-shared';
const effectiveUrlFile = URL_FILE || './url.env';

const urls = isMultiUrl
  ? open(effectiveUrlFile)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
  : [TARGET_URL];

if (urls.length === 0) {
  throw new Error(`Tidak ada URL yang ditemukan di ${effectiveUrlFile}`);
}

function parseDurationSec(durStr) {
  if (!durStr) return 0;
  const m = String(durStr).trim().match(/^(\d+(?:\.\d+)?)(ms|s|m|h)?$/i);
  if (!m) return 0;
  const num = Number(m[1]);
  const unit = (m[2] || 's').toLowerCase();
  if (unit === 'ms') return num / 1000;
  if (unit === 'm') return num * 60;
  if (unit === 'h') return num * 3600;
  return num;
}

function parseStages(raw, maxVusFallback) {
  if (raw) {
    return raw
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [t, d] = part.split(':').map((s) => s.trim());
        return { target: Number(t || 50), duration: normalizeDuration(d || '20s', '20s') };
      });
  }
  const top = maxVusFallback > 0 ? maxVusFallback : 500;
  return [
    { target: Math.max(1, Math.round(top * 0.1)), duration: '20s' },
    { target: Math.max(1, Math.round(top * 0.3)), duration: '20s' },
    { target: Math.max(1, Math.round(top * 0.6)), duration: '20s' },
    { target: top, duration: '20s' },
  ];
}

const delaySec = parseDurationSec(DELAY_RAW);
const isRamp = RAW_MODE === 'ramp' || Boolean(STAGES_RAW);
const isSharedMulti = isMultiUrl && !DURATION && (RAW_MODE === 'multi-shared' || SHARED_VUS > 0);
const MODE = isRamp
  ? 'ramp'
  : isSharedMulti
  ? 'multi-shared'
  : isMultiUrl
  ? DURATION
    ? 'multi-duration'
    : 'multi-once'
  : RAW_MODE || 'vus';
const effectiveDuration = DURATION || '30s';
const rampStages = isRamp ? parseStages(STAGES_RAW, MAX_VUS) : [];

const degradedCounter = new Counter('lt_degraded');
const err403Counter = new Counter('lt_err_403');
const err429Counter = new Counter('lt_err_429');
const err4xxOtherCounter = new Counter('lt_err_4xx_other');
const err500Counter = new Counter('lt_err_500');
const err502504Counter = new Counter('lt_err_502_504');
const err5xxOtherCounter = new Counter('lt_err_5xx_other');

const POP_KEYS = ['CGK', 'SIN', 'JED', 'IAD', 'NRT', 'HKG', 'KUL', 'BOM', 'SYD', 'FRA', 'LHR', 'SFO', 'OTHER', 'NONE'];
const popCounters = {};
POP_KEYS.forEach((k) => {
  popCounters[k] = new Counter(`lt_pop_${k.toLowerCase()}`);
});

const urlMetrics = urls.map((_, idx) => ({
  total: new Counter(`url_${idx}_total`),
  cache: new Counter(`url_${idx}_cache`),
  refresh: new Counter(`url_${idx}_refresh`),
  origin: new Counter(`url_${idx}_origin`),
  degraded: new Counter(`url_${idx}_degraded`),
  netErr: new Counter(`url_${idx}_net_err`),
  err403: new Counter(`url_${idx}_err_403`),
  err429: new Counter(`url_${idx}_err_429`),
  err500: new Counter(`url_${idx}_err_500`),
  err503: new Counter(`url_${idx}_err_503`),
  httpErr: new Counter(`url_${idx}_http_err`),
  uaDesktop: new Counter(`url_${idx}_ua_desktop`),
  uaMobile: new Counter(`url_${idx}_ua_mobile`),
}));

let scenarios;
if (MODE === 'ramp') {
  scenarios = {
    ramp_breakpoint: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: rampStages,
      gracefulRampDown: '10s',
    },
  };
} else if (MODE === 'multi-shared') {
  const workerVUs = SHARED_VUS > 0 ? SHARED_VUS : VUS;
  const totalIters = urls.length * ITERATIONS;
  scenarios = {
    multi_url_shared: {
      executor: 'shared-iterations',
      vus: workerVUs,
      iterations: totalIters,
      maxDuration: `${Math.max(600, Math.ceil(totalIters * 5))}s`,
    },
  };
} else if (MODE === 'multi-duration') {
  scenarios = {
    multi_url_duration: {
      executor: 'constant-vus',
      vus: urls.length,
      duration: DURATION,
    },
  };
} else if (MODE === 'multi-once') {
  const maxDurSec = Math.max(600, Math.ceil(urls.length * delaySec * ITERATIONS + 120));
  scenarios = {
    multi_url_iterations: {
      executor: 'per-vu-iterations',
      vus: urls.length,
      iterations: ITERATIONS,
      maxDuration: `${maxDurSec}s`,
    },
  };
} else if (MODE === 'rps') {
  scenarios = {
    brute_rps: {
      executor: 'constant-arrival-rate',
      rate: TARGET_RPS,
      timeUnit: '1s',
      duration: effectiveDuration,
      preAllocatedVUs: VUS,
      maxVUs: MAX_VUS,
    },
  };
} else {
  scenarios = {
    brute_vus: {
      executor: 'constant-vus',
      vus: VUS,
      duration: effectiveDuration,
    },
  };
}

export const options = {
  scenarios,
  discardResponseBodies: true,
  noConnectionReuse: false,
  thresholds: {
    http_req_failed: ['rate<0.05'],
  },
};

function getHeaderCaseInsensitive(headers, targetName) {
  if (!headers) return '';
  const lowerTarget = targetName.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lowerTarget) {
      const val = headers[key];
      return Array.isArray(val) ? val.join(', ') : String(val);
    }
  }
  return '';
}

function classifyCache(headers) {
  const candidates = [
    getHeaderCaseInsensitive(headers, 'x-cache'),
    getHeaderCaseInsensitive(headers, 'cf-cache-status'),
    getHeaderCaseInsensitive(headers, 'x-cache-status'),
    getHeaderCaseInsensitive(headers, 'x-proxy-cache'),
  ]
    .filter(Boolean)
    .join(' | ');

  if (!candidates) return 'origin';
  if (/refreshhit/i.test(candidates)) return 'refresh';
  if (/miss|bypass|dynamic|expired/i.test(candidates)) return 'origin';
  return /\bhit\b/i.test(candidates) ? 'cache' : 'origin';
}

function buildTargetUrl(baseUrl) {
  const params = [];
  if (SIMULATE_UTM) {
    const slot = (__VU + __ITER) % 3;
    if (slot === 0) params.push(`utm_source=breaking_${__VU}_${__ITER}`);
    else if (slot === 1) params.push(`fbclid=IwAR_${__VU}_${__ITER}`);
    else params.push(`gclid=Cj0K_${__VU}_${__ITER}`);
  }
  if (BYPASS_CACHE) {
    params.push(`cb=${__VU}_${__ITER}_${Date.now()}`);
  }
  if (params.length === 0) return baseUrl;
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}${params.join('&')}`;
}

function buildHeaders() {
  const h = Object.assign({}, HEADERS);
  let uaType = 'default';
  if (UA_MODE === 'desktop') {
    h['User-Agent'] = DESKTOP_UA;
    uaType = 'desktop';
  } else if (UA_MODE === 'mobile') {
    h['User-Agent'] = MOBILE_UA;
    uaType = 'mobile';
  } else if (UA_MODE === 'mix') {
    if ((__VU + __ITER) % 2 === 0) {
      h['User-Agent'] = DESKTOP_UA;
      uaType = 'desktop';
    } else {
      h['User-Agent'] = MOBILE_UA;
      uaType = 'mobile';
    }
  }
  if (SIMULATE_RSC) {
    h['rsc'] = '1';
    h['next-router-prefetch'] = '1';
  }
  return { headers: h, uaType };
}

function recordPop(headers) {
  const pop = getHeaderCaseInsensitive(headers, 'x-amz-cf-pop');
  if (!pop) {
    popCounters.NONE.add(1);
    return 'none';
  }
  const prefix = pop.slice(0, 3).toUpperCase();
  if (popCounters[prefix]) {
    popCounters[prefix].add(1);
  } else {
    popCounters.OTHER.add(1);
  }
  return pop;
}

export default function () {
  if (delaySec > 0 && __ITER === 0 && MODE !== 'multi-shared') {
    sleep((__VU - 1) * delaySec);
  }

  const idx =
    MODE === 'multi-shared'
      ? exec.scenario.iterationInTest % urls.length
      : isMultiUrl
      ? (__VU - 1) % urls.length
      : 0;
  const reqUrl = buildTargetUrl(urls[idx]);
  const { headers, uaType } = buildHeaders();

  const res = http.request(METHOD, reqUrl, isMultiUrl ? null : BODY, {
    headers,
    timeout: TIMEOUT,
  });

  const isSuccess = check(res, {
    'status 2xx/3xx': (r) => r.status >= 200 && r.status < 400,
  });

  const pop = recordPop(res.headers);
  urlMetrics[idx].total.add(1, { pop });
  if (uaType === 'desktop') urlMetrics[idx].uaDesktop.add(1);
  else if (uaType === 'mobile') urlMetrics[idx].uaMobile.add(1);

  if (!isSuccess) {
    if (res.status === 0) {
      urlMetrics[idx].netErr.add(1);
    } else {
      urlMetrics[idx].httpErr.add(1);
      if (res.status === 500) {
        urlMetrics[idx].err500.add(1);
        err500Counter.add(1);
      } else if (res.status === 503) {
        urlMetrics[idx].err503.add(1);
        err502504Counter.add(1);
      } else if (res.status === 403) {
        urlMetrics[idx].err403.add(1);
        err403Counter.add(1);
      } else if (res.status === 429) {
        urlMetrics[idx].err429.add(1);
        err429Counter.add(1);
      } else if (res.status >= 400 && res.status < 500) {
        err4xxOtherCounter.add(1);
      } else if (res.status === 502 || res.status === 504) {
        err502504Counter.add(1);
      } else if (res.status >= 500) {
        err5xxOtherCounter.add(1);
      }
    }
  } else {
    if (getHeaderCaseInsensitive(res.headers, 'x-degraded') === '1') {
      degradedCounter.add(1);
      urlMetrics[idx].degraded.add(1);
    }
    const cacheType = classifyCache(res.headers);
    if (cacheType === 'cache') urlMetrics[idx].cache.add(1);
    else if (cacheType === 'refresh') urlMetrics[idx].refresh.add(1);
    else urlMetrics[idx].origin.add(1);
  }
}

function metricCount(data, name) {
  return data.metrics[name] && data.metrics[name].values ? data.metrics[name].values.count : 0;
}

function formatMs(val) {
  return typeof val === 'number' ? `${val.toFixed(2)}ms` : '-';
}

function formatTimestamp(date) {
  const wib = new Date(date.getTime() + 7 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${wib.getUTCFullYear()}${pad(wib.getUTCMonth() + 1)}${pad(wib.getUTCDate())}-${pad(
    wib.getUTCHours()
  )}${pad(wib.getUTCMinutes())}${pad(wib.getUTCSeconds())}`;
}

function formatWibDateTime(date) {
  const wib = new Date(date.getTime() + 7 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${wib.getUTCFullYear()}-${pad(wib.getUTCMonth() + 1)}-${pad(wib.getUTCDate())} ${pad(
    wib.getUTCHours()
  )}:${pad(wib.getUTCMinutes())}:${pad(wib.getUTCSeconds())} WIB (GMT+7)`;
}

function formatBytesPerReq(bytes, reqs) {
  if (!reqs || reqs <= 0) return '0 KB';
  const avgBytes = bytes / reqs;
  if (avgBytes >= 1024 * 1024) return `${(avgBytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(avgBytes / 1024).toFixed(1)} KB`;
}

export function handleSummary(data) {
  const totalVUs =
    (data.metrics.vus_max && data.metrics.vus_max.values && data.metrics.vus_max.values.max) ||
    (isMultiUrl ? urls.length : VUS);
  const totalReqs =
    (data.metrics.http_reqs && data.metrics.http_reqs.values && data.metrics.http_reqs.values.count) ||
    0;
  const rps =
    (data.metrics.http_reqs && data.metrics.http_reqs.values && data.metrics.http_reqs.values.rate) ||
    0;
  const failRate =
    (data.metrics.http_req_failed &&
      data.metrics.http_req_failed.values &&
      data.metrics.http_req_failed.values.rate) ||
    0;
  const dur = (data.metrics.http_req_duration && data.metrics.http_req_duration.values) || {};
  const wait = (data.metrics.http_req_waiting && data.metrics.http_req_waiting.values) || {};
  const recv = (data.metrics.http_req_receiving && data.metrics.http_req_receiving.values) || {};
  const dataRecvBytes =
    (data.metrics.data_received &&
      data.metrics.data_received.values &&
      data.metrics.data_received.values.count) ||
    0;
  const dataRecvMB = dataRecvBytes / (1024 * 1024);
  const actualDurationSec =
    (data.state && data.state.testRunDurationMs ? data.state.testRunDurationMs / 1000 : 0) ||
    (rps > 0 ? totalReqs / rps : 0);
  const mbPerSec = actualDurationSec > 0 ? dataRecvMB / actualDurationSec : 0;
  const mbps = mbPerSec * 8;

  const httpBreakdown = [];
  const c403 = metricCount(data, 'lt_err_403');
  const c429 = metricCount(data, 'lt_err_429');
  const c4xx = metricCount(data, 'lt_err_4xx_other');
  const c500 = metricCount(data, 'lt_err_500');
  const c502 = metricCount(data, 'lt_err_502_504');
  const c5xx = metricCount(data, 'lt_err_5xx_other');
  if (c403 > 0) httpBreakdown.push(`403: ${c403}x`);
  if (c429 > 0) httpBreakdown.push(`429: ${c429}x`);
  if (c4xx > 0) httpBreakdown.push(`4xx lain: ${c4xx}x`);
  if (c500 > 0) httpBreakdown.push(`500: ${c500}x`);
  if (c502 > 0) httpBreakdown.push(`502/503/504: ${c502}x`);
  if (c5xx > 0) httpBreakdown.push(`5xx lain: ${c5xx}x`);
  const httpBreakdownStr = httpBreakdown.length > 0 ? ` [${httpBreakdown.join(', ')}]` : '';

  let urlCacheCount = 0;
  let urlRefreshCount = 0;
  let urlOriginCount = 0;
  let urlMixedCount = 0;
  let urlFailedCount = 0;
  let totalNetErr = 0;
  let totalHttpErr = 0;

  const successEntries = [];
  const failedEntries = [];

  urls.forEach((url, idx) => {
    const total = metricCount(data, `url_${idx}_total`);
    const cache = metricCount(data, `url_${idx}_cache`);
    const refresh = metricCount(data, `url_${idx}_refresh`);
    const origin = metricCount(data, `url_${idx}_origin`);
    const netErr = metricCount(data, `url_${idx}_net_err`);
    const httpErr = metricCount(data, `url_${idx}_http_err`);
    const err403 = metricCount(data, `url_${idx}_err_403`);
    const err429 = metricCount(data, `url_${idx}_err_429`);
    const err500 = metricCount(data, `url_${idx}_err_500`);
    const err503 = metricCount(data, `url_${idx}_err_503`);
    const degraded = metricCount(data, `url_${idx}_degraded`);
    const uaDesktop = metricCount(data, `url_${idx}_ua_desktop`);
    const uaMobile = metricCount(data, `url_${idx}_ua_mobile`);
    const failed = netErr + httpErr;

    totalNetErr += netErr;
    totalHttpErr += httpErr;

    let sourceLabel = 'TIDAK ADA HIT';
    if (failed === total && total > 0) {
      sourceLabel = 'FAILED';
      urlFailedCount += 1;
    } else if (failed > 0) {
      sourceLabel = `PARSIAL GAGAL (${cache} Cache, ${refresh} RefreshHit, ${origin} Backend, ${failed} Gagal)`;
      urlMixedCount += 1;
    } else if (cache > 0 && refresh === 0 && origin === 0) {
      sourceLabel = 'CACHE';
      urlCacheCount += 1;
    } else if (refresh > 0 && cache === 0 && origin === 0) {
      sourceLabel = 'REFRESH HIT (ORIGIN)';
      urlRefreshCount += 1;
    } else if (origin > 0 && cache === 0 && refresh === 0) {
      sourceLabel = 'BACKEND / ORIGIN';
      urlOriginCount += 1;
    } else if (cache > 0 || refresh > 0 || origin > 0) {
      sourceLabel = `CAMPURAN (${cache} Cache, ${refresh} RefreshHit, ${origin} Backend)`;
      urlMixedCount += 1;
    }

    const errDetail = [];
    if (netErr > 0) errDetail.push(`${netErr} Timeout/Net`);
    if (httpErr > 0) {
      const codeParts = [];
      if (err403 > 0) codeParts.push(`403: ${err403}x`);
      if (err429 > 0) codeParts.push(`429: ${err429}x`);
      if (err500 > 0) codeParts.push(`500: ${err500}x`);
      if (err503 > 0) codeParts.push(`503: ${err503}x`);
      const otherHttp = httpErr - err403 - err429 - err500 - err503;
      if (otherHttp > 0) codeParts.push(`lain: ${otherHttp}x`);
      errDetail.push(`${httpErr} HTTP [${codeParts.join(', ')}]`);
    }
    const errSuffix = errDetail.length > 0 ? ` (${errDetail.join(', ')})` : '';
    const vuPerUrl = MODE === 'multi-shared' ? `shared(${totalVUs})` : isMultiUrl ? 1 : totalVUs;
    const uaInfo =
      uaDesktop > 0 || uaMobile > 0
        ? ` | UA: Desktop ${uaDesktop}x, Mobile ${uaMobile}x`
        : '';
    const degInfo = degraded > 0 ? ` | Degraded: ${degraded}x` : '';

    const entryText = [
      `[${idx + 1}] ${url}`,
      `    Percobaan: ${total}x | VU: ${vuPerUrl}${uaInfo} | Cache: ${cache}x | RefreshHit: ${refresh}x | Backend: ${origin}x${degInfo} | Gagal: ${failed}x${errSuffix} | Status: ${sourceLabel}`,
    ].join('\n');

    if (cache > 0 || refresh > 0 || origin > 0) {
      successEntries.push(entryText);
    } else {
      failedEntries.push(entryText);
    }
  });

  const now = new Date();
  const totalDegraded = metricCount(data, 'lt_degraded');
  const popParts = POP_KEYS.map((k) => {
    const cnt = metricCount(data, `lt_pop_${k.toLowerCase()}`);
    return cnt > 0 ? `${k}: ${cnt}x` : null;
  }).filter(Boolean);
  const popSummary = popParts.length > 0 ? popParts.join(' | ') : '-';

  const modeLabel =
    MODE === 'ramp'
      ? `RAMP-UP (${rampStages.map((s) => `${s.target}:${s.duration}`).join(' -> ')})`
      : MODE === 'multi-shared'
      ? `MULTI-SHARED (${SHARED_VUS || VUS} VU -> ${urls.length} URL x ${ITERATIONS}x)`
      : MODE === 'multi-duration'
      ? `MULTI-DURATION (${DURATION})`
      : MODE === 'multi-once'
      ? `MULTI-ITERATIONS (${ITERATIONS}x${delaySec > 0 ? `, DELAY=${DELAY_RAW}` : ''})`
      : MODE === 'rps'
      ? `BRUTE-RPS (${TARGET_RPS} req/s, ${effectiveDuration})`
      : `BRUTE-VUS (${VUS} VU, ${effectiveDuration})`;

  const lines = [];

  if (successEntries.length > 0) {
    lines.push('');
    lines.push('--------------------------------------------------------------------');
    lines.push(`              URL SUKSES / PARSIAL (${successEntries.length} URL)`);
    lines.push('--------------------------------------------------------------------');
    lines.push(...successEntries);
  }

  if (failedEntries.length > 0) {
    lines.push('');
    lines.push('--------------------------------------------------------------------');
    lines.push(`                   URL GAGAL (${failedEntries.length} URL)`);
    lines.push('--------------------------------------------------------------------');
    lines.push(...failedEntries);
  }

  lines.push('');
  lines.push('====================================================================');
  lines.push('                    RINGKASAN HASIL LOAD TEST                       ');
  lines.push('====================================================================');
  lines.push(`Waktu Selesai     : ${formatWibDateTime(now)}`);
  lines.push(`Mode              : ${modeLabel} (${METHOD}) | Aktual ${actualDurationSec.toFixed(1)}s`);
  lines.push(`Simulasi          : UA=${UA_MODE} | UTM/Tracking=${SIMULATE_UTM} | RSC=${SIMULATE_RSC} | BYPASS=${BYPASS_CACHE}`);
  lines.push(`Total URL diuji   : ${urls.length}`);
  lines.push(`Total VU dipakai  : ${totalVUs} VU`);
  lines.push(`Total Request     : ${totalReqs} (${rps.toFixed(2)} req/s)`);
  lines.push(`Error Rate        : ${(failRate * 100).toFixed(2)}%`);
  lines.push(`Degraded (200 OK) : ${totalDegraded}x (header X-Degraded: 1)`);
  lines.push(`CloudFront POP    : ${popSummary}`);
  lines.push(
    `Ringkasan URL     : ${urlCacheCount} Cache | ${urlRefreshCount} RefreshHit | ${urlOriginCount} Backend | ${urlMixedCount} Campuran/Parsial | ${urlFailedCount} Gagal Total`
  );
  lines.push(
    `Detail Kegagalan  : ${totalNetErr} Timeout/Network | ${totalHttpErr} HTTP 4xx/5xx${httpBreakdownStr}`
  );
  lines.push(
    `Response Time     : avg=${formatMs(dur.avg)} | med=${formatMs(dur.med)} | p(90)=${formatMs(
      dur['p(90)']
    )} | p(95)=${formatMs(dur['p(95)'])} | max=${formatMs(dur.max)}`
  );
  lines.push(
    `Server TTFB (Wait): avg=${formatMs(wait.avg)} | med=${formatMs(wait.med)} | p(95)=${formatMs(
      wait['p(95)']
    )} | max=${formatMs(wait.max)}`
  );
  lines.push(
    `Download Time     : avg=${formatMs(recv.avg)} | med=${formatMs(recv.med)} | p(95)=${formatMs(
      recv['p(95)']
    )} | max=${formatMs(recv.max)}`
  );
  lines.push(
    `Data & Bandwidth  : ${dataRecvMB.toFixed(2)} MB (avg ${formatBytesPerReq(
      dataRecvBytes,
      totalReqs
    )}/req) | Speed: ${mbPerSec.toFixed(2)} MB/s (~${mbps.toFixed(1)} Mbps)`
  );
  lines.push('====================================================================');
  lines.push('');
  lines.push('--------------------------------------------------------------------');
  lines.push('                     KETERANGAN ISTILAH REPORT                      ');
  lines.push('--------------------------------------------------------------------');
  lines.push('Istilah             | Keterangan');
  lines.push('--------------------+-----------------------------------------------');
  lines.push('Mode                | BRUTE-VUS/RPS, RAMP, MULTI-ITERATIONS/DURATION/SHARED (.env)');
  lines.push('SHARED_VUS          | Jumlah worker VU tetap untuk membagi rata ribuan URL di .env');
  lines.push('DELAY               | Jeda antar-VU saat mulai (misal 1s -> VU 1=0s, VU 2=1s, dst.)');
  lines.push('Simulasi            | Opsi aktif: UA_MODE, SIMULATE_UTM, SIMULATE_RSC, BYPASS_CACHE');
  lines.push('UA_MODE=default     | Pakai User-Agent bawaan k6 (atau dari HEADERS custom)');
  lines.push('UA_MODE=desktop     | Semua request memakai User-Agent Desktop (Chrome Windows)');
  lines.push('UA_MODE=mobile      | Semua request memakai User-Agent Mobile (Safari iPhone)');
  lines.push('UA_MODE=mix         | Bergantian 50% Desktop & 50% Mobile tiap VU/iterasi');
  lines.push('SIMULATE_UTM        | Acak ?utm_source / ?fbclid / ?gclid (uji fragmentasi cache)');
  lines.push('SIMULATE_RSC        | Tambah header rsc: 1 & next-router-prefetch: 1 (Next.js App Router)');
  lines.push('BYPASS_CACHE        | Tambah ?cb=... unik tiap request (paksa tembus ke backend)');
  lines.push('Degraded (200 OK)   | Sukses 200 OK tetapi konten parsial (header X-Degraded: 1)');
  lines.push('CloudFront POP      | Distribusi kode lokasi server edge CloudFront (x-amz-cf-pop)');
  lines.push('VU                  | Virtual User (jumlah pengguna paralel yang aktif)');
  lines.push('req/s (RPS)         | Requests per second (rata-rata request per detik)');
  lines.push('Error Rate          | Persentase request gagal (bukan status HTTP 2xx/3xx)');
  lines.push('Cache               | Hit langsung dari edge cache CDN (tanpa ke backend)');
  lines.push('RefreshHit          | Cache stale, CDN melakukan revalidasi ke backend');
  lines.push('Backend             | Cache Miss / tanpa header cache (tembus ke backend)');
  lines.push('Campuran / Parsial  | 1 URL mendapat kombinasi Cache/Backend atau ada Gagal');
  lines.push('Timeout/Net         | Gagal koneksi, DNS, atau melewati batas TIMEOUT');
  lines.push('HTTP 4xx/5xx        | Error dari server (403, 429, 500, 502/503/504, dll.)');
  lines.push('Response Time       | Total waktu request (TTFB + Download Time)');
  lines.push('avg / med / p90/p95 | Rata-rata / nilai tengah / 90% & 95% request tercepat');
  lines.push('Server TTFB (Wait)  | Waktu tunggu hingga byte pertama diterima dari server');
  lines.push('Download Time       | Lama waktu mengunduh body setelah TTFB');
  lines.push('Data & Bandwidth    | Total data diterima, rata-rata/req, & kecepatan MB/s');
  lines.push('--------------------------------------------------------------------');
  lines.push('');

  const reportFileName = REPORT_FILE || `reports-load-${formatTimestamp(now)}.log`;
  const reportText = lines.join('\n');

  return {
    stdout: reportText,
    [reportFileName]: reportText,
  };
}
