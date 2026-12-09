import { useState } from 'react';
import type { FormEvent } from 'react';
import axios from 'axios';
import { KeyRound, X } from 'lucide-react';

const API = `${import.meta.env.VITE_API_URL}/api/access-requests`;

interface Props {
  patient: { id: string; name: string };
  hiddenSessions?: number;
  onClose: () => void;
  onSent: () => void;
}

// Ventana para que un terapeuta pida al administrador ver las terapias
// que otros profesionales realizaron con un paciente.
export function RequestAccessModal({ patient, hiddenSessions, onClose, onSent }: Props) {
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const length = reason.trim().length;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true); setError('');
    try {
      await axios.post(API, { patientId: patient.id, reason: reason.trim() });
      onSent();
    } catch (err) {
      setError(axios.isAxiosError(err) && err.response?.data?.error ? err.response.data.error : 'No se pudo enviar la solicitud. Inténtalo de nuevo.');
    } finally { setSending(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/40 p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="request-access-title">
      <form onSubmit={submit} className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-white p-5 sm:p-6 shadow-xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="h-10 w-10 shrink-0 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center"><KeyRound size={18} /></span>
            <div>
              <h2 id="request-access-title" className="text-sm font-bold text-slate-800">Solicitar acceso</h2>
              <p className="text-xs text-slate-500">Paciente: <strong className="text-slate-700">{patient.name}</strong></p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-50 hover:text-slate-700"><X size={16} /></button>
        </div>

        <p className="text-xs leading-relaxed text-slate-600">
          {hiddenSessions
            ? <>Hay <strong>{hiddenSessions} {hiddenSessions === 1 ? 'terapia' : 'terapias'}</strong> de otros profesionales con este paciente. </>
            : <>Este paciente lo atiende otro profesional. </>}
          Un administrador revisará tu solicitud. Si la aprueba, podrás <strong>consultarlas</strong> (solo lectura).
        </p>

        <label className="block text-xs font-bold text-slate-600">
          Motivo de la solicitud
          <textarea
            value={reason}
            onChange={e => setReason(e.target.value)}
            rows={4}
            maxLength={500}
            required
            placeholder="Ej.: Necesito revisar la evolución previa para planificar la terapia."
            className="mt-1.5 w-full rounded-xl border border-slate-200 p-3 text-sm font-normal text-slate-700 outline-none focus:ring-2 focus:ring-teal-500"
          />
          <span className={`mt-1 block text-[11px] font-normal ${length > 0 && length < 10 ? 'text-amber-600' : 'text-slate-400'}`}>
            {length < 10 ? `Mínimo 10 caracteres (${length}/10)` : `${length}/500`}
          </span>
        </label>

        {error && <p role="alert" className="rounded-xl bg-rose-50 border border-rose-100 p-3 text-xs text-rose-700">{error}</p>}

        <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-50">Cancelar</button>
          <button type="submit" disabled={sending || length < 10} className="rounded-xl bg-teal-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-teal-700 disabled:opacity-40">
            {sending ? 'Enviando…' : 'Enviar solicitud'}
          </button>
        </div>
      </form>
    </div>
  );
}
