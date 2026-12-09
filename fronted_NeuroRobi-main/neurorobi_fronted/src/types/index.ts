export type Screen = 'directory' | 'patients' | 'telemetry' | 'report' | 'history' | 'security' | 'access' | `admin-${import('../pages/AdminConsole').AdminSection}`;
// Absolute TypeScript safety interfaces for Neurorobi IoT clinical platform

export type SpecialistRole = 'PSICOLOGIA_CLINICA' | 'EDUCACION_ESPECIAL' | 'FISIOTERAPIA' | 'ADMIN';

export type ClinicalDiagnosis = string;

export type PatientStatus = 
  | 'Listo para Consulta' 
  | 'En Sesión' 
  | 'Sesión Completada';

export interface Patient {
  id: string;
  name: string;
  // Calculada por el servidor a partir de birthDate.
  age: number;
  birthDate: string; // AAAA-MM-DD
  diagnosis: ClinicalDiagnosis;
  status: PatientStatus;
  initialObservation: string;
  profileImageUrl?: string | null;
  registeredAt: string;
  // PROPIO: paciente asignado. CONSULTA: solo lectura por un acceso aprobado.
  accessMode?: 'PROPIO' | 'CONSULTA';
  // Terapias de otros profesionales que el terapeuta aún no puede ver.
  hiddenSessions?: number;
  pendingRequest?: boolean;
}

export type AccessRequestStatus = 'PENDIENTE' | 'APROBADA' | 'RECHAZADA' | 'REVOCADA' | 'VENCIDA';

export interface AccessRequest {
  id: string;
  status: Exclude<AccessRequestStatus, 'VENCIDA'>;
  effectiveStatus: AccessRequestStatus;
  reason: string;
  createdAt: string;
  reviewedAt: string | null;
  reviewComment: string | null;
  expiresAt: string | null;
  requester: { id: string; name: string; email: string };
  patient: { id: string; name: string };
  reviewedBy: { id: string; name: string } | null;
}

export interface SensorReading {
  deviceId?: string;
  receivedAt?: string;
  elapsedMs?: number;
  timestamp: string; // HH:MM:SS
  deviceType: 'oso';
  // Métricas del Peluche NeuroRobi (ESP32)
  flexIzq?: number;    // ADC GPIO 32 (Apretón)
  flexDer?: number;    // ADC GPIO 33 (Flexión derecha)
  apreton?: boolean;   // true si flexIzq > 600
  nivelDer?: number;   // 1 a 10
  switchIzq?: boolean; // Final de carrera izquierdo (GPIO 18)
  switchDer?: boolean; // Final de carrera derecho (GPIO 19)
  mpu?: boolean;       // MPU6050 OK
  accX?: number;       // Acelerómetro X (g)
  accY?: number;       // Acelerómetro Y (g)
  accZ?: number;       // Acelerómetro Z (g)
  giroX?: number;      // Giroscopio X (°/s)
  giroY?: number;      // Giroscopio Y (°/s)
  giroZ?: number;      // Giroscopio Z (°/s)
  movimiento?: number; // 0 a 100
  // Campos heredados / mapeados
  hugForce: number; // 0 to 100
  rotationX: number; // -180 to 180
  rotationY: number; // -180 to 180
  rotationZ: number; // -180 to 180
  heartRate: number; // -1 cuando no hay pulsómetro
  switch1?: boolean;
  switch2?: boolean;
  switch1Duration?: number;
  switch2Duration?: number;
  shakeIntensity?: number;
}

export interface SpikesLogItem {
  deviceType: 'oso';
  id: string;
  timestamp: string; // HH:MM:SS
  type: 'Presión' | 'Frecuencia Cardíaca' | 'Cinemática' | 'Flexión Articular';
  value: number;
  alertText: string;
  severity: 'warning' | 'critical';
}

export interface SessionMetrics {
  avgHeartRate: number;
  maxHeartRate: number;
  minHeartRate: number;
  avgHugForce: number;
  maxHugForce: number;
  comfortIndex: number; // Calculated % (Psicólogo)
  bilateralSync: number; // Calculated % (Terapeuta Ocupacional)
  motorFatigueScore: number; // (Terapeuta Ocupacional checkmarks)
  stereotypicalCount: number; // Counts of rapid rotations (Neurólogo)
  calmStatePercentage: number; // % of time with stable gyroscope (Neurólogo)
  spikesCount: number;
}

export interface ClinicalSession {
  id: string;
  patientId: string;
  patientName: string;
  specialistId?: string;
  specialistName?: string;
  deviceId?: string;
  date: string;
  durationSeconds: number;
  completedAt?: string;
  specialistRole: SpecialistRole;
  notes: string;
  deviceType: 'oso';
  metrics: SessionMetrics;
  sensorHistory: SensorReading[];
  spikesLog: SpikesLogItem[];
}
