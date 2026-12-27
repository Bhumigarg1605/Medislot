import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, HeartPulse, ShieldCheck } from 'lucide-react';
import api, { apiError } from '../api';
import { useAuth } from '../context/AuthContext';
import { dashboardPathForRole } from '../authStorage';
import { Button, ErrorBox, Field, SelectField, Spinner } from '../components/ui';

const roles = ['PATIENT', 'DOCTOR', 'ADMIN'];
export default function AuthPages({ mode }) {
  const [searchParams] = useSearchParams();
  const requestedRole = String(searchParams.get('role') || '').toUpperCase();
  const [role, setRole] = useState(() => roles.includes(requestedRole) ? requestedRole : 'PATIENT');
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const navigate = useNavigate();
  const { signIn } = useAuth();
  const update = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));

  const handleLogin = async (event) => {
    event.preventDefault(); setError(''); setBusy(true);
    try {
      const path = role === 'ADMIN' ? '/auth/admin/login' : `/auth/${role.toLowerCase()}/login`;
      let payload;
      if (role === 'DOCTOR') {
        const loginId = (form.loginId || '').trim();
        payload = loginId.includes('@') ? { email: loginId.toLowerCase(), password: form.password } : { doctorCode: loginId, password: form.password };
      } else payload = { email: (form.email || '').trim().toLowerCase(), password: form.password };
      const { data } = await api.post(path, payload);
      const destination = dashboardPathForRole(data?.user?.role);
      if (!destination) throw new Error('This account has an unsupported role. Contact your administrator.');
      signIn(data?.token, data?.user);
      navigate(destination, { replace: true });
    } catch (err) { setError(apiError(err, 'We could not sign you in with those details.')); }
    finally { setBusy(false); }
  };
  const handleRegister = async (event) => {
    event.preventDefault(); setError(''); setBusy(true);
    try {
      const payload = { fullName: form.fullName?.trim(), email: form.email?.trim().toLowerCase(), phone: form.phone?.trim() || undefined, password: form.password, dob: form.dob || undefined, gender: form.gender || undefined, address: form.address?.trim() || undefined };
      const { data } = await api.post('/auth/patient/register', payload);
      signIn(data?.token, data?.user); navigate('/patient/dashboard', { replace: true });
    } catch (err) { setError(apiError(err)); }
    finally { setBusy(false); }
  };
  const handleForgot = async (event) => {
    event.preventDefault(); setError(''); setNotice(''); setBusy(true);
    try { const { data } = await api.post('/auth/forgot-password', { email: (form.email || '').trim().toLowerCase(), role: form.resetRole || 'PATIENT' }); setNotice(data.message); }
    catch (err) { setError(apiError(err)); }
    finally { setBusy(false); }
  };
  const handleReset = async (event) => {
    event.preventDefault(); setError(''); setNotice(''); setBusy(true);
    try {
      const token = searchParams.get('token'); const resetRole = searchParams.get('role');
      if (!token || !roles.includes(resetRole) || resetRole === 'ADMIN') throw new Error('This password reset link is invalid. Request a new link.');
      const { data } = await api.post('/auth/reset-password', { token, role: resetRole, newPassword: form.password });
      setNotice(data.message);
    } catch (err) { setError(err.response ? apiError(err) : err.message); }
    finally { setBusy(false); }
  };

  const title = mode === 'login' ? 'Welcome back' : mode === 'register' ? 'Create your patient account' : mode === 'forgot' ? 'Reset your password' : 'Choose a new password';
  return <main className="mx-auto grid min-h-[calc(100vh-4rem)] max-w-6xl items-center gap-10 px-4 py-8 sm:px-6 lg:grid-cols-2 lg:px-8"><section className="hidden rounded-[2rem] bg-ink p-10 text-white shadow-soft lg:block"><div className="grid h-12 w-12 place-items-center rounded-2xl bg-white/10"><HeartPulse/></div><p className="mt-10 text-sm font-bold uppercase tracking-[.18em] text-teal-200">MediSlot care network</p><h2 className="mt-4 text-4xl font-bold leading-tight">Appointments, specialists, and live queues in one place.</h2><p className="mt-5 max-w-md leading-7 text-white/70">Sign in to manage the next step in your care with verified participating hospitals and doctors.</p><div className="mt-8 flex items-center gap-2 text-sm text-white/70"><ShieldCheck size={18}/> Your account is protected by MediSlot authentication</div></section><section className="mx-auto w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-soft sm:p-8"><Link to="/" className="inline-flex items-center gap-2 text-sm font-semibold text-teal"><ArrowLeft size={16}/> MediSlot home</Link><h1 className="mt-6 text-3xl font-bold tracking-tight">{title}</h1><p className="mt-2 text-sm text-slate-500">{mode === 'login' ? 'Sign in to continue to your portal.' : mode === 'register' ? 'Create an account to find care and manage appointments.' : 'Use the email address associated with your account.'}</p>
    {mode === 'login' && <><div className="mt-6 grid grid-cols-3 rounded-xl bg-slate-100 p-1">{roles.map((item) => <button key={item} onClick={() => { setRole(item); setError(''); }} className={`rounded-lg px-2 py-2 text-xs font-bold sm:text-sm ${role === item ? 'bg-white text-teal shadow-sm' : 'text-slate-500'}`}>{item[0] + item.slice(1).toLowerCase()}</button>)}</div><form className="mt-5 space-y-4" onSubmit={handleLogin}>{role === 'DOCTOR' ? <Field label="Doctor Login ID (.edu) or registered email" placeholder="drarjun_smshospital.edu" autoComplete="username" value={form.loginId || ''} onChange={update('loginId')} required/> : <Field label="Email address" type="email" autoComplete="username" value={form.email || ''} onChange={update('email')} required/>}<Field label="Password" type="password" autoComplete="current-password" value={form.password || ''} onChange={update('password')} required/><ErrorBox>{error}</ErrorBox><Button type="submit" disabled={busy} className="w-full">{busy ? 'Signing in…' : `Sign in as ${role.toLowerCase()}`}</Button></form><div className="mt-5 flex justify-between text-sm"><Link className="font-semibold text-teal" to="/forgot-password">Forgot password?</Link>{role === 'PATIENT' && <Link className="font-semibold text-teal" to="/register">Create patient account</Link>}</div></>}
    {mode === 'register' && <form className="mt-6 space-y-4" onSubmit={handleRegister}><Field label="Full name" value={form.fullName || ''} onChange={update('fullName')} autoComplete="name" required/><Field label="Email address" type="email" value={form.email || ''} onChange={update('email')} autoComplete="email" required/><Field label="Phone (optional)" type="tel" value={form.phone || ''} onChange={update('phone')} autoComplete="tel"/><Field label="Password (12 characters minimum)" type="password" minLength={12} value={form.password || ''} onChange={update('password')} autoComplete="new-password" required/><div className="grid gap-4 sm:grid-cols-2"><Field label="Date of birth" type="date" value={form.dob || ''} onChange={update('dob')}/><SelectField label="Gender" value={form.gender || ''} onChange={update('gender')}><option value="">Prefer not to say</option><option value="FEMALE">Female</option><option value="MALE">Male</option><option value="NON_BINARY">Non-binary</option><option value="OTHER">Other</option><option value="PREFER_NOT_TO_SAY">Prefer not to say</option></SelectField></div><Field label="Address (optional)" value={form.address || ''} onChange={update('address')}/><ErrorBox>{error}</ErrorBox><Button type="submit" disabled={busy} className="w-full">{busy ? 'Creating account…' : 'Create account'}</Button><p className="text-center text-sm text-slate-500">Already registered? <Link className="font-semibold text-teal" to="/login">Sign in</Link></p></form>}
    {mode === 'forgot' && <form className="mt-6 space-y-4" onSubmit={handleForgot}><Field label="Email address" type="email" value={form.email || ''} onChange={update('email')} required/><SelectField label="Account type" value={form.resetRole || 'PATIENT'} onChange={update('resetRole')}><option value="PATIENT">Patient</option><option value="DOCTOR">Doctor</option></SelectField><ErrorBox>{error}</ErrorBox>{notice && <div role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}<Button type="submit" disabled={busy} className="w-full">{busy ? 'Sending…' : 'Send reset link'}</Button></form>}
    {mode === 'reset' && <form className="mt-6 space-y-4" onSubmit={handleReset}><Field label="New password (12 characters minimum)" type="password" minLength={12} autoComplete="new-password" value={form.password || ''} onChange={update('password')} required/><ErrorBox>{error}</ErrorBox>{notice && <div role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{notice} <Link className="ml-1 font-semibold underline" to="/login">Sign in</Link></div>}<Button type="submit" disabled={busy} className="w-full">{busy ? 'Updating password…' : 'Set password'}</Button></form>}
  </section></main>;
}
