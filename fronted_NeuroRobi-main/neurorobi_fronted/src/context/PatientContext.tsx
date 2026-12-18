import React, { createContext, useContext, useState, useEffect } from 'react';
import axios from 'axios';
import type { Patient, ClinicalSession, ClinicalDiagnosis } from '../types';
import { useAuth } from './AuthContext';

interface PatientContextType {
  patients: Patient[];
  isLoadingRecords: boolean;
  recordsError: string;
  activePatient: Patient | null;
  sessions: ClinicalSession[];
  activeSession: ClinicalSession | null;
  registerPatient: (name: string, birthDate: string, diagnosis: ClinicalDiagnosis, initialObservation: string, profileImage: File | null) => Promise<Patient | undefined>;
  updatePatient: (id: string, name: string, birthDate: string, diagnosis: ClinicalDiagnosis, initialObservation: string, profileImage: File | null) => Promise<Patient | undefined>;
  deletePatient: (id: string) => Promise<boolean>;
  startSession: (patientId: string, serverSessionId?: string) => void;
  drafts: SessionDraft[];
  recoverDraft: (id: string) => Promise<void>;
  discardDraft: (id: string) => Promise<void>;
  endSession: (notes: string, durationSeconds: number, metrics: any, sensorHistory: any[], spikesLog: any[], deviceType?: 'oso' | 'oso') => void;
  updateSessionNotes: (id: string, notes: string) => Promise<void>;
  archiveSession: (session: ClinicalSession) => Promise<void>;
  clearActiveSession: () => void;
  selectPatient: (patient: Patient | null) => void;
  loadDemoSession: () => void;
  reloadRecords: () => void;
}

export interface SessionDraft { id: string; patientId: string; patientName: string; date: string; readings: number; spikes: number; }

// Las sesiones creadas por el servidor al empezar la terapia tienen UUID;
// las locales (demo) usan el prefijo "sess-" y se guardan como sesion nueva.
const isServerDraft = (id: string) => !id.startsWith('sess-');

const PatientContext = createContext<PatientContextType | undefined>(undefined);

const API_URL = `${import.meta.env.VITE_API_URL}/api`;

export const PatientProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const [isLoadingRecords, setIsLoadingRecords] = useState(false);
  const [recordsError, setRecordsError] = useState('');
  const [patients, setPatients] = useState<Patient[]>([]);
  const [sessions, setSessions] = useState<ClinicalSession[]>([]);
  const [activePatient, setActivePatient] = useState<Patient | null>(null);
  const [activeSession, setActiveSession] = useState<ClinicalSession | null>(null);
  const [drafts, setDrafts] = useState<SessionDraft[]>([]);
  // Cambiarlo vuelve a pedir pacientes y terapias (p. ej. tras aprobar un acceso).
  const [reloadKey, setReloadKey] = useState(0);
  const reloadRecords = () => setReloadKey(k => k + 1);

  // Initialize from Backend
  useEffect(() => {
    let cancelled = false;
    const fetchData = async () => {
      setIsLoadingRecords(true); setRecordsError('');
      try {
        const patientsRes = await axios.get(`${API_URL}/patients`);
        if (!cancelled) setPatients(patientsRes.data);
        
        const sessionsRes = await axios.get(`${API_URL}/sessions`);
        if (!cancelled) setSessions(sessionsRes.data);

        const draftsRes = await axios.get(`${API_URL}/sessions/drafts`);
        if (!cancelled) setDrafts(draftsRes.data);
      } catch (err) {
        console.error("Failed to load initial data from backend", err);
        if (!cancelled) setRecordsError("No se pudieron cargar los registros del servidor. Comprueba la conexion y vuelve a iniciar sesion si ha caducado.");
      } finally { if (!cancelled) setIsLoadingRecords(false); }
    };
    if (user && !user.mustChangePassword && (user.accessLevel !== 'SUPERADMINISTRADOR' || user.clinicalRead)) void fetchData();
    else { setActivePatient(null);setActiveSession(null);setPatients([]); setSessions([]); setDrafts([]); setIsLoadingRecords(false); setRecordsError(''); }
    return () => { cancelled = true; };
  }, [user, reloadKey]);

  // Register New Patient
  const registerPatient = async (
    name: string,
    birthDate: string,
    diagnosis: ClinicalDiagnosis,
    initialObservation: string,
    profileImage: File | null
  ): Promise<Patient | undefined> => {
    try {
      const formData = new FormData();
      formData.append('name', name);
      formData.append('birthDate', birthDate);
      formData.append('diagnosis', diagnosis);
      formData.append('initialObservation', initialObservation);
      if (profileImage) {
        formData.append('profileImage', profileImage);
      }

      const res = await axios.post(`${API_URL}/patients`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      const newPatient = res.data;
      setPatients(prev => [newPatient, ...prev]);
      return newPatient;
    } catch (err) {
      console.error("Failed to register patient", err);
    }
  };

  // Update Existing Patient
  const updatePatient = async (
    id: string,
    name: string,
    birthDate: string,
    diagnosis: ClinicalDiagnosis,
    initialObservation: string,
    profileImage: File | null
  ): Promise<Patient | undefined> => {
    try {
      const formData = new FormData();
      formData.append('name', name);
      formData.append('birthDate', birthDate);
      formData.append('diagnosis', diagnosis);
      formData.append('initialObservation', initialObservation);
      if (profileImage) {
        formData.append('profileImage', profileImage);
      }

      const res = await axios.put(`${API_URL}/patients/${id}`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      const updated = res.data;
      setPatients(prev => prev.map(p => p.id === id ? updated : p));
      if (activePatient?.id === id) {
        setActivePatient(updated);
      }
      return updated;
    } catch (err) {
      console.error("Failed to update patient", err);
    }
  };

  // Delete Patient
  const deletePatient = async (id: string): Promise<boolean> => {
    try {
      await axios.delete(`${API_URL}/patients/${id}`);
      setPatients(prev => prev.filter(p => p.id !== id));
      setSessions(prev => prev.filter(s => s.patientId !== id));
      if (activePatient?.id === id) {
        setActivePatient(null);
      }
      return true;
    } catch (err) {
      console.error("Failed to delete patient", err);
      return false;
    }
  };

  // Start Therapy Session
  const startSession = async (patientId: string, serverSessionId?: string) => {
    const patient = patients.find(p => p.id === patientId);
    if (!patient) return;

    // Set active patient
    setActivePatient(patient);

    try {
      await axios.put(`${API_URL}/patients/${patientId}/status`, { status: 'En Sesión' });
      setPatients(prev => prev.map(p => p.id === patientId ? { ...p, status: 'En Sesión' } : p));
    } catch (e) {
      console.error("Failed to update status", e);
    }

    // Create draft active session
    const draftSession: ClinicalSession = {
      id: serverSessionId || `sess-${Date.now()}`,
      patientId: patient.id,
      patientName: patient.name,
      date: new Date().toISOString(),
      specialistName: user?.name,
      specialistId: user?.id,
      durationSeconds: 0,
      specialistRole: 'PSICOLOGIA_CLINICA', // Initial default role
      notes: '',
      deviceType: 'oso',
      metrics: {
        avgHeartRate: 0,
        maxHeartRate: 0,
        minHeartRate: 0,
        avgHugForce: 0,
        maxHugForce: 0,
        comfortIndex: 0,
        bilateralSync: 0,
        motorFatigueScore: 0,
        stereotypicalCount: 0,
        calmStatePercentage: 100,
        spikesCount: 0
      },
      sensorHistory: [],
      spikesLog: []
    };

    setActiveSession(draftSession);
  };

  // End Session (freezes stream and holds calculations in temporary active state)
  const endSession = (
    notes: string,
    durationSeconds: number,
    metrics: any,
    sensorHistory: any[],
    spikesLog: any[],
    deviceType?: 'oso' | 'oso'
  ) => {
    if (!activeSession) return;

    const finalizedSession: ClinicalSession = {
      ...activeSession,
      notes,
      durationSeconds,
      completedAt: new Date().toISOString(),
      metrics,
      sensorHistory,
      deviceId:sensorHistory.find(r=>r.deviceId)?.deviceId,
      spikesLog,
      deviceType: deviceType ?? (activeSession.deviceType || 'oso')
    };

    setActiveSession(finalizedSession);
  };

  const updateSessionNotes = async (id: string, notes: string) => {
    await axios.patch(`${API_URL}/sessions/${encodeURIComponent(id)}/notes`, { notes });
    setSessions(previous => previous.map(session => session.id === id ? { ...session, notes } : session));
  };

  // Archive session in shared clinical history
  const archiveSession = async (session: ClinicalSession) => {
    try {
      // Si la sesion ya existe como borrador en el servidor (con sus lecturas),
      // solo se cierra: no se reenvian ni duplican las lecturas.
      const payload = isServerDraft(session.id)
        ? { draftId: session.id, patientId: session.patientId, durationSeconds: session.durationSeconds, notes: session.notes, specialistRole: session.specialistRole, metrics: session.metrics }
        : { ...session, specialistId: user?.id };
      const res = await axios.post(`${API_URL}/sessions`, payload);
      
      setSessions(prev => [res.data, ...prev.filter(s => s.id !== res.data.id)]);
      setDrafts(prev => prev.filter(d => d.id !== session.id));

      if (activePatient) {
        await axios.put(`${API_URL}/patients/${activePatient.id}/status`, { status: 'Sesión Completada' });
        setPatients(prev => prev.map(p => 
          p.id === activePatient.id ? { ...p, status: 'Sesión Completada' } : p
        ));
      }

    } catch (e) {
      console.error("Failed to archive session", e);
      throw e;
    }

    // Reset session states
    setActiveSession(null);
    setActivePatient(null);
  };

  const discardDraft = async (id: string) => {
    await axios.post(`${API_URL}/sessions/${encodeURIComponent(id)}/discard`);
    setDrafts(prev => prev.filter(d => d.id !== id));
  };

  // Reabre una terapia interrumpida con las lecturas guardadas en el servidor
  // para revisar el informe y guardarlo.
  const recoverDraft = async (id: string) => {
    const { data } = await axios.get<ClinicalSession>(`${API_URL}/sessions/${encodeURIComponent(id)}`);
    const patient = patients.find(p => p.id === data.patientId);
    if (!patient) throw new Error('Paciente no disponible');
    const received = data.sensorHistory.map(r => (r as { receivedAt?: string }).receivedAt).filter((v): v is string => !!v);
    const endMs = received.length ? Date.parse(received[received.length - 1]) : Date.parse(data.date);
    const durationSeconds = Math.max(0, Math.round((endMs - Date.parse(data.date)) / 1000));
    setActivePatient(patient);
    setActiveSession({ ...data, durationSeconds, completedAt: new Date().toISOString(), specialistName: data.specialistName || user?.name });
  };

  const clearActiveSession = async () => {
    // Terapia sin mediciones: el borrador vacio se descarta en el servidor.
    if (activeSession && isServerDraft(activeSession.id) && !activeSession.completedAt) {
      await discardDraft(activeSession.id).catch(() => {});
    }
    if (activePatient) {
      try {
        await axios.put(`${API_URL}/patients/${activePatient.id}/status`, { status: 'Listo para Consulta' });
        setPatients(prev => prev.map(p => 
          p.id === activePatient.id ? { ...p, status: 'Listo para Consulta' } : p
        ));
      } catch (e) {
        console.error("Failed to clear session status", e);
      }
    }
    setActiveSession(null);
    setActivePatient(null);
  };

  const selectPatient = (patient: Patient | null) => {
    setActivePatient(patient);
  };

  const loadDemoSession = () => {
    const patient = patients[0];
    if (!patient) return;
    setActivePatient(patient);
    
    const draftSession: ClinicalSession = {
      id: `sess-demo-${Date.now()}`,
      patientId: patient.id,
      patientName: patient.name,
      date: new Date().toISOString(),
      specialistName: user?.name,
      specialistId: user?.id,
      durationSeconds: 120,
      specialistRole: 'PSICOLOGIA_CLINICA',
      notes: 'Sesión de demostración cargada automáticamente para auditoría clínica.',
      deviceType: 'oso',
      metrics: {
        avgHeartRate: 92,
        maxHeartRate: 124,
        minHeartRate: 78,
        avgHugForce: 54,
        maxHugForce: 88,
        comfortIndex: 82,
        bilateralSync: 78,
        motorFatigueScore: 2,
        stereotypicalCount: 3,
        calmStatePercentage: 85,
        spikesCount: 2
      },
      sensorHistory: [],
      spikesLog: []
    };
    setActiveSession(draftSession);
  };

  return (
    <PatientContext.Provider
      value={{
        patients,
        isLoadingRecords,
        recordsError,
        activePatient,
        sessions,
        activeSession,
        registerPatient,
        updatePatient,
        deletePatient,
        startSession,
        drafts,
        recoverDraft,
        discardDraft,
        endSession,
        archiveSession,
        updateSessionNotes,
        clearActiveSession,
        selectPatient,
        loadDemoSession,
        reloadRecords
      }}
    >
      {children}
    </PatientContext.Provider>
  );
};

export const usePatients = () => {
  const context = useContext(PatientContext);
  if (!context) {
    throw new Error('usePatients must be used within a PatientProvider');
  }
  return context;
};
