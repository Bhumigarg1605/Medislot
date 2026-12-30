import axios from 'axios';
import { AUTH_TOKEN_KEY } from './authStorage';

function normalizeApiBaseUrl(value) {
  const base = String(value || 'http://localhost:4000').trim().replace(/\/+$/, '');
  // All Express routers are mounted beneath /api. Accept either the Render
  // origin or an origin already ending in /api, without duplicating the prefix.
  return `${base.replace(/(?:\/api)+$/i, '')}/api`;
}

const api = axios.create({
  baseURL: normalizeApiBaseUrl(import.meta.env.VITE_API_URL || 'http://localhost:4000/api'),
  timeout: 20000,
  headers: { 'Content-Type': 'application/json' },
});
const configuredAiTimeout = Number(import.meta.env.VITE_AI_REQUEST_TIMEOUT_MS);
const aiTimeout = Number.isSafeInteger(configuredAiTimeout) && configuredAiTimeout >= 1000 && configuredAiTimeout <= 185000
  ? configuredAiTimeout : 95000;
api.interceptors.request.use((config) => {
  const token = localStorage.getItem(AUTH_TOKEN_KEY);
  if (token) config.headers.Authorization = `Bearer ${token}`;
  // Endpoint callers use router-relative paths (for example /auth/me). This
  // also protects against a caller accidentally including the API prefix.
  if (/^\/api(?:\/|$)/i.test(config.url || '')) config.url = config.url.replace(/^\/api(?=\/|$)/i, '');
  if (/^\/ai(?:\/|$)/i.test(config.url || '')) config.timeout = aiTimeout;
  return config;
});
api.interceptors.response.use((response) => response, (error) => {
  if (error?.response?.status === 401 && !error?.config?.preserveUnauthorizedResponse) window.dispatchEvent(new CustomEvent('medislot:unauthorized'));
  return Promise.reject(error);
});
export function apiError(error, fallback = 'The request could not be completed. Please retry or contact support if it continues.') {
  const response = error?.response?.data;
  if (typeof response?.error === 'string') return response.error;
  if (typeof response?.message === 'string') return response.message;
  if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') return 'The request timed out. Please retry in a moment.';
  if (error?.request && !error?.response) return 'Unable to reach MediSlot. Check your connection and try again.';
  if (error?.response?.status === 401) return 'Your session has expired. Please sign in again.';
  if (error?.response?.status === 403) return 'Your account does not have access to this action.';
  if (Array.isArray(response?.details)) return response.details.map((item) => item.message).filter(Boolean).join('; ') || fallback;
  if (typeof response?.detail === 'string') return response.detail;
  if (Array.isArray(response?.detail)) return response.detail.map((item) => item.msg || item.message).filter(Boolean).join('; ') || fallback;
  return fallback;
}
export default api;
