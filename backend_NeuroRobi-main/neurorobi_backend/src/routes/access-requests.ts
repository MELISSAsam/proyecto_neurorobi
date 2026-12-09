// Solicitudes de acceso: un terapeuta pide consultar las terapias que otros
// profesionales hicieron con un paciente; un administrador las aprueba o rechaza.
import { Router } from 'express';
import { prisma } from '../shared/db';
import { authenticate, actor, audit, fail, managerOnly, institutionScope, approvedAccess, type Actor } from '../shared/security';
import { ageFrom } from '../shared/patient-data';

const router = Router();
router.use(authenticate);

const DECISIONS = ['APROBADA', 'RECHAZADA', 'REVOCADA'] as const;
type Decision = typeof DECISIONS[number];
const include = {
    requester: { select: { id: true, name: true, email: true } },
    patient: { select: { id: true, name: true, institutionId: true } },
    reviewedBy: { select: { id: true, name: true } },
} as const;

const therapistOnly = (u: Actor) => { if (u.accessLevel !== 'TERAPEUTA') fail(400, 'Los administradores ya pueden ver todas las terapias'); };
const isActive = (r: { status: string; expiresAt: Date | null }) => r.status === 'APROBADA' && (!r.expiresAt || r.expiresAt > new Date());
// Una aprobacion vencida se muestra como VENCIDA sin modificar el registro.
const present = <T extends { status: string; expiresAt: Date | null }>(r: T) => ({ ...r, effectiveStatus: r.status === 'APROBADA' && !isActive(r) ? 'VENCIDA' : r.status });
const order = (a: { status: string; createdAt: Date }, b: { status: string; createdAt: Date }) =>
    Number(b.status === 'PENDIENTE') - Number(a.status === 'PENDIENTE') || b.createdAt.getTime() - a.createdAt.getTime();

// Terapeuta: sus solicitudes. Administrador: las de su institucion (Superadmin: todas o ?institutionId=).
router.get('/', async (req, res) => {
    const u = actor(res);
    const where = u.accessLevel === 'TERAPEUTA'
        ? { requesterId: u.id }
        : (() => { const inst = institutionScope(u, typeof req.query.institutionId === 'string' ? req.query.institutionId : undefined); return inst ? { patient: { institutionId: inst } } : {}; })();
    const rows = await prisma.accessRequest.findMany({ where, include, take: 300, orderBy: { createdAt: 'desc' } });
    res.json(rows.sort(order).map(present));
});

// Terapeuta: pacientes de otros terapeutas de su institucion a los que aun no tiene acceso.
router.get('/candidates', async (_req, res) => {
    const u = actor(res);
    therapistOnly(u);
    const patients = await prisma.patient.findMany({
        where: { institutionId: u.institutionId, NOT: [{ assignments: { some: { specialistId: u.id } } }, approvedAccess(u)] },
        select: {
            id: true, name: true, birthDate: true,
            assignments: { select: { specialist: { select: { name: true } } } },
            accessRequests: { where: { requesterId: u.id, status: 'PENDIENTE' }, select: { id: true } },
            _count: { select: { sessions: true } },
        },
        orderBy: { name: 'asc' },
    });
    res.json(patients.map(p => ({
        id: p.id, name: p.name, age: ageFrom(p.birthDate),
        therapists: p.assignments.map(a => a.specialist.name),
        sessions: p._count.sessions,
        pendingRequest: p.accessRequests.length > 0,
    })));
});

// Terapeuta: crear una solicitud.
router.post('/', async (req, res) => {
    const u = actor(res);
    therapistOnly(u);
    const patientId = typeof req.body?.patientId === 'string' ? req.body.patientId : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 10 || reason.length > 500) fail(400, 'Explica el motivo (entre 10 y 500 caracteres)');
    const patient = await prisma.patient.findFirst({ where: { id: patientId, institutionId: u.institutionId }, include: { assignments: { where: { specialistId: u.id } } } });
    if (!patient) fail(404, 'Paciente no disponible');
    const existing = await prisma.accessRequest.findMany({ where: { requesterId: u.id, patientId, status: { in: ['PENDIENTE', 'APROBADA'] } } });
    if (existing.some(r => r.status === 'PENDIENTE')) fail(409, 'Ya enviaste una solicitud para este paciente; espera la respuesta del administrador');
    if (existing.some(isActive)) fail(409, 'Ya tienes acceso a las terapias de este paciente');
    // Solo tiene sentido pedir acceso si hay algo de otros que no puede ver.
    const othersSessions = await prisma.clinicalSession.count({ where: { patientId, specialistId: { not: u.id } } });
    if (patient.assignments.length > 0 && othersSessions === 0) fail(400, 'Ya puedes ver todas las terapias de este paciente');
    const created = await prisma.$transaction(async (tx) => {
        const r = await tx.accessRequest.create({ data: { requesterId: u.id, patientId, reason }, include });
        await audit(u, 'ACCESS_REQUEST_CREATE', `${r.id}:patient:${patientId}`, 'SUCCESS', tx);
        return r;
    });
    res.status(201).json(present(created));
});

// Administrador: aprobar, rechazar o revocar.
router.patch('/:id', async (req, res) => {
    const u = actor(res);
    managerOnly(u);
    const decision = req.body?.decision as Decision;
    if (!DECISIONS.includes(decision)) fail(400, 'Decision invalida');
    const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 500) : '';
    const days = req.body?.expiresInDays;
    if (days !== undefined && days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) fail(400, 'La vigencia debe ser entre 1 y 365 dias');
    const request = await prisma.accessRequest.findUnique({ where: { id: String(req.params.id) }, include: { patient: { select: { institutionId: true } } } });
    if (!request || (u.accessLevel !== 'SUPERADMINISTRADOR' && request.patient.institutionId !== u.institutionId)) fail(404, 'Solicitud no disponible');
    if (request.requesterId === u.id) fail(403, 'No puedes revisar tu propia solicitud');
    const allowed = request.status === 'PENDIENTE' ? ['APROBADA', 'RECHAZADA'] : request.status === 'APROBADA' ? ['REVOCADA'] : [];
    if (!allowed.includes(decision)) fail(409, request.status === 'PENDIENTE' ? 'Una solicitud pendiente solo se puede aprobar o rechazar' : 'Esta solicitud ya fue cerrada');
    const updated = await prisma.$transaction(async (tx) => {
        const r = await tx.accessRequest.update({
            where: { id: request.id },
            data: {
                status: decision, reviewedById: u.id, reviewedAt: new Date(), reviewComment: comment || null,
                ...(decision === 'APROBADA' ? { expiresAt: days ? new Date(Date.now() + days * 86400000) : null } : {}),
            },
            include,
        });
        await audit(u, `ACCESS_REQUEST_${decision}`, `${r.id}:patient:${r.patientId}:requester:${r.requesterId}`, 'SUCCESS', tx, request.patient.institutionId);
        return r;
    });
    res.json(present(updated));
});

export default router;
