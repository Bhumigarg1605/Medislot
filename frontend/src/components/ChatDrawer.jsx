import { useEffect, useState } from 'react';
import { Bot, Check, MessageCircle, Send, X } from 'lucide-react';
import api, { apiError } from '../api';
import { useAuth } from '../context/AuthContext';
import { Button, ErrorBox, Spinner } from './ui';

export default function ChatDrawer() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [pendingAction, setPendingAction] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);
  const storageKey = user?.id ? `medislot_chat_messages:${user.id}` : null;
  useEffect(() => {
    if (!storageKey) { setMessages([]); return; }
    try { setMessages(JSON.parse(sessionStorage.getItem(storageKey) || '[]')); } catch { setMessages([]); }
  }, [storageKey]);
  useEffect(() => { if (storageKey) sessionStorage.setItem(storageKey, JSON.stringify(messages)); }, [messages, storageKey]);
  if (!user || user.role !== 'PATIENT') return null;

  const send = async (event) => {
    event.preventDefault();
    if (!text.trim() || loading) return;
    const prompt = text.trim(); setText(''); setError(''); setLoading(true);
    const next = [...messages, { role: 'user', text: prompt }]; setMessages(next);
    try {
      const bookingDraft = sessionStorage.getItem('medislot_booking_draft');
      const appointmentId = sessionStorage.getItem('medislot_chat_appointment');
      const sessionContext = { ...(bookingDraft ? { bookingDraft: JSON.parse(bookingDraft) } : {}), ...(appointmentId ? { appointmentId } : {}) };
      const { data } = await api.post('/ai/chat', { message: prompt, sessionContext, ...(sessionContext.bookingDraft?.hospitalId ? { selectedHospitalId: sessionContext.bookingDraft.hospitalId } : {}) });
      setMessages([...next, { role: 'assistant', text: data.message, safetyNotice: data.safetyNotice, isEmergency: data.isEmergency }]);
      setPendingAction(data.proposedAction || null);
    } catch (err) { setError(apiError(err, 'The assistant could not connect right now.')); }
    finally { setLoading(false); }
  };
  const confirmAction = async () => {
    if (!pendingAction) return;
    setActionBusy(true); setError('');
    try {
      if (pendingAction.type === 'BOOK_APPOINTMENT') await api.post('/appointments', pendingAction.payload);
      else if (pendingAction.type === 'CANCEL_APPOINTMENT') await api.patch(`/appointments/${pendingAction.payload.appointmentId}/cancel`, { reason: 'Cancelled by patient through MediSlot assistant' });
      else throw new Error('This assistant action is not supported.');
      setMessages((current) => [...current, { role: 'assistant', text: pendingAction.type === 'BOOK_APPOINTMENT' ? 'Your appointment was submitted and confirmed.' : 'Your cancellation was submitted.' }]);
      setPendingAction(null);
    } catch (err) { setError(apiError(err)); }
    finally { setActionBusy(false); }
  };
  return <>
    <button onClick={() => setOpen(true)} aria-label="Open MediSlot assistant" className="fixed bottom-5 right-5 z-30 grid h-14 w-14 place-items-center rounded-full bg-teal text-white shadow-lg shadow-teal/30 transition hover:scale-105"><MessageCircle size={22}/></button>
    {open && <div className="fixed inset-0 z-50 bg-ink/25" onClick={() => setOpen(false)}><section role="dialog" aria-modal="true" aria-label="MediSlot assistant" onClick={(event) => event.stopPropagation()} className="absolute bottom-0 right-0 flex h-[min(88vh,700px)] w-full flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:bottom-5 sm:right-5 sm:w-[420px] sm:rounded-3xl"><header className="flex items-center justify-between bg-ink px-5 py-4 text-white"><div className="flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-white/10"><Bot size={20}/></span><div><h2 className="font-bold">MediSlot assistant</h2><p className="text-xs text-white/70">Discovery and booking help</p></div></div><button aria-label="Close assistant" onClick={() => setOpen(false)} className="grid h-9 w-9 place-items-center rounded-lg hover:bg-white/10"><X size={18}/></button></header>
      <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50 p-4">{messages.length === 0 && <div className="rounded-2xl bg-white p-4 text-sm leading-6 text-slate-600 shadow-sm">Ask about participating hospitals, departments, doctors, or appointment booking. This assistant does not diagnose or prescribe.</div>}{messages.map((message, index) => <div key={index} className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-6 ${message.role === 'user' ? 'ml-auto bg-teal text-white' : 'bg-white text-ink shadow-sm'} ${message.isEmergency ? 'border-2 border-rose-400 bg-rose-50 text-rose-900' : ''}`}><p>{message.text}</p>{message.safetyNotice && <p className="mt-2 border-t border-slate-200 pt-2 text-xs text-slate-500">{message.safetyNotice}</p>}</div>)}{loading && <Spinner label="Checking live MediSlot information"/>}</div>
      {pendingAction && <div className="border-t border-amber-200 bg-amber-50 p-4"><div className="flex items-start gap-2"><Check size={17} className="mt-0.5 text-amber-700"/><div className="flex-1"><p className="text-sm font-bold text-amber-950">Review before confirming</p><p className="mt-1 text-xs text-amber-900">{pendingAction.type === 'BOOK_APPOINTMENT' ? `Book ${pendingAction.payload.appointmentDate} at ${pendingAction.payload.slotStartTime}?` : 'Cancel this appointment?'}</p><div className="mt-3 flex gap-2"><Button onClick={confirmAction} disabled={actionBusy}>{actionBusy ? 'Submitting…' : 'Confirm'}</Button><Button variant="secondary" onClick={() => setPendingAction(null)} disabled={actionBusy}>Cancel</Button></div></div></div></div>}
      <div className="border-t border-slate-200 p-3"><ErrorBox>{error}</ErrorBox><form onSubmit={send} className="mt-2 flex gap-2"><input value={text} onChange={(event) => setText(event.target.value)} placeholder="Ask about finding care…" className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3.5 py-3 text-sm outline-none focus:border-teal focus:ring-2 focus:ring-teal/15"/><button disabled={loading || !text.trim()} aria-label="Send message" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-teal text-white disabled:opacity-40"><Send size={17}/></button></form></div>
    </section></div>}
  </>;
}
