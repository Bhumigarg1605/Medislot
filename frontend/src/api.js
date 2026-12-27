import axios from 'axios';
import { AUTH_TOKEN_KEY } from './authStorage';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || 'http://localhost:4000/api',
  timeout: 20000,
  headers: { 'Content-Type': 'application/json' },
});
api.interceptors.request.use((config) => {
  const token = localStorage.getItem(AUTH_TOKEN_KEY);
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});
api.interceptors.response.use((response) => response, (error) => {
  if (error?.response?.status === 401 && !error?.config?.preserveUnauthorizedResponse) window.dispatchEvent(new CustomEvent('medislot:unauthorized'));
  return Promise.reject(error);
});
export function apiError(error, fallback = 'Something went wrong. Please try again.') {
  const response = error?.response?.data;
  if (typeof response?.error === 'string') return response.error;
  if (Array.isArray(response?.details)) return response.details.map((item) => item.message).filter(Boolean).join('; ') || fallback;
  if (typeof response?.detail === 'string') return response.detail;
  if (Array.isArray(response?.detail)) return response.detail.map((item) => item.msg || item.message).filter(Boolean).join('; ') || fallback;
  return fallback;
}
export default api;
