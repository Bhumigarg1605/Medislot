import { useEffect, useState } from 'react';
import { Building2, CalendarDays, Check, CircleUserRound, Hospital, Plus, RefreshCw, UserRoundCog, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import api, { apiError } from '../api';
import { Button, EmptyState, ErrorBox, Field, Panel, SelectField, Spinner, StatusBadge, formatDate } from '../components/ui';

const blankHospital = { name: '', address: '', city: '', state: '', pincode: '', phone: '', email: '', latitude: '', longitude: '', description: '', isActive: true };
const blankDoctor = { fullName: '', email: '', phone: '', qualifications: '', specialization: '', experienceYears: '0', consultationFee: '0', languages: '', bio: '', hospitalId: '', departmentId: '', isPrimary: true };
function PageTitle({ eyebrow, title, description, action }) { return <div className="mb-7 flex flex-wrap items-end justify-between gap-4"><div>{eyebrow && <p className="mb-2 text-xs font-bold uppercase tracking-[.16em] text-teal">{eyebrow}</p>}<h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>{description && <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600 sm:text-base">{description}</p>}</div>{action}</div>; }
function StatCard({ icon: Icon, label, value, tone = 'teal' }) { return <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><span className={`grid h-10 w-10 place-items-center rounded-xl ${tone === 'blue' ? 'bg-sky-50 text-sky-700' : tone === 'amber' ? 'bg-amber-50 text-amber-700' : 'bg-teal/10 text-teal'}`}><Icon size={19}/></span><p className="mt-4 text-sm font-semibold text-slate-500">{label}</p><p className="mt-1 text-3xl font-bold text-ink">{value ?? '—'}</p></div>; }

export function AdminDashboard() {
  const [stats, setStats] = useState(null); const [appointments, setAppointments] = useState([]); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const load = async () => { setLoading(true); setError(''); try { const [overview, appts] = await Promise.all([api.get('/admin/overview'), api.get('/admin/appointments?limit=8')]); setStats(overview.data); setAppointments(appts.data.appointments); } catch (err) { setError(apiError(err)); } finally { setLoading(false); } };
  useEffect(() => { load(); }, []);
  return <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8"><PageTitle eyebrow="Administration" title="Platform overview" description="Live counts and recent appointment activity from the MediSlot database." action={<Button variant="secondary" onClick={load}><RefreshCw size={15}/>Refresh</Button>}/><ErrorBox onRetry={load}>{error}</ErrorBox>{loading ? <Spinner label="Loading platform overview"/> : <><div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5"><StatCard icon={Hospital} label="Hospitals" value={stats?.totalHospitals}/><StatCard icon={UserRoundCog} label="Active doctors" value={stats?.activeDoctors} tone="blue"/><StatCard icon={Users} label="Registered patients" value={stats?.registeredPatients}/><StatCard icon={CalendarDays} label="Today’s appointments" value={stats?.todaysAppointments} tone="amber"/><StatCard icon={CircleUserRound} label="Active queues" value={stats?.activeQueues}/></div><Panel className="mt-6" title="Recent appointments" action={<Link className="text-sm font-semibold text-teal" to="/admin/appointments">View all →</Link>}>{appointments.length ? <AppointmentTable appointments={appointments}/> : <EmptyState title="No appointments yet">Platform appointments appear here as patients book with participating doctors.</EmptyState>}</Panel><div className="mt-6 grid gap-4 sm:grid-cols-3"><AdminQuickLink to="/admin/hospitals" icon={<Building2/>} title="Manage hospitals" text="Hospital records, locations, and departments"/><AdminQuickLink to="/admin/doctors" icon={<UserRoundCog/>} title="Manage doctors" text="Create, edit, and activate doctor accounts"/><AdminQuickLink to="/admin/appointments" icon={<CalendarDays/>} title="Monitor appointments" text="Filter platform activity and queues"/></div></>}</main>;
}
function AdminQuickLink({ to, icon, title, text }) { return <Link to={to} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-teal/40 hover:shadow-soft"><span className="text-teal">{icon}</span><h3 className="mt-3 font-bold">{title}</h3><p className="mt-1 text-sm text-slate-500">{text}</p></Link>; }
function AppointmentTable({ appointments }) { return <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm"><thead className="text-xs uppercase tracking-wide text-slate-400"><tr><th className="pb-3">Date & time</th><th className="pb-3">Patient</th><th className="pb-3">Doctor</th><th className="pb-3">Hospital</th><th className="pb-3">Queue</th><th className="pb-3">Status</th></tr></thead><tbody className="divide-y divide-slate-100">{appointments.map((appointment) => <tr key={appointment.id}><td className="py-3 font-semibold">{formatDate(appointment.appointmentDate)} · {appointment.slotStartTime}</td><td className="py-3">{appointment.patient.fullName}</td><td className="py-3">{appointment.doctor.fullName}</td><td className="py-3">{appointment.hospital.name}</td><td className="py-3">{appointment.queue?.tokenNumber ? `A-${String(appointment.queue.tokenNumber).padStart(3, '0')}` : '—'}</td><td className="py-3"><StatusBadge status={appointment.status}/></td></tr>)}</tbody></table></div>; }

export function AdminHospitals() {
  const [hospitals, setHospitals] = useState([]); const [form, setForm] = useState(blankHospital); const [editing, setEditing] = useState(null); const [selected, setSelected] = useState(null); const [departments, setDepartments] = useState([]); const [departmentName, setDepartmentName] = useState(''); const [departmentDescription, setDepartmentDescription] = useState(''); const [loading, setLoading] = useState(true); const [saving, setSaving] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const load = () => { setLoading(true); api.get('/admin/hospitals?limit=100').then(({ data }) => setHospitals(data.hospitals)).catch((err) => setError(apiError(err))).finally(() => setLoading(false)); };
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!selected) { setDepartments([]); return; } api.get(`/admin/hospitals/${selected.id}/departments`).then(({ data }) => setDepartments(data.departments)).catch((err) => setError(apiError(err))); }, [selected?.id]);
  const update = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }));
  const beginEdit = (hospital) => { setEditing(hospital.id); setForm({ ...hospital, latitude: hospital.latitude ?? '', longitude: hospital.longitude ?? '' }); setNotice(''); };
  const clearForm = () => { setEditing(null); setForm(blankHospital); };
  const save = async (event) => { event.preventDefault(); setSaving(true); setError(''); setNotice(''); const payload = { ...form, latitude: form.latitude === '' ? null : Number(form.latitude), longitude: form.longitude === '' ? null : Number(form.longitude), phone: form.phone || null, email: form.email || null, description: form.description || null }; try { if (editing) await api.put(`/admin/hospitals/${editing}`, payload); else await api.post('/admin/hospitals', payload); setNotice(editing ? 'Hospital updated.' : 'Hospital created.'); clearForm(); load(); } catch (err) { setError(apiError(err)); } finally { setSaving(false); } };
  const remove = async (hospital) => { if (!window.confirm(`Delete ${hospital.name}?`)) return; setError(''); try { await api.delete(`/admin/hospitals/${hospital.id}`); if (selected?.id === hospital.id) setSelected(null); load(); } catch (err) { setError(apiError(err)); } };
  const addDepartment = async (event) => { event.preventDefault(); if (!selected) return; try { const { data } = await api.post(`/admin/hospitals/${selected.id}/departments`, { name: departmentName, description: departmentDescription || null }); setDepartments((current) => [...current, data.department]); setDepartmentName(''); setDepartmentDescription(''); setNotice('Department created.'); } catch (err) { setError(apiError(err)); } };
  const removeDepartment = async (department) => { if (!window.confirm(`Delete ${department.name}?`)) return; try { await api.delete(`/admin/departments/${department.id}`); setDepartments((current) => current.filter((item) => item.id !== department.id)); } catch (err) { setError(apiError(err)); } };
  return <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8"><PageTitle eyebrow="Administration" title="Hospitals & departments" description="Manage participating facilities, location coordinates, and their departments."/><ErrorBox onRetry={load}>{error}</ErrorBox>{notice && <p role="status" className="mb-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">{notice}</p>}<div className="grid gap-5 xl:grid-cols-[.9fr_1.1fr]"><Panel title={editing ? 'Edit hospital' : 'Add a hospital'} description="Coordinates support location-based discovery."><form onSubmit={save} className="grid gap-3 sm:grid-cols-2"><Field label="Hospital name" required value={form.name} onChange={update('name')} className="sm:col-span-2"/><Field label="Address" required value={form.address} onChange={update('address')} className="sm:col-span-2"/><Field label="City" required value={form.city} onChange={update('city')}/><Field label="State" required value={form.state} onChange={update('state')}/><Field label="Pincode" required value={form.pincode} onChange={update('pincode')}/><Field label="Phone" value={form.phone || ''} onChange={update('phone')}/><Field label="Email" type="email" value={form.email || ''} onChange={update('email')}/><Field label="Latitude" type="number" step="any" min="-90" max="90" value={form.latitude} onChange={update('latitude')}/><Field label="Longitude" type="number" step="any" min="-180" max="180" value={form.longitude} onChange={update('longitude')}/><label className="flex items-center gap-2 text-sm font-semibold text-slate-700 sm:col-span-2"><input type="checkbox" checked={Boolean(form.isActive)} onChange={update('isActive')} className="accent-teal"/>Active in public discovery</label><label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold text-slate-700">Description</span><textarea rows={3} value={form.description || ''} onChange={update('description')} className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm outline-none focus:border-teal focus:ring-2 focus:ring-teal/15"/></label><div className="flex gap-2 sm:col-span-2"><Button type="submit" disabled={saving}><Plus size={15}/>{saving ? 'Saving…' : editing ? 'Save hospital' : 'Create hospital'}</Button>{editing && <Button type="button" variant="secondary" onClick={clearForm}>Cancel edit</Button>}</div></form></Panel><Panel title="Participating hospitals">{loading ? <Spinner label="Loading hospitals"/> : hospitals.length ? <div className="space-y-3">{hospitals.map((hospital) => <div key={hospital.id} className={`rounded-xl border p-4 ${selected?.id === hospital.id ? 'border-teal/50 bg-teal/[.025]' : 'border-slate-200'}`}><div className="flex flex-wrap items-start justify-between gap-3"><div><button onClick={() => setSelected(hospital)} className="text-left font-bold hover:text-teal">{hospital.name}</button><p className="mt-1 text-xs text-slate-500">{hospital.city}, {hospital.state} · {hospital.latitude ?? '—'}, {hospital.longitude ?? '—'}</p><p className="mt-1 text-xs text-slate-500">{hospital._count.departments} departments · {hospital._count.affiliations} affiliations</p></div><div className="flex items-center gap-2"><StatusBadge status={hospital.isActive ? 'ACTIVE' : 'INACTIVE'}/><button onClick={() => beginEdit(hospital)} className="rounded-lg px-2 py-1 text-xs font-semibold text-teal hover:bg-teal/10">Edit</button><button onClick={() => remove(hospital)} className="rounded-lg px-2 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50">Delete</button></div></div></div>)}</div> : <EmptyState title="No participating hospitals"/>}</Panel></div>{selected && <Panel className="mt-5" title={`Departments · ${selected.name}`} description="Department names are attached to doctor affiliations and appointments."><form onSubmit={addDepartment} className="grid gap-3 sm:grid-cols-[1fr_1.5fr_auto] sm:items-end"><Field label="Department name" required value={departmentName} onChange={(event) => setDepartmentName(event.target.value)}/><Field label="Description" value={departmentDescription} onChange={(event) => setDepartmentDescription(event.target.value)}/><Button type="submit"><Plus size={15}/>Add department</Button></form><div className="mt-4 flex flex-wrap gap-2">{departments.map((department) => <span key={department.id} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm"><span className="font-semibold">{department.name}</span><button onClick={() => removeDepartment(department)} aria-label={`Delete ${department.name}`} className="text-rose-600">×</button></span>)}{!departments.length && <p className="text-sm text-slate-500">No departments are listed yet.</p>}</div></Panel>}</main>;
}

export function AdminDoctors() {
  const [doctors, setDoctors] = useState([]);
  const [hospitals, setHospitals] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [departmentGroups, setDepartmentGroups] = useState([]);
  const [customDepartments, setCustomDepartments] = useState([]);
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customDescription, setCustomDescription] = useState('');
  const [customSaving, setCustomSaving] = useState(false);
  const [form, setForm] = useState(blankDoctor);
  const [editing, setEditing] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = async () => {
    setLoading(true); setError('');
    try {
      const [doctorResult, hospitalResult] = await Promise.all([api.get('/admin/doctors?limit=100'), api.get('/admin/hospitals?limit=100')]);
      setDoctors(Array.isArray(doctorResult.data.doctors) ? doctorResult.data.doctors : []);
      setHospitals((Array.isArray(hospitalResult.data.hospitals) ? hospitalResult.data.hospitals : []).filter((item) => item.isActive));
    } catch (err) { setError(apiError(err)); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  useEffect(() => {
    let active = true;
    if (!form.hospitalId) {
      setDepartments([]); setDepartmentGroups([]); setCustomDepartments([]); setForm((current) => ({ ...current, departmentId: '' }));
      return () => { active = false; };
    }
    api.get(`/admin/hospitals/${form.hospitalId}/departments`).then(({ data }) => {
      if (!active) return;
      const rows = Array.isArray(data.departments) ? data.departments : [];
      setDepartments(rows);
      setDepartmentGroups(Array.isArray(data.groups) ? data.groups : []);
      setCustomDepartments(Array.isArray(data.customDepartments) ? data.customDepartments : []);
      setForm((current) => ({ ...current, departmentId: rows.some((department) => department.id === current.departmentId) ? current.departmentId : (rows[0]?.id || '') }));
    }).catch((err) => { if (active) setError(apiError(err)); });
    return () => { active = false; };
  }, [form.hospitalId]);

  const change = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }));
  const chooseDepartment = (event) => {
    if (event.target.value === '__add_custom_department__') { setCustomOpen(true); return; }
    change('departmentId')(event);
  };
  const addCustomDepartment = async () => {
    const name = customName.trim();
    if (!form.hospitalId || name.length < 2) { setError('Choose a hospital and enter a department name with at least two characters.'); return; }
    setCustomSaving(true); setError('');
    try {
      const { data } = await api.post(`/admin/hospitals/${form.hospitalId}/departments`, { name, description: customDescription.trim() || null });
      const department = data.department;
      setDepartments((current) => [...current.filter((row) => row.id !== department.id), department]);
      setCustomDepartments((current) => [...current.filter((row) => row.id !== department.id), department]);
      setForm((current) => ({ ...current, departmentId: department.id }));
      setCustomName(''); setCustomDescription(''); setCustomOpen(false);
    } catch (err) { setError(apiError(err)); }
    finally { setCustomSaving(false); }
  };
  const doctorPayload = () => ({ fullName: form.fullName.trim(), qualifications: form.qualifications.trim(), email: form.email.trim() || undefined, phone: form.phone.trim() || undefined, hospitalId: form.hospitalId, departmentId: form.departmentId, isPrimary: true });
  const create = async (event) => {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      const { data } = await api.post('/admin/doctors', doctorPayload());
      setNotice(`Doctor account created. Login ID: ${data.doctor.doctorLoginId}. Default temporary password: ${data.temporaryPassword}. ${data.doctor.email ? `Email: ${data.doctor.email}. ${data.emailSent ? 'Welcome email sent.' : 'Welcome email could not be delivered.'}` : 'No email supplied; share these credentials securely.'}`);
      setForm(blankDoctor); load();
    } catch (err) { setError(apiError(err)); }
    finally { setSaving(false); }
  };
  const toggleStatus = async (doctor) => { setError(''); try { await api.patch(`/admin/doctors/${doctor.id}/status`, { isActive: !doctor.isActive }); setDoctors((current) => current.map((row) => row.id === doctor.id ? { ...row, isActive: !row.isActive } : row)); } catch (err) { setError(apiError(err)); } };
  const beginEdit = (doctor) => { const affiliation = doctor.affiliations?.find((item) => item.isPrimary) || doctor.affiliations?.[0]; setEditing(doctor); setForm({ fullName: doctor.fullName, email: doctor.email, phone: doctor.phone || '', qualifications: doctor.qualifications, specialization: doctor.specialization, experienceYears: String(doctor.experienceYears), consultationFee: String(doctor.consultationFee), languages: (doctor.languages || []).join(', '), bio: doctor.bio || '', hospitalId: affiliation?.hospital.id || '', departmentId: affiliation?.department.id || '', isPrimary: true }); };
  const saveEdit = async (event) => { event.preventDefault(); setSaving(true); setError(''); try { const { fullName, email, phone, qualifications, specialization, experienceYears, consultationFee, languages, bio } = form; await api.put(`/admin/doctors/${editing.id}`, { fullName, email: email.trim() || null, phone: phone || null, qualifications, specialization, experienceYears: Number(experienceYears), consultationFee: Number(consultationFee), languages: languages.split(',').map((value) => value.trim()).filter(Boolean), bio: bio || null }); setNotice('Doctor profile updated.'); setEditing(null); setForm(blankDoctor); load(); } catch (err) { setError(apiError(err)); } finally { setSaving(false); } };
  const cancelEdit = () => { setEditing(null); setForm(blankDoctor); };

  return <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
    <PageTitle eyebrow="Administration" title="Doctor accounts" description="Create admin-assigned doctor accounts and manage active status."/>
    <ErrorBox onRetry={load}>{error}</ErrorBox>
    {notice && <p role="status" className="mb-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">{notice}</p>}
    <div className="grid gap-5 xl:grid-cols-[.95fr_1.05fr]">
      <Panel title={editing ? `Edit ${editing.doctorLoginId || editing.doctorCode}` : 'Register a doctor'} description={editing ? 'Identity, fee, and specialization are admin-managed.' : 'Enter core details only. A unique .edu login ID and temporary password are generated after creation.'}>
        <form onSubmit={editing ? saveEdit : create} className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name" required value={form.fullName} onChange={change('fullName')}/><Field label="Education / Qualifications" required value={form.qualifications} onChange={change('qualifications')} placeholder="MBBS, MD"/>
          {!editing ? <><Field label="Email (optional)" type="email" value={form.email} onChange={change('email')}/><Field label="Phone (optional)" value={form.phone} onChange={change('phone')}/></> : <><Field label="Email (optional)" type="email" value={form.email} onChange={change('email')}/><Field label="Phone" value={form.phone} onChange={change('phone')}/><Field label="Specialization" required value={form.specialization} onChange={change('specialization')}/><Field label="Experience (years)" type="number" min="0" max="80" required value={form.experienceYears} onChange={change('experienceYears')}/><Field label="Consultation fee" type="number" min="0" step="0.01" required value={form.consultationFee} onChange={change('consultationFee')}/><Field label="Languages (comma separated)" value={form.languages} onChange={change('languages')} placeholder="English, Hindi"/><label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold text-slate-700">Bio</span><textarea rows={2} value={form.bio} onChange={change('bio')} className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm outline-none focus:border-teal"/></label></>}
          {!editing && <>
            <SelectField label="Hospital" required value={form.hospitalId} onChange={change('hospitalId')}><option value="">Choose a hospital</option>{hospitals.map((hospital) => <option key={hospital.id} value={hospital.id}>{hospital.name}</option>)}</SelectField>
            <SelectField label="Department" required disabled={!form.hospitalId} value={form.departmentId} onChange={chooseDepartment}>
              <option value="">{form.hospitalId ? 'Choose a department' : 'Choose a hospital first'}</option>
              {departmentGroups.map((group) => <optgroup key={group.name} label={group.name}>{group.departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}</optgroup>)}
              {customDepartments.length > 0 && <optgroup label="Custom departments">{customDepartments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}</optgroup>}
              <option value="__add_custom_department__">+ Add custom department</option>
            </SelectField>
            {customOpen && <div className="rounded-xl border border-teal/20 bg-teal/[.035] p-3 sm:col-span-2"><p className="text-sm font-bold">Add a department to this hospital</p><div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"><Field label="Department name" value={customName} onChange={(event) => setCustomName(event.target.value)} required/><Field label="Description (optional)" value={customDescription} onChange={(event) => setCustomDescription(event.target.value)}/><Button type="button" disabled={customSaving} onClick={addCustomDepartment}>{customSaving ? 'Adding…' : '+ Add custom department'}</Button></div><button type="button" onClick={() => setCustomOpen(false)} className="mt-2 text-xs font-semibold text-slate-500">Cancel</button></div>}
          </>}
          <div className="flex gap-2 sm:col-span-2"><Button type="submit" disabled={saving || (!editing && (!form.hospitalId || !form.departmentId))}>{saving ? 'Saving…' : editing ? 'Save doctor' : 'Create doctor'}</Button>{editing && <Button type="button" variant="secondary" onClick={cancelEdit}>Cancel edit</Button>}</div>
        </form>
      </Panel>
      <Panel title="Registered doctors">{loading ? <Spinner label="Loading doctors"/> : doctors.length ? <div className="space-y-3">{doctors.map((doctor) => <div key={doctor.id} className="rounded-xl border border-slate-200 p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-bold">{doctor.fullName} <span className="ml-1 rounded bg-slate-100 px-2 py-0.5 text-xs font-mono text-slate-600">{doctor.doctorLoginId || doctor.doctorCode}</span></p><p className="mt-1 text-xs text-teal">{doctor.qualifications} · {doctor.specialization} · {doctor.experienceYears} years · {doctor.email || 'No email'}</p><p className="mt-1 text-xs text-slate-500">{doctor.affiliations?.map((item) => `${item.hospital.name} / ${item.department.name}`).join(' · ')}</p></div><StatusBadge status={doctor.isActive ? 'ACTIVE' : 'INACTIVE'}/></div><div className="mt-3 flex gap-2"><button onClick={() => beginEdit(doctor)} className="rounded-lg px-2 py-1 text-xs font-semibold text-teal hover:bg-teal/10">Edit profile</button><button onClick={() => toggleStatus(doctor)} className={`rounded-lg px-2 py-1 text-xs font-semibold ${doctor.isActive ? 'text-rose-700 hover:bg-rose-50' : 'text-emerald-700 hover:bg-emerald-50'}`}>{doctor.isActive ? 'Deactivate' : 'Activate'}</button></div></div>)}</div> : <EmptyState title="No doctors registered">Doctors added by an admin will appear here.</EmptyState>}</Panel>
    </div>
  </main>;
}

export function AdminAppointments() {
  const [appointments, setAppointments] = useState([]); const [hospitals, setHospitals] = useState([]); const [filters, setFilters] = useState({ status: '', hospitalId: '', date: '' }); const [search, setSearch] = useState(''); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const load = async (event) => { event?.preventDefault(); setLoading(true); setError(''); try { const params = Object.fromEntries(Object.entries(filters).filter(([, value]) => value)); const { data } = await api.get('/admin/appointments', { params: { ...params, limit: 100 } }); setAppointments(data.appointments); } catch (err) { setError(apiError(err)); } finally { setLoading(false); } };
  useEffect(() => { api.get('/admin/hospitals?limit=100').then(({ data }) => setHospitals(data.hospitals)).catch(() => {}); load(); }, []);
  const query = search.trim().toLocaleLowerCase();
  const visibleAppointments = appointments.filter((appointment) => !query || [appointment.patient.fullName, appointment.patient.email, appointment.doctor.fullName, appointment.doctor.doctorCode, appointment.hospital.name, appointment.queue?.tokenLabel].some((value) => String(value || '').toLocaleLowerCase().includes(query)));
  return <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8"><PageTitle eyebrow="Administration" title="Appointments" description="Monitor appointment status, patient, doctor, hospital, and queue token."/><Panel title="Filters"><form onSubmit={load} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"><Field label="Search patient, doctor, hospital, token" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, email, Doctor ID, token"/><SelectField label="Status" value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}><option value="">All statuses</option>{['PENDING', 'CONFIRMED', 'IN_QUEUE', 'COMPLETED', 'CANCELLED'].map((status) => <option key={status} value={status}>{status.replaceAll('_', ' ')}</option>)}</SelectField><SelectField label="Hospital" value={filters.hospitalId} onChange={(event) => setFilters({ ...filters, hospitalId: event.target.value })}><option value="">All hospitals</option>{hospitals.map((hospital) => <option key={hospital.id} value={hospital.id}>{hospital.name}</option>)}</SelectField><Field label="Date" type="date" value={filters.date} onChange={(event) => setFilters({ ...filters, date: event.target.value })}/><div className="flex items-end"><Button type="submit" disabled={loading}><CalendarDays size={15}/>{loading ? 'Loading…' : 'Apply filters'}</Button></div></form></Panel><ErrorBox onRetry={load}>{error}</ErrorBox><Panel className="mt-5" title={`${visibleAppointments.length} matching appointments`}>{loading ? <Spinner label="Loading appointments"/> : visibleAppointments.length ? <AppointmentTable appointments={visibleAppointments}/> : <EmptyState title="No appointments match these filters">Try another search or filter, or check back after a patient books an appointment.</EmptyState>}</Panel></main>;
}
