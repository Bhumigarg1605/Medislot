'use strict';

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

async function postToAI(path, payload) {
  const baseUrl = process.env.AI_SERVICE_URL;
  if (!baseUrl) throw Object.assign(new Error('AI service is not configured'), { status: 503 });
  const target = `${baseUrl.replace(/\/+$/, '')}${path}`;
  let response;
  try {
    response = await fetch(target, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(20000),
    });
  } catch (error) {
    const timeout = error.name === 'TimeoutError' || error.name === 'AbortError';
    throw Object.assign(new Error(timeout ? 'AI service timed out' : 'AI service is unavailable'), { status: timeout ? 504 : 502 });
  }

  if (response.status === 404) {
    console.error('[MediSlot AI] Upstream route returned 404', {
      method: 'POST', targetUrl: safeTargetUrl(target), upstreamStatus: response.status,
      contentType: response.headers.get('content-type') || '(missing)',
    });
  }
  const rawBody = await response.text();
  let body;
  try { body = parseJsonResponse(rawBody); }
  catch (error) {
    const contentType = response.headers.get('content-type');
    logResponseFailure({ path, target, status: response.status, contentType, rawBody, error });
    throw Object.assign(new Error(`AI service returned a non-JSON response (HTTP ${response.status}, ${contentType || 'unknown content type'})`), { status: 502 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const error = new TypeError(`Expected a JSON object, received ${body === null ? 'null' : Array.isArray(body) ? 'array' : typeof body}`);
    logResponseFailure({ path, target, status: response.status, contentType: response.headers.get('content-type'), rawBody, error });
    throw Object.assign(new Error(`AI service returned an unexpected JSON shape (HTTP ${response.status})`), { status: 502 });
  }
  return { status: response.status, body, rawBody };
}

module.exports = { postToAI, parseJsonResponse, safeTargetUrl };
