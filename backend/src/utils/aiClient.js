'use strict';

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
  let body;
  try { body = await response.json(); }
  catch { throw Object.assign(new Error('AI service returned an invalid response'), { status: 502 }); }
  return { status: response.status, body };
}
module.exports = { postToAI };
