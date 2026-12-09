import { Router } from 'express';
import { prisma } from '../shared/db';
import { handleUpload } from '../middleware/upload';
import { authenticate, actor, allowedPatient, auditClinical, audit, managerOnly, fail, readablePatientScope, readablePatient, sessionScope, type Actor } from '../shared/security';
import { patientInclude, presentPatient, parseBirthDate, diagnosisRef } from '../shared/patient-data';
const router = Router();
router.use(authenticate);
// Para cada paciente agrega:
//   accessMode: PROPIO (paciente asignado) | CONSULTA (solo lectura, acceso aprobado)
//   hiddenSessions: terapias de otros profesionales que el terapeuta aun no puede ver
//   pendingRequest: si ya envio una solicitud que espera respuesta
async function withAccessInfo<T extends { id: string }>(u: Actor, patients: T[]) {
    if (u.accessLevel !== 'TERAPEUTA' || !patients.length)
        return patients.map(p => ({ ...p, accessMode: 'PROPIO', hiddenSessions: 0, pendingRequest: false }));
    const ids = patients.map(p => p.id);
    const [totals, visible, assigned, pending] = await Promise.all([
        prisma.clinicalSession.groupBy({ by: ['patientId'], where: { patientId: { in: ids } }, _count: { _all: true } }),
        prisma.clinicalSession.groupBy({ by: ['patientId'], where: { AND: [{ patientId: { in: ids } }, sessionScope(u)] }, _count: { _all: true } }),
        prisma.patientAssignment.findMany({ where: { specialistId: u.id, patientId: { in: ids } }, select: { patientId: true } }),
        prisma.accessRequest.findMany({ where: { requesterId: u.id, status: 'PENDIENTE', patientId: { in: ids } }, select: { patientId: true } }),
    ]);
    const total = new Map(totals.map(t => [t.patientId, t._count._all])), seen = new Map(visible.map(t => [t.patientId, t._count._all]));
    const own = new Set(assigned.map(a => a.patientId)), waiting = new Set(pending.map(r => r.patientId));
    return patients.map(p => ({ ...p, accessMode: own.has(p.id) ? 'PROPIO' : 'CONSULTA', hiddenSessions: Math.max(0, (total.get(p.id) || 0) - (seen.get(p.id) || 0)), pendingRequest: waiting.has(p.id) }));
}
router.get('/', async (_req, res) => { const u = actor(res); await auditClinical(u, 'patients:list'); const patients = await prisma.patient.findMany({ where: readablePatientScope(u), include: { ...patientInclude, _count: { select: { sessions: { where: sessionScope(u) } } } }, orderBy: { registeredAt: 'desc' } }); res.json(await withAccessInfo(u, patients.map(presentPatient))); });
router.get('/:id', async (req, res) => { const u = actor(res), id = String(req.params.id); await readablePatient(u, id); await auditClinical(u, `patient:${id}`); const patient = await prisma.patient.findUnique({ where: { id }, include: { ...patientInclude, sessions: { where: sessionScope(u), select: { id: true, date: true, durationSeconds: true, specialistRole: true, notes: true }, orderBy: { date: 'desc' } } } }); res.json((await withAccessInfo(u, [presentPatient(patient!)]))[0]); });
router.post('/', async (req, res) => {
    const u = actor(res);
    if (u.accessLevel === 'SUPERADMINISTRADOR' && !u.clinicalRead)
        fail(403, 'Permiso clinico requerido');
    await handleUpload('profileImage')(req, res);
    const { name, birthDate, diagnosis, initialObservation } = req.body || {};
    if (typeof name !== 'string' || !name.trim())
        fail(400, 'Completa nombre, fecha de nacimiento y diagnostico');
    const born = parseBirthDate(birthDate), diagnosisLink = diagnosisRef(diagnosis);
    const patient = await prisma.$transaction(async (tx) => { const p = await tx.patient.create({ include: patientInclude, data: { name: name.trim().slice(0, 150), birthDate: born, diagnosis: diagnosisLink, initialObservation: typeof initialObservation === 'string' ? initialObservation.slice(0, 10000) : '', institution: { connect: { id: u.institutionId } }, profileImageUrl: req.file ? `/uploads/${req.file.filename}` : null, ...(u.accessLevel === 'TERAPEUTA' ? { assignments: { create: { specialist: { connect: { id: u.id } } } } } : {}) } }); await audit(u, 'PATIENT_CREATE', p.id, 'SUCCESS', tx); return p; });
    res.status(201).json(presentPatient(patient));
});
router.put('/:id', async (req, res) => {
    const u = actor(res), id = String(req.params.id);
    await allowedPatient(u, id);
    await handleUpload('profileImage')(req, res);
    const b = req.body || {}, data: any = {};
    if (b.name !== undefined) {
        if (typeof b.name !== 'string' || !b.name.trim())
            fail(400, 'Nombre requerido');
        data.name = b.name.trim().slice(0, 150);
    }
    if (b.birthDate !== undefined)
        data.birthDate = parseBirthDate(b.birthDate);
    if (b.diagnosis !== undefined)
        data.diagnosis = diagnosisRef(b.diagnosis);
    if (b.initialObservation !== undefined) {
        if (typeof b.initialObservation !== 'string')
            fail(400, 'Observacion invalida');
        data.initialObservation = b.initialObservation.slice(0, 10000);
    }
    if (req.file)
        data.profileImageUrl = `/uploads/${req.file.filename}`;
    const updated = await prisma.$transaction(async (tx) => { const p = await tx.patient.update({ where: { id }, data, include: patientInclude }); await audit(u, 'PATIENT_UPDATE', id, 'SUCCESS', tx); return p; });
    res.json(presentPatient(updated));
});
router.put('/:id/status', async (req, res) => { const u = actor(res), id = String(req.params.id); await allowedPatient(u, id); const status = req.body?.status; if (!['Listo para Consulta', 'En Sesi\u00f3n', 'Sesi\u00f3n Completada'].includes(status))
    fail(400, 'Estado invalido'); res.json(presentPatient(await prisma.patient.update({ where: { id }, data: { status }, include: patientInclude }))); });
router.delete('/:id', async (req, res) => { const u = actor(res); managerOnly(u); const id = String(req.params.id); await allowedPatient(u, id); await prisma.$transaction(async (tx) => { const sessions = await tx.clinicalSession.findMany({ where: { patientId: id }, select: { id: true } }); const sessionId = { in: sessions.map(s => s.id) }; await tx.spikesLogItem.deleteMany({ where: { sessionId } }); await tx.sensorReading.deleteMany({ where: { sessionId } }); await tx.clinicalSession.deleteMany({ where: { patientId: id } }); await tx.telemetryPacket.deleteMany({ where: { patientId: id } }); await tx.patient.delete({ where: { id } }); await audit(u, 'PATIENT_DELETE', id, 'SUCCESS', tx); }); res.json({ id, message: 'Paciente eliminado' }); });
export default router;
