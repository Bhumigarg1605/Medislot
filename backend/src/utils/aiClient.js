'use strict';

const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');

const RETRY_DELAYS_MS = [3000, 6000, 10000];
const TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);
const COLD_START_GRACE_MS = 48000;

function configuredTimeout(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value >= 1000 && value <= 180000 ? value : fallback;
}

function serviceError(message, status, code) {
  return Object.assign(new Error(message), { status, code });
}

function unavailableError(details = {}) {
  return Object.assign(serviceError('AI service is temporarily unavailable.', 503, 'AI_UNAVAILABLE'), details);
}

function parseJsonResponse(rawBody) {
  const text = String(rawBody || '').trim();
  if (!text) throw new SyntaxError('Empty response body');
  try { return JSON.parse(text); }
  catch (jsonError) {
    const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fenced) {
      try { return JSON.parse(fenced[1]); }
      catch { throw new SyntaxError('Invalid JSON inside Markdown fence'); }
    }
    // Parser messages can include excerpts of sensitive response bodies.
    throw new SyntaxError('Response is not valid JSON');
  }
}

function safeTargetUrl(target) {
  try {
    const url = new URL(target);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch { return '(invalid AI_SERVICE_URL)'; }
}

function targetUrl(path) {
  const base = process.env.AI_SERVICE_URL;
  if (!base) throw serviceError('AI service is not configured. Please contact support.', 503, 'AI_CONFIGURATION');
  try {
    const url = new URL(base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
    return `${base.replace(/\/+$/, '')}${path}`;
  } catch {
    throw serviceError('AI service is not configured correctly. Please contact support.', 503, 'AI_CONFIGURATION');
  }
}

function logFailure({ path, attempt, status, contentType, summary, retrying, waitMs }) {
  // Never include the request, response body, exception message or patient data.
  console.error('[MediSlot AI] Upstream failure', {
    path, attempt, status: status ?? null, contentType: contentType?.split(';')[0] || null,
    summary, retrying, ...(waitMs == null ? {} : { waitMs }),
  });
}

function networkSummary(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  const code = error?.cause?.code || error?.code;
  return ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(code)
    ? code : 'network error';
}

async function postToAI(path, payload, options = {}) {
  const target = targetUrl(path);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const sleep = options.sleep || delay;
  const now = options.now || (() => performance.now());
  const isRecommendation = path === '/recommend-doctors';
  // Recommendations have a local fallback. Bound this path independently of
  // the longer timeout used by other AI operations.
  const retryDelays = isRecommendation ? [1000] : RETRY_DELAYS_MS;
  const attemptTimeout = options.attemptTimeoutMs ?? (isRecommendation ? 6000 : configuredTimeout('AI_SERVICE_TIMEOUT_MS', 60000));
  const totalTimeout = options.timeoutMs ?? (isRecommendation
    ? Math.min(15000, configuredTimeout('AI_RECOMMENDATION_TIMEOUT_MS', 13000))
    : configuredTimeout('AI_SERVICE_TOTAL_TIMEOUT_MS', 90000));
  const started = now();
  const deadline = started + totalTimeout;
  const body = JSON.stringify(payload);

  let lastFailure = {};
  for (let index = 0; index <= retryDelays.length; index += 1) {
    const remaining = Math.floor(deadline - now());
    if (remaining <= 0) break;
    let status, contentType, summary, retryAfter;
    try {
      const response = await fetchImpl(target, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body, signal: AbortSignal.timeout(Math.max(1, Math.min(attemptTimeout, remaining))),
      });
      status = response.status;
      contentType = response.headers.get('content-type') || '';
      if (TRANSIENT_STATUSES.has(status) || (isRecommendation && status === 500)) {
        summary = `HTTP ${status}`;
        const seconds = Number(response.headers.get('retry-after'));
        if (Number.isFinite(seconds) && seconds > 0) retryAfter = Math.min(seconds * 1000, 30000);
        if (response.body) await response.body.cancel().catch(() => {});
      } else {
        const rawBody = await response.text();
        const html = /text\/html/i.test(contentType) || /^\s*(?:<!doctype html|<html|<head|<body)/i.test(rawBody);
        if (html && (status < 400 || status >= 500)) {
          summary = 'HTML proxy response';
        } else {
          let parsed;
          try { parsed = parseJsonResponse(rawBody); }
          catch {
            logFailure({ path, attempt: index + 1, status, contentType, summary: 'Invalid JSON response', retrying: false });
            throw Object.assign(serviceError('The AI service returned an invalid response.', 502, 'AI_INVALID_RESPONSE'), { upstreamStatus: status, contentType: contentType.split(';')[0] });
          }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            logFailure({ path, attempt: index + 1, status, contentType, summary: 'Unexpected JSON shape', retrying: false });
            throw Object.assign(serviceError('The AI service returned an unexpected response shape.', 502, 'AI_INVALID_RESPONSE'), { upstreamStatus: status, contentType: contentType.split(';')[0] });
          }
          return { status, body: parsed, contentType: contentType.split(';')[0] };
        }
      }
    } catch (error) {
      if (error.code === 'AI_INVALID_RESPONSE') throw error;
      summary = networkSummary(error);
    }

    const remainingForRetry = Math.floor(deadline - now());
    lastFailure = { upstreamStatus: status ?? null, contentType: contentType?.split(';')[0] || null, reason: summary, attempts: index + 1 };
    const canRetry = index < retryDelays.length && remainingForRetry > 1000;
    // Fast gateway failures otherwise exhaust all retries before Render finishes booting.
    const coldStartWait = !isRecommendation && index === 2 ? Math.max(0, COLD_START_GRACE_MS - (now() - started)) : 0;
    const waitMs = canRetry ? Math.max(retryDelays[index], retryAfter || 0, coldStartWait) : 0;
    const retrying = canRetry && waitMs + 1000 < remainingForRetry;
    logFailure({ path, attempt: index + 1, status, contentType, summary, retrying, waitMs: retrying ? Math.round(waitMs) : 0 });
    if (!retrying) break;
    await sleep(waitMs);
  }
  throw unavailableError(lastFailure);
}

// Authenticated callers trigger a single background health request per process.
let warmupPromise;
let lastWarmup = 0;
let warmupCooldown = 15000;
function warmAI() {
  if (warmupPromise) return warmupPromise;
  if (Date.now() - lastWarmup < warmupCooldown) return Promise.resolve();
  lastWarmup = Date.now();
  warmupCooldown = 15000;
  warmupPromise = Promise.resolve().then(async () => {
    try {
      const response = await fetch(targetUrl('/health'), {
        method: 'GET', signal: AbortSignal.timeout(configuredTimeout('AI_SERVICE_TIMEOUT_MS', 60000)),
      });
      if (!response.ok) {
        console.error('[MediSlot AI] Warm-up failed', { status: response.status, contentType: response.headers.get('content-type')?.split(';')[0] || null });
      } else {
        warmupCooldown = 120000;
      }
      if (response.body) await response.body.cancel().catch(() => {});
    } catch (error) {
      console.error('[MediSlot AI] Warm-up failed', { summary: networkSummary(error) });
    }
  }).finally(() => { warmupPromise = undefined; });
  return warmupPromise;
}

module.exports = { postToAI, parseJsonResponse, safeTargetUrl, warmAI };
