import { useEffect, useRef, useState } from 'react';
import { Bell, HeartPulse, LogOut, Menu, X } from 'lucide-react';
import { io } from 'socket.io-client';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import api, { apiError } from '../api';
import { useAuth } from '../context/AuthContext';

const links = {
  PATIENT: [{ to: '/patient/dashboard', label: 'Dashboard' }, { to: '/patient', label: 'Find care' }, { to: '/patient/appointments', label: 'Appointments' }],
  DOCTOR: [{ to: '/doctor', label: 'Dashboard' }],
  ADMIN: [{ to: '/admin', label: 'Overview' }, { to: '/admin/hospitals', label: 'Hospitals' }, { to: '/admin/doctors', label: 'Doctors' }, { to: '/admin/appointments', label: 'Appointments' }],
};
const socketUrl = import.meta.env.VITE_SOCKET_URL || 'http://localhost:4000';
export default function Navbar() {
  const { token, user, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [error, setError] = useState('');
  const menuRef = useRef(null);

  const loadNotifications = async () => {
    try { const { data } = await api.get('/notifications?limit=8'); setNotifications(data.notifications); setUnreadCount(data.unreadCount); setError(''); }
    catch (err) { setError(apiError(err)); }
  };
  useEffect(() => { if (token && user) loadNotifications(); else { setNotifications([]); setUnreadCount(0); setError(''); } }, [token, user]);
  useEffect(() => {
    if (!token || !user) return undefined;
    const socket = io(socketUrl, { auth: { token }, transports: ['websocket', 'polling'] });
    socket.on('notification:new', (notification) => {
      setNotifications((current) => [notification, ...current.filter((row) => row.id !== notification.id)].slice(0, 8));
      if (!notification.isRead) setUnreadCount((count) => count + 1);
    });
    return () => socket.disconnect();
  }, [token, user?.id]);
  useEffect(() => {
    const close = (event) => { if (menuRef.current && !menuRef.current.contains(event.target)) setNotificationsOpen(false); };
    document.addEventListener('mousedown', close); return () => document.removeEventListener('mousedown', close);
  }, []);
  const markRead = async (notification) => {
    if (!notification.isRead) {
      try { await api.patch(`/notifications/${notification.id}/read`); await loadNotifications(); }
      catch (err) { setError(apiError(err)); }
    }
  };
  const handleLogout = () => { logout(); navigate('/login'); };
  const items = user ? links[user.role] || [] : [];
  return <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/95 backdrop-blur"><div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
    <Link to={user?.role === 'PATIENT' ? '/patient/dashboard' : user?.role === 'DOCTOR' ? '/doctor/dashboard' : user?.role === 'ADMIN' ? '/admin/dashboard' : '/'} className="flex shrink-0 items-center gap-2 font-extrabold tracking-tight text-ink"><span className="grid h-9 w-9 place-items-center rounded-xl bg-teal text-white"><HeartPulse size={19}/></span><span className="text-lg">MediSlot</span></Link>
    <nav className="hidden items-center gap-1 lg:flex">{items.map((item) => <NavLink key={item.to} to={item.to} end={item.to === '/patient' || item.to === '/doctor' || item.to === '/admin'} className={({ isActive }) => `rounded-lg px-3 py-2 text-sm font-semibold transition ${isActive ? 'bg-teal/10 text-teal' : 'text-slate-600 hover:bg-slate-50 hover:text-ink'}`}>{item.label}</NavLink>)}</nav>
    <div className="flex items-center gap-2">
      {user && token ? <><div ref={menuRef} className="relative"><button aria-label="Notifications" aria-expanded={notificationsOpen} onClick={() => { setNotificationsOpen((open) => !open); if (!notificationsOpen && token) loadNotifications(); }} className="relative grid h-10 w-10 place-items-center rounded-xl text-slate-600 hover:bg-slate-100"><Bell size={19}/>{unreadCount > 0 && <span className="absolute right-1 top-1 grid min-h-4 min-w-4 place-items-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">{unreadCount > 9 ? '9+' : unreadCount}</span>}</button>
        {notificationsOpen && <div className="absolute right-0 top-12 z-50 w-[min(90vw,360px)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl"><div className="flex items-center justify-between border-b border-slate-100 px-4 py-3"><span className="font-bold text-ink">Notifications</span><span className="text-xs text-slate-500">{unreadCount} unread</span></div><div className="max-h-96 overflow-y-auto">{error && <p className="px-4 py-3 text-xs text-rose-700">{error}</p>}{notifications.length === 0 ? <p className="px-4 py-7 text-center text-sm text-slate-500">You’re all caught up.</p> : notifications.map((notification) => <button key={notification.id} onClick={() => markRead(notification)} className={`block w-full border-b border-slate-100 px-4 py-3 text-left hover:bg-slate-50 ${notification.isRead ? '' : 'bg-teal/[.035]'}`}><div className="flex items-start justify-between gap-2"><span className="text-sm font-semibold text-ink">{notification.title}</span>{!notification.isRead && <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-teal"/>}</div><p className="mt-1 text-xs leading-5 text-slate-600">{notification.message}</p><time className="mt-1 block text-[11px] text-slate-400">{new Date(notification.createdAt).toLocaleString()}</time></button>)}</div></div>}</div>
      <span className="hidden max-w-32 truncate text-sm font-semibold text-slate-600 sm:inline">{user.fullName}</span><button onClick={handleLogout} className="hidden items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 sm:inline-flex"><LogOut size={16}/> Log out</button>
      </> : <Link className="rounded-xl bg-teal px-4 py-2.5 text-sm font-semibold text-white" to="/login">Sign in</Link>}
      <button onClick={() => setMobileOpen((open) => !open)} aria-label={mobileOpen ? 'Close menu' : 'Open menu'} className="grid h-10 w-10 place-items-center rounded-xl text-slate-600 hover:bg-slate-100 lg:hidden">{mobileOpen ? <X size={19}/> : <Menu size={19}/>}</button>
    </div>
  </div>{mobileOpen && <div className="border-t border-slate-100 bg-white px-4 py-3 lg:hidden"><nav className="mx-auto flex max-w-7xl flex-col gap-1">{items.map((item) => <NavLink key={item.to} to={item.to} onClick={() => setMobileOpen(false)} className={({ isActive }) => `rounded-xl px-3 py-3 text-sm font-semibold ${isActive ? 'bg-teal/10 text-teal' : 'text-slate-600'}`}>{item.label}</NavLink>)}{user && <button onClick={handleLogout} className="flex items-center gap-2 rounded-xl px-3 py-3 text-left text-sm font-semibold text-slate-600"><LogOut size={16}/> Log out</button>}</nav></div>}</header>;
}
