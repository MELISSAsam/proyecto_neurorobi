import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { KeyRound, Check, X, Ban, Clock, RefreshCw, UserRound } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { usePatients } from '../context/PatientContext';
import { RequestAccessModal } from '../components/forms/RequestAccessModal';
import type { AccessRequest, AccessRequestStatus } from '../types';

const API = `${import.meta.env.VITE_API_URL}/api/access-requests`;
const when = (v: string | null) => v ? new Date(v).toLocaleString('es-EC', { timeZone: 'America/Guayaquil', dateStyle: 'medium', timeStyle: 'short' }) : '';
const errorText = (err: unknown, fallback: string) => axios.isAxiosError(err) && err.response?.data?.error ? String(err.response.data.error) : fallback;

const STATUS: Record<AccessRequestStatus, { label: string; style: string }> = {
  PENDIENTE: { label: 'Pendiente', style: 'bg-amber-50 text-amber-700 border-amber-100' },
  APROBADA: { label: 'Aprobada', style: 'bg-emerald-50 text-emerald-700 border-emerald-100' },
  RECHAZADA: { label: 'Rechazada', style: 'bg-rose-50 text-rose-700 border-rose-100' },
  REVOCADA: { label: 'Revocada', style: 'bg-slate-100 text-slate-600 border-slate-200' },
  VENCIDA: { label: 'Vencida', style: 'bg-slate-100 text-slate-600 border-slate-200' },
};
const Chip = ({ s }: { s: AccessRequestStatus }) => <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${STATUS[s].style}`}>{STATUS[s].label}</span>;

interface Candidate { id: string; name: string; age: number; therapists: string[]; sessions: number; pendingRequest: boolean }

export function AccessRequests({ onToast }: { onToast: (msg: string, type?: 'success' | 'warning' | 'info') => void }) {
  const { user } = useAuth();
  const { reloadRecords } = usePatients();
  const isTherapist = user?.accessLevel === 'TERAPEUTA';
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [requestFor, setRequestFor] = useState<Candidate | null>(null);

  const fetchAll = useCallback(
    () => Promise.all([axios.get(API), isTherapist ? axios.get(`${API}/candidates`) : Promise.resolve({ data: [] })]),
    [isTherapist]);
  // Carga inicial: los estados se actualizan al llegar la respuesta.
  useEffect(() => {
    let alive = true;
    fetchAll()
      .then(([r, c]) => { if (alive) { setRequests(r.data); setCandidates(c.data); } })
      .catch(err => { if (alive) setError(errorText(err, 'No se pudieron cargar las solicitudes.')); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [fetchAll]);
  // Recarga manual o tras una acción.
  const load = async () => {
    setLoading(true); setError('');
    try {
      const [r, c] = await fetchAll();
      setRequests(r.data); setCandidates(c.data);
    } catch (err) { setError(errorText(err, 'No se pudieron cargar las solicitudes.')); }
    finally { setLoading(false); }
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold text-teal-600 uppercase tracking-widest">Privacidad clínica</p>
          <h1 className="text-2xl font-black text-slate-800 mt-2">{isTherapist ? 'Acceso a terapias de otros' : 'Solicitudes de acceso'}</h1>
          <p className="text-sm text-slate-500 mt-2 max-w-2xl">
            {isTherapist
              ? 'Ves todas tus terapias sin pedir nada. Solo necesitas solicitar acceso para consultar lo que hicieron otros terapeutas.'
              : 'Los terapeutas solo ven sus propias terapias. Aquí apruebas o rechazas cuando piden consultar las de otros colegas.'}
          </p>
        </div>
        <button onClick={() => void load()} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50">
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Actualizar
        </button>
      </header>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error}</div>}

      {isTherapist
        ? <TherapistView requests={requests} candidates={candidates} loading={loading} onRequest={setRequestFor} />
        : <AdminView requests={requests} loading={loading} onChanged={async (msg) => { onToast(msg); await load(); }} onError={(msg) => onToast(msg, 'warning')} />}

      {requestFor && (
        <RequestAccessModal
          patient={requestFor}
          onClose={() => setRequestFor(null)}
          onSent={async () => { setRequestFor(null); onToast('Solicitud enviada al administrador'); reloadRecords(); await load(); }}
        />
      )}
    </div>
  );
}

function TherapistView({ requests, candidates, loading, onRequest }: { requests: AccessRequest[]; candidates: Candidate[]; loading: boolean; onRequest: (c: Candidate) => void }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2 items-start">
      <section className="rounded-2xl bg-white border border-slate-100 p-4 sm:p-5">
        <h2 className="font-bold text-slate-800 text-sm">Mis solicitudes</h2>
        <div className="mt-4 space-y-3">
          {requests.map(r => (
            <article key={r.id} className="rounded-xl border border-slate-100 p-3">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-sm text-slate-700 truncate">{r.patient.name}</strong>
                <Chip s={r.effectiveStatus} />
              </div>
              <p className="mt-1 text-xs text-slate-500">{r.reason}</p>
              <p className="mt-2 text-[11px] text-slate-400">
                Enviada {when(r.createdAt)}
                {r.reviewedBy && <> · {(r.effectiveStatus === 'VENCIDA' ? 'aprobada' : STATUS[r.effectiveStatus].label.toLowerCase())} por {r.reviewedBy.name}</>}
                {r.effectiveStatus === 'APROBADA' && <> · {r.expiresAt ? `vigente hasta ${when(r.expiresAt)}` : 'sin vencimiento'}</>}
                {r.effectiveStatus === 'VENCIDA' && r.expiresAt && <> · venció {when(r.expiresAt)}</>}
              </p>
              {r.reviewComment && <p className="mt-1 text-[11px] text-slate-500 italic">“{r.reviewComment}”</p>}
            </article>
          ))}
          {!loading && !requests.length && <p className="text-sm text-slate-400 py-4">Aún no has enviado solicitudes.</p>}
        </div>
      </section>

      <section className="rounded-2xl bg-white border border-slate-100 p-4 sm:p-5">
        <h2 className="font-bold text-slate-800 text-sm">Pacientes de otros terapeutas</h2>
        <p className="mt-1 text-xs text-slate-500">Para los pacientes que atiendes junto a otros colegas, usa el aviso que aparece en su ficha en <em>Gestión de Pacientes</em>.</p>
        <div className="mt-4 divide-y divide-slate-50">
          {candidates.map(c => (
            <div key={c.id} className="flex items-center justify-between gap-3 py-3">
              <div className="flex items-center gap-3 min-w-0">
                <span className="h-9 w-9 shrink-0 rounded-full bg-slate-50 text-slate-400 flex items-center justify-center"><UserRound size={15} /></span>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-700 truncate">{c.name}</p>
                  <p className="text-[11px] text-slate-400 truncate">{c.therapists.length ? `Atiende: ${c.therapists.join(', ')}` : 'Sin terapeuta asignado'} · {c.sessions} {c.sessions === 1 ? 'terapia' : 'terapias'}</p>
                </div>
              </div>
              {c.pendingRequest
                ? <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-amber-700"><Clock size={12} /> Enviada</span>
                : <button onClick={() => onRequest(c)} className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-teal-50 px-3 py-2 text-[11px] font-bold text-teal-700 hover:bg-teal-100"><KeyRound size={12} /> Solicitar acceso</button>}
            </div>
          ))}
          {!loading && !candidates.length && <p className="text-sm text-slate-400 py-4">No hay pacientes de otros terapeutas pendientes de acceso.</p>}
        </div>
      </section>
    </div>
  );
}

type Tab = 'pending' | 'active' | 'history';

function AdminView({ requests, loading, onChanged, onError }: { requests: AccessRequest[]; loading: boolean; onChanged: (msg: string) => Promise<void>; onError: (msg: string) => void }) {
  const [tab, setTab] = useState<Tab>('pending');
  const [busy, setBusy] = useState('');
  const [days, setDays] = useState<Record<string, string>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const groups = useMemo(() => ({
    pending: requests.filter(r => r.effectiveStatus === 'PENDIENTE'),
    active: requests.filter(r => r.effectiveStatus === 'APROBADA'),
    history: requests.filter(r => !['PENDIENTE', 'APROBADA'].includes(r.effectiveStatus)),
  }), [requests]);

  const decide = async (r: AccessRequest, decision: 'APROBADA' | 'RECHAZADA' | 'REVOCADA') => {
    setBusy(r.id);
    try {
      const d = days[r.id] || '';
      await axios.patch(`${API}/${r.id}`, { decision, comment: comments[r.id] || '', ...(decision === 'APROBADA' ? { expiresInDays: d ? Number(d) : null } : {}) });
      await onChanged(decision === 'APROBADA' ? `Acceso aprobado para ${r.requester.name}` : decision === 'RECHAZADA' ? 'Solicitud rechazada' : `Acceso revocado a ${r.requester.name}`);
    } catch (err) { onError(errorText(err, 'No se pudo guardar la decisión')); }
    finally { setBusy(''); }
  };

  const tabs: { id: Tab; label: string }[] = [
    { id: 'pending', label: `Pendientes (${groups.pending.length})` },
    { id: 'active', label: `Accesos vigentes (${groups.active.length})` },
    { id: 'history', label: 'Historial' },
  ];
  const list = groups[tab];

  return (
    <section className="rounded-2xl bg-white border border-slate-100 p-4 sm:p-5">
      <div role="tablist" className="flex flex-wrap gap-2">
        {tabs.map(t => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={`rounded-xl px-3 py-2 text-xs font-bold ${tab === t.id ? 'bg-teal-600 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}>{t.label}</button>
        ))}
      </div>

      <div className="mt-4 space-y-3">
        {list.map(r => (
          <article key={r.id} className="rounded-xl border border-slate-100 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm text-slate-700"><strong>{r.requester.name}</strong> quiere ver las terapias de <strong>{r.patient.name}</strong></p>
                <p className="text-[11px] text-slate-400 mt-0.5">{r.requester.email} · {when(r.createdAt)}</p>
              </div>
              <Chip s={r.effectiveStatus} />
            </div>
            <p className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-600"><span className="font-bold text-slate-500">Motivo: </span>{r.reason}</p>

            {r.effectiveStatus === 'PENDIENTE' && (
              <div className="mt-3 grid gap-2 sm:grid-cols-[180px_minmax(0,1fr)]">
                <label className="text-[11px] font-bold text-slate-500">Vigencia
                  <select value={days[r.id] || ''} onChange={e => setDays(v => ({ ...v, [r.id]: e.target.value }))} className="mt-1 w-full rounded-lg border border-slate-200 p-2 text-xs font-normal text-slate-700">
                    <option value="">Hasta que la revoque</option>
                    <option value="1">1 día</option>
                    <option value="7">7 días</option>
                    <option value="30">30 días</option>
                  </select>
                </label>
                <label className="text-[11px] font-bold text-slate-500">Comentario (opcional)
                  <input value={comments[r.id] || ''} maxLength={500} onChange={e => setComments(v => ({ ...v, [r.id]: e.target.value }))} className="mt-1 w-full rounded-lg border border-slate-200 p-2 text-xs font-normal text-slate-700" />
                </label>
                <div className="sm:col-span-2 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
                  <button disabled={busy === r.id} onClick={() => void decide(r, 'RECHAZADA')} className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-100 bg-rose-50 px-4 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-40"><X size={13} /> Rechazar</button>
                  <button disabled={busy === r.id} onClick={() => void decide(r, 'APROBADA')} className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-bold text-white hover:bg-teal-700 disabled:opacity-40"><Check size={13} /> Aprobar</button>
                </div>
              </div>
            )}

            {r.effectiveStatus === 'APROBADA' && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-500">Aprobada por {r.reviewedBy?.name || '—'} · {r.expiresAt ? `vence ${when(r.expiresAt)}` : 'sin vencimiento'}</p>
                <button disabled={busy === r.id} onClick={() => void decide(r, 'REVOCADA')} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-40"><Ban size={13} /> Revocar acceso</button>
              </div>
            )}

            {tab === 'history' && r.reviewedBy && (
              <p className="mt-2 text-[11px] text-slate-400">{r.effectiveStatus === 'VENCIDA' ? 'Aprobada' : STATUS[r.effectiveStatus].label} por {r.reviewedBy.name} · {when(r.reviewedAt)}{r.reviewComment ? ` · “${r.reviewComment}”` : ''}</p>
            )}
          </article>
        ))}
        {!loading && !list.length && (
          <p className="text-sm text-slate-400 py-6 text-center">
            {tab === 'pending' ? 'No hay solicitudes pendientes.' : tab === 'active' ? 'Ningún terapeuta tiene accesos vigentes.' : 'Aún no hay solicitudes cerradas.'}
          </p>
        )}
      </div>
    </section>
  );
}
