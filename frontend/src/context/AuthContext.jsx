import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import api from '../api';
import { AUTH_TOKEN_KEY } from '../authStorage';

const AuthContext = createContext(null);
function tokenIsUnexpired(token) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' && payload.exp * 1000 > Date.now();
  } catch { return false; }
}
export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => localStorage.getItem(AUTH_TOKEN_KEY));
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(Boolean(token));

  useEffect(() => {
    if (!token || !tokenIsUnexpired(token)) {
      if (token) localStorage.removeItem(AUTH_TOKEN_KEY);
      setToken(null); setLoading(false); setUser(null); return;
    }
    let active = true;
    api.get('/auth/me').then(({ data }) => { if (active) setUser({ ...data.user, role: String(data.user?.role || '').trim().toUpperCase() }); })
      .catch(() => { if (active) { localStorage.removeItem(AUTH_TOKEN_KEY); setToken(null); setUser(null); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token]);

  useEffect(() => {
    const handleUnauthorized = () => { localStorage.removeItem(AUTH_TOKEN_KEY); setToken(null); setUser(null); setLoading(false); };
    window.addEventListener('medislot:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('medislot:unauthorized', handleUnauthorized);
  }, []);

  const signIn = (nextToken, nextUser) => {
    if (!nextToken || !nextUser?.role) throw new Error('The server returned an incomplete sign-in response.');
    const normalizedUser = { ...nextUser, role: String(nextUser.role).trim().toUpperCase() };
    localStorage.setItem(AUTH_TOKEN_KEY, nextToken);
    setToken(nextToken);
    setUser(normalizedUser);
    setLoading(false);
    return normalizedUser;
  };
  const logout = () => {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    setToken(null);
    setUser(null);
  };
  const value = useMemo(() => ({ token, user, loading, signIn, logout, refreshUser: async () => {
    if (!token || !tokenIsUnexpired(token)) throw new Error('Sign in to refresh your profile.');
    const { data } = await api.get('/auth/me');
    const refreshedUser = { ...data.user, role: String(data.user?.role || '').trim().toUpperCase() };
    setUser(refreshedUser); return refreshedUser;
  } }), [token, user, loading]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
