'use strict';

const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');

// The final pause gives a sleeping Render service time to boot even when
// its gateway returns 502 immediately on each of the first attempts.
const RETRY_DELAYS_MS = [3000, 6000, 42000];
const GATEWAY_STATUSES = new Set([502, 503, 504]);

function configuredTimeout(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value >= 1000 && value <= 180000 ? value : fallback;
}

function wakingUpError() {
  return Object.assign(new Error('The AI service may be waking up. Please try again in a few seconds.'), { status: 503 });
}

function parseJsonResponse(rawBody) {
  const text = String(rawBody || '').trim();
  if (!text) throw new SyntaxError('AI service returned an empty response body');
  try { return JSON.parse(text); }
  catch (jsonError) {
    // Tolerate model or proxy layers that fence valid JSON as Markdown.
    const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fenced) {
      try { return JSON.parse(fenced[1]); }
      catch (fenceError) { throw new SyntaxError(`JSON inside Markdown fence is invalid: ${fenceError.message}`); }
    }
    throw new SyntaxError(`Response is not JSON: ${jsonError.message}`);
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

function logResponseFailure({ path, target, status, contentType, rawBody, error }) {
  const diagnostic = {
    path,
    ...(status === 404 ? { method: 'POST', targetUrl: safeTargetUrl(target) } : {}),
    upstreamStatus: status,
    contentType: contentType || '(missing)',
    bodyBytes: Buffer.byteLength(rawBody || '', 'utf8'),
    parseError: error.message,
  };
  // Response previews are opt-in because assistant responses can contain
  // sensitive health details. Enable temporarily while diagnosing a deploy.
  if (process.env.AI_LOG_RAW_RESPONSES === 'true' && path === '/recommend-doctors') {
    diagnostic.rawResponsePreview = String(rawBody || '').slice(0, 2048);
  }
  console.error('[MediSlot AI] Invalid upstream response', diagnostic);
}

async function postToAI(path, payload, options = {}) {
  const baseUrl = process.env.AI_SERVICE_URL;
  if (!baseUrl) throw Object.assign(new Error('AI service is not configured'), { status: 503 });
  const target = `${baseUrl.replace(/\/+$/, '')}${path}`;
  try {
    const url = new URL(target);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
  } catch {
    throw Object.assign(new Error('AI service URL is not configured correctly'), { status: 503 });
  }
  const body = JSON.stringify(payload);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const sleep = options.sleep || delay;
  const now = options.now || (() => performance.now());
  const timeoutMs = options.timeoutMs ?? configuredTimeout('AI_REQUEST_TIMEOUT_MS', 65000);
  const attemptTimeoutMs = options.attemptTimeoutMs ?? configuredTimeout('AI_REQUEST_ATTEMPT_TIMEOUT_MS', 55000);
  const deadline = now() + timeoutMs;

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    const remaining = Math.floor(deadline - now());
    if (remaining <= 0) break;
    let response;
    let rawBody;
    let transient;
    try {
      response = await fetchImpl(target, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body, signal: AbortSignal.timeout(Math.max(1, Math.min(attemptTimeoutMs, remaining))),
      });
      if (GATEWAY_STATUSES.has(response.status)) {
        transient = `HTTP ${response.status}`;
        if (response.body) await response.body.cancel().catch(() => {});
      } else {
        rawBody = await response.text();
      }
    } catch (error) {
      transient = error.name === 'TimeoutError' || error.name === 'AbortError' ? 'timeout' : 'network error';
    }

    if (!transient) {
      const contentType = response.headers.get('content-type');
      if (response.status === 404) {
        console.error('[MediSlot AI] Upstream route returned 404', {
          method: 'POST', targetUrl: safeTargetUrl(target), upstreamStatus: response.status,
          contentType: contentType || '(missing)',
        });
      }
      let parsed;
      try { parsed = parseJsonResponse(rawBody); }
      catch (error) {
        const html = /text\/html/i.test(contentType || '') || /^\s*(?:<!doctype html|<html|<head|<body)/i.test(rawBody || '');
        if (html && (response.status < 400 || response.status >= 500)) {
          transient = 'HTML proxy response';
        } else {
          logResponseFailure({ path, target, status: response.status, contentType, rawBody, error });
          throw Object.assign(new Error(`AI service returned a non-JSON response (HTTP ${response.status})`), { status: 502 });
        }
      }
      if (!transient) {
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const error = new TypeError(`Expected a JSON object, received ${parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed}`);
          logResponseFailure({ path, target, status: response.status, contentType, rawBody, error });
          throw Object.assign(new Error(`AI service returned an unexpected JSON shape (HTTP ${response.status})`), { status: 502 });
        }
        return { status: response.status, body: parsed, rawBody };
      }
    }

    if (attempt === RETRY_DELAYS_MS.length) break;
    const available = Math.floor(deadline - now());
    if (available <= 1000) break;
    const waitMs = Math.min(RETRY_DELAYS_MS[attempt], Math.max(0, available - 5000));
    console.warn('[MediSlot AI] Retrying transient upstream failure', {
      path, attempt: attempt + 1, reason: transient, waitMs,
    });
    if (waitMs) await sleep(waitMs);
  }
  console.error('[MediSlot AI] Retry budget exhausted', { path, targetUrl: safeTargetUrl(target) });
  throw wakingUpError();
}

module.exports = { postToAI, parseJsonResponse, safeTargetUrl };
