import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { CalendarClock, CircleCheck, Save, Stethoscope } from 'lucide-react';
import api, { apiError } from '../api';
import { useAuth } from '../context/AuthContext';
import { Button, EmptyState, ErrorBox, Field, Panel, SelectField, Spinner, StatusBadge, formatDate } from '../components/ui';

const socketUrl = import.meta.env.VITE_SOCKET_URL || 'http://localhost:4000';
const localDate = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };
const tokenName = (number) => `A-${String(number).padStart(3, '0')}`;

export default function DoctorDashboard() {
  const { token } = useAuth();
  const [profile, setProfile] = useState(null); const [appointments, setAppointments] = useState([]); const [availability, setAvailability] = useState([]);
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [profileForm, setProfileForm] = useState({ phone: '', qualifications: '', specialization: '', experienceYears: '0', consultationFee: '0', languages: '', bio: '' });
  const [savingProfile, setSavingProfile] = useState(false);
  const [passwordForm, setPasswordForm] = useState({ email: '', doctorLoginId: '', currentPassword: '', newPassword: '' }); const [passwordBusy, setPasswordBusy] = useState(false); const [passwordMessage, setPasswordMessage] = useState(''); const [passwordError, setPasswordError] = useState('');
  const [availabilityForm, setAvailabilityForm] = useState({ hospitalId: '', dayOfWeek: 'MONDAY', startTime: '', endTime: '', slotDurationMins: '15', maxPatientsPerSlot: '1', isBlocked: false, blockedDate: '' });
  const [durationByAppointment, setDurationByAppointment] = useState({}); const [busyId, setBusyId] = useState(''); const [availabilityError, setAvailabilityError] = useState(''); const [editingAvailability, setEditingAvailability] = useState('');
  const [alternativeSlots, setAlternativeSlots] = useState({}); const [alternativeBusyId, setAlternativeBusyId] = useState(''); const [alternativeVenue, setAlternativeVenue] = useState({});
  const [decisionTarget, setDecisionTarget] = useState(null); const [decisionForm, setDecisionForm] = useState({ appointmentDate: localDate(), slotStartTime: '', venueOrRoom: '', note: '' }); const [decisionBusy, setDecisionBusy] = useState(false);

  const load = async () => {
    setLoading(true); setError('');
    try {
      const [profileResult, appointmentsResult, availabilityResult] = await Promise.all([api.get('/doctor/profile'), api.get('/doctor/appointments'), api.get('/doctor/availability')]);
      const doctor = profileResult.data.doctor;
      setProfile(doctor); setAppointments(appointmentsResult.data.appointments || []); setAvailability(availabilityResult.data.availability || []);
      setProfileForm({ phone: doctor.phone || '', qualifications: doctor.qualifications || '', specialization: doctor.specialization || '', experienceYears: String(doctor.experienceYears ?? 0), consultationFee: String(doctor.consultationFee ?? 0), languages: (doctor.languages || []).join(', '), bio: doctor.bio || '' });
      setPasswordForm((current) => ({ ...current, email: doctor.email || '', doctorLoginId: doctor.doctorLoginId || '' }));
    } catch (err) { setError(apiError(err)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  useEffect(() => {
    if (!profile || !token) return undefined;
    const socket = io(socketUrl, { auth: { token }, transports: ['websocket', 'polling'] });
    socket.on('connect', () => socket.emit('subscribe:queue', { doctorId: profile.id, date: localDate() }));
    socket.on('queue:update', (payload) => {
      if (payload.doctorId !== profile.id || payload.date !== localDate()) return;
      setAppointments((current) => current.map((appointment) => { const row = payload.entries.find((entry) => entry.appointmentId === appointment.id); return row ? { ...appointment, queue: { ...(appointment.queue || {}), ...row } } : appointment; }));
    });
    socket.on('appointment:update', (payload) => setAppointments((current) => current.map((appointment) => appointment.id === payload.appointmentId ? { ...appointment, status: payload.status || appointment.status, confirmedAt: payload.confirmedAt || appointment.confirmedAt, venueOrRoom: payload.venueOrRoom || appointment.venueOrRoom, statusMessage: payload.statusMessage || appointment.statusMessage, queue: appointment.queue ? { ...appointment.queue, position: payload.position ?? appointment.queue.position, estimatedWaitMins: payload.estimatedWaitMins ?? appointment.queue.estimatedWaitMins } : appointment.queue } : appointment)));
    socket.on('appointment:request', (payload) => {
      setNotice(`New ${payload.bookingType?.toLowerCase() || ''} appointment request from ${payload.patientName}${payload.concernText ? `: ${payload.concernText}` : ''}`);
      setDecisionTarget(payload); setDecisionForm({ appointmentDate: payload.date || localDate(), slotStartTime: payload.slotStartTime || '', venueOrRoom: '', note: '' }); void load();
    });
    return () => socket.disconnect();
  }, [profile?.id, token]);

  const saveProfile = async (event) => {
    event.preventDefault(); setSavingProfile(true); setError(''); setNotice('');
    try {
      const payload = { ...profileForm, phone: profileForm.phone.trim() || null, experienceYears: Number(profileForm.experienceYears), consultationFee: Number(profileForm.consultationFee), languages: profileForm.languages.split(',').map((value) => value.trim()).filter(Boolean) };
      const { data } = await api.put('/doctor/profile', payload); setProfile((current) => ({ ...current, ...data.doctor })); setNotice('Personal settings saved. Patients will see the updated profile.');
    } catch (err) { setError(apiError(err)); } finally { setSavingProfile(false); }
  };
  const changePassword = async (event) => {
    event.preventDefault(); setPasswordBusy(true); setPasswordError(''); setPasswordMessage('');
    try { const { data } = await api.post('/doctor/change-password', passwordForm); setPasswordMessage(data.message); setPasswordForm((current) => ({ ...current, currentPassword: '', newPassword: '' })); }
    catch (err) { setPasswordError(apiError(err)); } finally { setPasswordBusy(false); }
  };
  const addAvailability = async (event) => {
    event.preventDefault(); setAvailabilityError('');
    try {
      const payload = { hospitalId: availabilityForm.hospitalId, startTime: availabilityForm.startTime, endTime: availabilityForm.endTime, slotDurationMins: Number(availabilityForm.slotDurationMins), maxPatientsPerSlot: Number(availabilityForm.maxPatientsPerSlot), isBlocked: availabilityForm.isBlocked, ...(availabilityForm.isBlocked ? { blockedDate: availabilityForm.blockedDate } : { dayOfWeek: availabilityForm.dayOfWeek }) };
      const { data } = editingAvailability ? await api.put(`/doctor/availability/${editingAvailability}`, payload) : await api.post('/doctor/availability', payload);
      setAvailability((current) => editingAvailability ? current.map((row) => row.id === editingAvailability ? data.availability : row) : [...current, data.availability]); setNotice(availabilityForm.isBlocked ? 'Blocked date saved.' : 'Availability saved.'); setEditingAvailability('');
    } catch (err) { setAvailabilityError(apiError(err)); }
  };
  const removeAvailability = async (id) => { setAvailabilityError(''); try { await api.delete(`/doctor/availability/${id}`); setAvailability((current) => current.filter((item) => item.id !== id)); } catch (err) { setAvailabilityError(apiError(err)); } };
  const advance = async (appointment, status) => {
    setBusyId(appointment.id); setError('');
    try { const body = status === 'COMPLETED' ? { status, actualDurationMins: Number(durationByAppointment[appointment.id] || 15) } : { status }; await api.patch(`/doctor/appointments/${appointment.id}/status`, body); await load(); }
    catch (err) { setError(apiError(err)); } finally { setBusyId(''); }
  };
  const decide = async (decision) => {
    if (!decisionTarget?.appointmentId) return;
    setDecisionBusy(true); setError('');
    try { await api.patch(`/doctor/appointments/${decisionTarget.appointmentId}/decision`, decision === 'CONFIRM' ? { decision, ...decisionForm } : { decision, note: decisionForm.note }); setDecisionTarget(null); await load(); }
    catch (err) { setError(apiError(err)); } finally { setDecisionBusy(false); }
  };
  const findAlternativeSlots = async (appointmentId) => {
    setAlternativeBusyId(appointmentId); setError('');
    try { const { data } = await api.get(`/doctor/appointments/${appointmentId}/alternative-slots`); setAlternativeSlots((current) => ({ ...current, [appointmentId]: data.alternatives || [] })); }
    catch (err) { setError(apiError(err)); } finally { setAlternativeBusyId(''); }
  };
  const proposeAlternative = async (appointment, slot) => {
    const venueOrRoom = alternativeVenue[appointment.id]?.trim();
    if (!venueOrRoom) { setError(appointment.bookingType === 'ONLINE' ? 'Enter the online consultation link or instructions first.' : 'Enter the room or venue first.'); return; }
    setAlternativeBusyId(appointment.id); setError('');
    try { const { data } = await api.patch(`/doctor/appointments/${appointment.id}/propose-alternative`, { appointmentDate: slot.appointmentDate, slotStartTime: slot.startTime, venueOrRoom }); setNotice(data.message); setAlternativeSlots((current) => ({ ...current, [appointment.id]: [] })); await load(); }
    catch (err) { setError(apiError(err)); } finally { setAlternativeBusyId(''); }
  };

  if (loading) return <main className="mx-auto max-w-7xl px-4 py-8"><div className="mb-7 h-10 w-64 animate-pulse rounded bg-slate-200"/><div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((item) => <div key={item} className="h-28 animate-pulse rounded-2xl border border-slate-200 bg-white"/>)}</div><div className="mt-5"><Spinner label="Loading doctor dashboard"/></div></main>;
  const waitingCount = appointments.filter((item) => item.queue?.status === 'WAITING' && item.status !== 'COMPLETED').length;
  const completedCount = appointments.filter((item) => item.status === 'COMPLETED').length;
  const currentLoad = appointments.filter((item) => ['WAITING', 'IN_CONSULTATION'].includes(item.queue?.status)).length;
  const updateAvailabilityField = (key, value) => setAvailabilityForm((current) => ({ ...current, [key]: value }));
  const updateProfileField = (key, value) => setProfileForm((current) => ({ ...current, [key]: value }));

  return <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
    <div className="mb-7"><p className="mb-2 text-xs font-bold uppercase tracking-[.16em] text-teal">Doctor portal · {profile?.doctorLoginId || profile?.doctorCode}</p><h1 className="text-3xl font-bold sm:text-4xl">Good day, Dr. {profile?.fullName?.split(' ')[0]}</h1><p className="mt-2 text-sm text-slate-600">Your appointment requests, live queue, and personal settings.</p></div>
    <ErrorBox onRetry={load}>{error}</ErrorBox>{notice && <p role="status" className="mb-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">{notice}</p>}
    <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[['Appointments', appointments.length], ['Waiting queue', waitingCount], ['Completed', completedCount], ['Current load', currentLoad]].map(([label, value]) => <div key={label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p><p className="mt-2 text-2xl font-bold text-ink">{value}</p></div>)}</div>
    <Panel title="Live appointment & queue console" description="Review pending requests, then start and complete confirmed consultations." action={<button onClick={() => void load()} className="text-sm font-semibold text-teal">Refresh</button>}>
      {appointments.filter((appointment) => appointment.slotConflictCount > 1 && appointment.slotConflicts?.[0]?.id === appointment.id).map((appointment) => <section key={`conflict-${appointment.id}`} className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold text-amber-950">{appointment.slotConflictCount} patients requested {appointment.slotStartTime} · {formatDate(appointment.appointmentDate)}</h3><span className="rounded-full bg-white px-3 py-1 text-xs font-bold text-amber-900">Priority review</span></div><div className="mt-3 grid gap-3 md:grid-cols-2">{appointment.slotConflicts.map((conflict) => <article key={conflict.id} className="rounded-xl border border-amber-200 bg-white p-3"><div className="flex items-center justify-between gap-2"><p className="font-bold">{conflict.patientName}</p><StatusBadge status={conflict.status}/></div><p className="mt-1 text-xs text-slate-600">Age {conflict.patientAge ?? 'not provided'} · {conflict.urgencyLevel} urgency · Priority score {conflict.priorityScore}</p><p className="mt-1 text-xs text-slate-600">{conflict.bookingType === 'ONLINE' ? 'Online' : 'Offline'} · {conflict.concernText || 'No symptoms provided'}</p></article>)}</div><p className="mt-3 text-xs font-semibold text-amber-900">Highest priority: {appointment.slotConflicts[0].patientName} (Age {appointment.slotConflicts[0].patientAge ?? 'not provided'}, {appointment.slotConflicts[0].urgencyLevel} urgency, score {appointment.slotConflicts[0].priorityScore}). Ties go to the earliest request.</p></section>)}
      {appointments.length ? <div className="space-y-3">{appointments.map((appointment) => <article key={appointment.id} className="rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-bold">{appointment.patient.fullName}</p><p className="mt-0.5 text-xs text-slate-500">{appointment.patient.phone || appointment.patient.email} · {formatDate(appointment.appointmentDate)} · {appointment.slotStartTime} · {appointment.hospital.name}</p><p className="mt-1 text-xs font-semibold text-teal">{appointment.bookingType === 'ONLINE' ? 'Online' : 'Offline'} appointment{appointment.concernText ? ` · Concern: ${appointment.concernText}` : ''}</p></div><StatusBadge status={appointment.status}/></div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs"><span className="rounded-lg bg-teal/10 px-2.5 py-1.5 font-bold text-teal">{appointment.queue?.tokenLabel || tokenName(appointment.queue?.tokenNumber || 0)}</span>{appointment.queue && <span className="text-slate-500">Position {appointment.queue.position} · wait {appointment.queue.estimatedWaitMins ?? 0} min · {appointment.queue.status?.replaceAll('_', ' ')}</span>}</div>
        {appointment.statusMessage && <p className="mt-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{appointment.statusMessage}</p>}
        {appointment.status === 'PENDING' && <div className="mt-3 flex flex-wrap gap-2"><Button disabled={decisionBusy} onClick={() => { setDecisionTarget({ appointmentId: appointment.id, bookingType: appointment.bookingType }); setDecisionForm({ appointmentDate: new Date(appointment.appointmentDate).toISOString().slice(0, 10), slotStartTime: appointment.slotStartTime, venueOrRoom: '', note: '' }); }}><CircleCheck size={15}/>Confirm appointment</Button><Button variant="danger" disabled={decisionBusy} onClick={() => { setDecisionTarget({ appointmentId: appointment.id, bookingType: appointment.bookingType }); setDecisionForm({ appointmentDate: new Date(appointment.appointmentDate).toISOString().slice(0, 10), slotStartTime: appointment.slotStartTime, venueOrRoom: '', note: '' }); setTimeout(() => document.getElementById('doctor-decision-note')?.focus(), 0); }}>Decline / not available</Button>{appointment.slotConflictCount > 1 && <Button variant="secondary" disabled={alternativeBusyId === appointment.id} onClick={() => findAlternativeSlots(appointment.id)}>{alternativeBusyId === appointment.id ? 'Finding times…' : 'Find alternative times'}</Button>}</div>}
        {appointment.status === 'PENDING' && alternativeSlots[appointment.id] && <div className="mt-3 rounded-xl border border-sky-200 bg-sky-50 p-3"><p className="text-sm font-bold text-sky-950">Propose a free alternative time</p><Field className="mt-3" label={appointment.bookingType === 'ONLINE' ? 'Consultation link / instructions' : 'Room / venue'} required value={alternativeVenue[appointment.id] || ''} onChange={(event) => setAlternativeVenue((current) => ({ ...current, [appointment.id]: event.target.value }))}/>{alternativeSlots[appointment.id].length ? <div className="mt-3 flex flex-wrap gap-2">{alternativeSlots[appointment.id].map((slot) => <Button key={`${slot.appointmentDate}-${slot.startTime}`} variant="secondary" disabled={alternativeBusyId === appointment.id || !alternativeVenue[appointment.id]?.trim()} onClick={() => proposeAlternative(appointment, slot)}>Propose {formatDate(slot.appointmentDate)} · {slot.startTime}</Button>)}</div> : <p className="mt-2 text-xs text-slate-600">No free alternative times were found in the next 14 days.</p>}</div>}
        {appointment.status === 'CONFIRMED' && <Button className="mt-3" disabled={busyId === appointment.id} onClick={() => advance(appointment, 'IN_QUEUE')}><Stethoscope size={15}/>{busyId === appointment.id ? 'Starting…' : 'Call next patient · start consultation'}</Button>}
        {appointment.status === 'IN_QUEUE' && appointment.queue?.status === 'IN_CONSULTATION' && <div className="mt-3 flex flex-wrap items-end gap-2"><Field label="Actual duration (min)" type="number" min="1" max="600" value={durationByAppointment[appointment.id] || '15'} onChange={(event) => setDurationByAppointment((current) => ({ ...current, [appointment.id]: event.target.value }))} className="max-w-44"/><Button disabled={busyId === appointment.id} onClick={() => advance(appointment, 'COMPLETED')}><CircleCheck size={15}/>{busyId === appointment.id ? 'Completing…' : 'Complete & advance queue'}</Button></div>}
      </article>)}</div> : <EmptyState title="No appointment requests">New patient bookings will appear here as soon as they arrive.</EmptyState>}
    </Panel>

    <div className="mt-5 grid gap-5 xl:grid-cols-2">
      <Panel title="Personal settings" description="Your education, specialty, fee, and contact details are shown to patients."><form onSubmit={saveProfile} className="grid gap-3 sm:grid-cols-2">
        <Field label="Education & qualifications" required value={profileForm.qualifications} onChange={(event) => updateProfileField('qualifications', event.target.value)} placeholder="MBBS, MD, fellowship"/>
        <Field label="Specialization" required value={profileForm.specialization} onChange={(event) => updateProfileField('specialization', event.target.value)}/>
        <Field label="Experience (years)" type="number" min="0" max="80" required value={profileForm.experienceYears} onChange={(event) => updateProfileField('experienceYears', event.target.value)}/>
        <Field label="Consultation fee" type="number" min="0" step="0.01" required value={profileForm.consultationFee} onChange={(event) => updateProfileField('consultationFee', event.target.value)}/>
        <Field label="Phone" type="tel" value={profileForm.phone} onChange={(event) => updateProfileField('phone', event.target.value)}/>
        <Field label="Languages (comma separated)" value={profileForm.languages} onChange={(event) => updateProfileField('languages', event.target.value)} placeholder="English, Hindi"/>
        <label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold text-slate-700">Bio</span><textarea rows={3} maxLength={5000} value={profileForm.bio} onChange={(event) => updateProfileField('bio', event.target.value)} className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm outline-none focus:border-teal focus:ring-2 focus:ring-teal/15"/></label>
        <Button type="submit" disabled={savingProfile}><Save size={15}/>{savingProfile ? 'Saving…' : 'Save personal settings'}</Button>
      </form></Panel>
      <Panel title="Change password" description="Verify your current password, using your registered email or Doctor Login ID."><form onSubmit={changePassword} className="space-y-3">
        {profile?.email ? <Field label="Registered email" type="email" autoComplete="username" required value={passwordForm.email} onChange={(event) => setPasswordForm((current) => ({ ...current, email: event.target.value, doctorLoginId: '' }))}/> : <Field label="Doctor Login ID" autoComplete="username" required value={passwordForm.doctorLoginId} onChange={(event) => setPasswordForm((current) => ({ ...current, doctorLoginId: event.target.value, email: '' }))}/>}
        <Field label="Current password" type="password" autoComplete="current-password" required value={passwordForm.currentPassword} onChange={(event) => setPasswordForm((current) => ({ ...current, currentPassword: event.target.value }))}/><Field label="New password (12 characters minimum)" type="password" minLength={12} autoComplete="new-password" required value={passwordForm.newPassword} onChange={(event) => setPasswordForm((current) => ({ ...current, newPassword: event.target.value }))}/><ErrorBox>{passwordError}</ErrorBox>{passwordMessage && <p role="status" className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{passwordMessage}</p>}<Button type="submit" disabled={passwordBusy}>{passwordBusy ? 'Updating…' : 'Change password'}</Button>
      </form></Panel>
    </div>

    <Panel className="mt-5" title="Availability / Working Hours" description="Set recurring consultation hours or a date-specific blocked period."><form onSubmit={addAvailability} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <SelectField label="Hospital" required value={availabilityForm.hospitalId} onChange={(event) => updateAvailabilityField('hospitalId', event.target.value)}><option value="">Choose a hospital</option>{profile?.affiliations?.map((row) => <option key={row.hospital.id} value={row.hospital.id}>{row.hospital.name}</option>)}</SelectField>
      <label className="flex items-end gap-2 pb-3 text-sm font-semibold"><input type="checkbox" checked={availabilityForm.isBlocked} onChange={(event) => updateAvailabilityField('isBlocked', event.target.checked)} className="accent-teal"/>Block a date/time</label>
      {availabilityForm.isBlocked ? <Field label="Blocked date" type="date" required value={availabilityForm.blockedDate} onChange={(event) => updateAvailabilityField('blockedDate', event.target.value)}/> : <SelectField label="Day of week" value={availabilityForm.dayOfWeek} onChange={(event) => updateAvailabilityField('dayOfWeek', event.target.value)}>{['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'].map((day) => <option key={day} value={day}>{day[0] + day.slice(1).toLowerCase()}</option>)}</SelectField>}
      <Field label="Start" type="time" required value={availabilityForm.startTime} onChange={(event) => updateAvailabilityField('startTime', event.target.value)}/><Field label="End" type="time" required value={availabilityForm.endTime} onChange={(event) => updateAvailabilityField('endTime', event.target.value)}/><Field label="Slot duration (min)" type="number" min="5" max="240" value={availabilityForm.slotDurationMins} onChange={(event) => updateAvailabilityField('slotDurationMins', event.target.value)}/><Field label="Patients per slot" type="number" min="1" max="100" value={availabilityForm.maxPatientsPerSlot} onChange={(event) => updateAvailabilityField('maxPatientsPerSlot', event.target.value)}/>
      <div className="flex items-end gap-2"><Button type="submit"><CalendarClock size={15}/>{editingAvailability ? 'Save changes' : availabilityForm.isBlocked ? 'Save block' : 'Add hours'}</Button>{editingAvailability && <Button variant="secondary" type="button" onClick={() => setEditingAvailability('')}>Cancel edit</Button>}</div><ErrorBox>{availabilityError}</ErrorBox>
    </form><div className="mt-5 grid gap-2 md:grid-cols-2">{availability.map((row) => <div key={row.id} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 p-3"><div><p className="text-xs font-bold">{row.hospital.name}</p><p className="mt-1 text-xs text-slate-600">{row.isBlocked ? `Blocked ${formatDate(row.blockedDate)}` : row.dayOfWeek} · {row.startTime}–{row.endTime} · {row.slotDurationMins} min</p></div><div className="flex gap-3"><button onClick={() => { setEditingAvailability(row.id); setAvailabilityForm({ hospitalId: row.hospitalId, dayOfWeek: row.dayOfWeek || 'MONDAY', startTime: row.startTime, endTime: row.endTime, slotDurationMins: String(row.slotDurationMins), maxPatientsPerSlot: String(row.maxPatientsPerSlot), isBlocked: row.isBlocked, blockedDate: row.blockedDate ? String(row.blockedDate).slice(0, 10) : '' }); }} className="text-xs font-semibold text-teal">Edit</button><button onClick={() => removeAvailability(row.id)} className="text-xs font-semibold text-rose-700">Remove</button></div></div>)}</div></Panel>

    {decisionTarget && <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/40 p-4" role="dialog" aria-modal="true" aria-labelledby="decision-title"><div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl"><div className="flex items-start justify-between"><div><p className="text-xs font-bold uppercase tracking-wide text-teal">Appointment request · {decisionTarget.bookingType === 'ONLINE' ? 'Online' : 'Offline'}</p><h2 id="decision-title" className="mt-1 text-xl font-bold">Confirm or decline</h2></div><button onClick={() => setDecisionTarget(null)} className="rounded-lg px-2 py-1 text-slate-500">Close</button></div><div className="mt-4 space-y-3"><Field label="Confirmed date" type="date" min={localDate()} required value={decisionForm.appointmentDate} onChange={(event) => setDecisionForm((current) => ({ ...current, appointmentDate: event.target.value }))}/><Field label="Confirmed time" type="time" required value={decisionForm.slotStartTime} onChange={(event) => setDecisionForm((current) => ({ ...current, slotStartTime: event.target.value }))}/><Field label={decisionTarget.bookingType === 'ONLINE' ? 'Consultation link / instructions' : 'Room / venue / address'} required value={decisionForm.venueOrRoom} onChange={(event) => setDecisionForm((current) => ({ ...current, venueOrRoom: event.target.value }))}/><Field id="doctor-decision-note" label="Decline note (optional)" value={decisionForm.note} onChange={(event) => setDecisionForm((current) => ({ ...current, note: event.target.value }))}/><div className="flex flex-wrap gap-2"><Button disabled={decisionBusy || !decisionForm.venueOrRoom.trim()} onClick={() => decide('CONFIRM')}>{decisionBusy ? 'Saving…' : 'Confirm appointment'}</Button><Button variant="danger" disabled={decisionBusy} onClick={() => decide('DECLINE')}>Decline / not available</Button></div></div></div></div>}
  </main>;
}
