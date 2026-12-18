import { authenticate,actor,allowedPatient,auditClinical,audit,managerOnly,fail,sessionScope,readableSession } from '../shared/security';
import { analyze } from '../shared/interactions';
import { Router, Request, Response } from 'express';
import { prisma } from '../shared/db';

const router = Router();
router.use(authenticate);
// Helper function to map flat Prisma metrics into a nested metrics object expected by the frontend
const normalizeDeviceType = (type: any): 'oso' => {
  return 'oso';
};

const normalizeDeviceTypeForPrisma = (type: any): 'OSO' => {
  return 'OSO';
};

// Documento JSON de una lectura: sin deviceType (pertenece a la sesión).
function readingPayload(s: Record<string, unknown>) {
  const { deviceType: _deviceType, ...rest } = JSON.parse(JSON.stringify(s ?? {}));
  return rest;
}

function mapSessionResponse(session: any) {
  if (!session) return null;
  return {
    id: session.id,
    patientId: session.patientId,
    deviceId: session.deviceId,
    patientName: session.patient?.name,
    date: session.date,
    durationSeconds: session.durationSeconds,
    specialistRole: session.specialistRole,
    specialistId: session.specialistId,
    specialistName: session.specialist?.name,
    notes: session.notes,
    deviceType: normalizeDeviceType(session.deviceType),
    // El tipo de dispositivo es de la sesión; cada lectura es un documento JSON.
    sensorHistory: (session.sensorHistory || []).map(({ payload, ...reading }: any) => ({
      ...reading,
      ...(payload && typeof payload === 'object' ? payload : {}),
      deviceType: normalizeDeviceType(session.deviceType)
    })),
    spikesLog: (session.spikesLog || []).map((spike: any) => ({
      ...spike,
      deviceType: normalizeDeviceType(session.deviceType)
    })),
    metrics: {
      avgHeartRate: session.avgHeartRate,
      maxHeartRate: session.maxHeartRate,
      minHeartRate: session.minHeartRate,
      avgHugForce: session.avgHugForce,
      maxHugForce: session.maxHugForce,
      comfortIndex: session.comfortIndex,
      bilateralSync: session.bilateralSync,
      motorFatigueScore: session.motorFatigueScore,
      stereotypicalCount: session.stereotypicalCount,
      calmStatePercentage: session.calmStatePercentage,
      spikesCount: session.spikesCount
    }
  };
}

// ──────────────────────────────────────────
// GET /api/sessions  → All sessions (opt. filter by patientId)
// ──────────────────────────────────────────
router.get('/', async (req: Request, res: Response) => {
  try {
    const patientId = req.query['patientId'] ? String(req.query['patientId']) : undefined;

    const sessions = await prisma.clinicalSession.findMany({
      where: {AND:[sessionScope(actor(res)), {completedAt:{not:null}}, patientId?{patientId}:{}]},
      include: {
        specialist: { select: { name: true } },
        patient: { select: { name: true } },
        sensorHistory: true,
        spikesLog: true
      },
      orderBy: { date: 'desc' }
    });

    await auditClinical(actor(res),'sessions:list');
    res.json(sessions.map(mapSessionResponse));
  } catch (error) {
    if(error instanceof Error && 'status' in error) throw error;
    console.error('[GET /sessions]', error);
    res.status(500).json({ error: 'Error al obtener sesiones' });
  }
});

// ──────────────────────────────────────────
// GET /api/sessions/drafts  → Terapias propias interrumpidas (sin cerrar)
// El borrador se crea al empezar la terapia y recibe las lecturas del oso;
// si la pestaña se cierra antes de guardar el informe, se recupera desde aquí.
// ──────────────────────────────────────────
const draftWhere = (u: ReturnType<typeof actor>) => ({
  specialistId: u.id, completedAt: null, archivedAt: null,
  patient: { institutionId: u.institutionId, archivedAt: null },
  // Una terapia que sigue en curso en un oso no es un borrador recuperable.
  activeLeases: { none: { leaseExpiresAt: { gt: new Date() } } }
});
router.get('/drafts', async (_req: Request, res: Response) => {
  const u = actor(res);
  const drafts = await prisma.clinicalSession.findMany({
    where: draftWhere(u),
    select: { id: true, patientId: true, date: true, patient: { select: { name: true } }, _count: { select: { sensorHistory: true, spikesLog: true } } },
    orderBy: { date: 'desc' }, take: 20
  });
  await auditClinical(u, 'sessions:drafts');
  res.json(drafts.map(d => ({ id: d.id, patientId: d.patientId, patientName: d.patient.name, date: d.date, readings: d._count.sensorHistory, spikes: d._count.spikesLog })));
});

// POST /api/sessions/:id/discard → Descarta un borrador propio (se archiva, no se borra).
router.post('/:id/discard', async (req: Request, res: Response) => {
  const u = actor(res), id = String(req.params['id']);
  const updated = await prisma.clinicalSession.updateMany({ where: { id, ...draftWhere(u) }, data: { archivedAt: new Date() } });
  if (updated.count !== 1) return fail(404, 'Borrador no encontrado');
  await audit(u, 'SESSION_DRAFT_DISCARD', id);
  res.json({ id, message: 'Borrador descartado' });
});

// ──────────────────────────────────────────
// GET /api/sessions/:id  → Single session with full data
// ──────────────────────────────────────────
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const id = String(req.params['id']);
    const u=actor(res);
    const accessSession=await readableSession(u,id);
    await auditClinical(u,`session:${id}`);
    // Consulta de una terapia ajena gracias a un acceso aprobado: queda auditada.
    if(u.accessLevel==='TERAPEUTA'&&accessSession.specialistId!==u.id) await audit(u,'SHARED_SESSION_READ',id);

    const session = await prisma.clinicalSession.findUnique({
      where: { id },
      include: {
        specialist: { select: { name: true } },
        patient: { select: { name: true } },
        sensorHistory: true,
        spikesLog: true
      }
    });

    if (!session) {
      res.status(404).json({ error: 'Sesión no encontrada' });
      return;
    }

    res.json(mapSessionResponse(session));
  } catch (error) {
    if(error instanceof Error && 'status' in error) throw error;
    console.error('[GET /sessions/:id]', error);
    res.status(500).json({ error: 'Error al obtener sesión' });
  }
});

// ──────────────────────────────────────────
// POST /api/sessions  → Save completed session
// ──────────────────────────────────────────
router.post('/', async (req: Request, res: Response) => {
  try {
    const {
      patientId,
      patientName,
      durationSeconds,
      specialistRole,
      specialistId: bodySpecialistId,
      notes,
      deviceType,
      metrics,
      sensorHistory,
      spikesLog
    } = req.body as {
      patientId?: string;
      patientName?: string;
      durationSeconds?: number | string;
      specialistRole?: string;
      specialistId?: string;
      notes?: string;
      deviceType?: string;
      metrics?: Record<string, number>;
      sensorHistory?: Array<Record<string, unknown>>;
      spikesLog?: Array<Record<string, unknown>>;
    };

    if (!patientId || typeof patientId !== 'string') {
      res.status(400).json({ error: 'patientId es requerido' });
      return;
    }
    if (!metrics || typeof metrics !== 'object') {
      res.status(400).json({ error: 'metrics es requerido' });
      return;
    }

    const user=actor(res);
    const patient=await allowedPatient(user,patientId);
    const specialistId=user.id;
    const deviceId=typeof req.body.deviceId==='string'?req.body.deviceId:null;
    if(deviceId){const d=await prisma.neuroDevice.findFirst({where:{id:deviceId,institutionId:patient.institutionId}});if(!d)return fail(403,'Dispositivo no autorizado');}
    const duration=Number(durationSeconds??0);
    if(!Number.isFinite(duration)||duration<0||duration>86400)return fail(400,'Duracion invalida');
    if(deviceType && deviceType.toLowerCase()!=='oso')return fail(400,'Solo se admite el oso');
    if(notes!==undefined && (typeof notes!=='string'||notes.length>50000))return fail(400,'Notas invalidas');
    const sessionInclude = { specialist: { select: { name: true } }, patient: { select: { name: true } }, sensorHistory: true, spikesLog: true } as const;
    const pct = (v: unknown) => Math.min(100, Math.max(0, Number(v) || 0));
    const draftId = typeof req.body.draftId === 'string' ? req.body.draftId : null;
    if (draftId) {
      // Cierra el borrador creado al empezar la terapia. Las lecturas y eventos ya
      // están en el servidor: los conteos y la fuerza se calculan aquí, no se
      // aceptan del cliente. Solo se toman del cliente las observaciones
      // registradas manualmente por el profesional.
      const draft = await prisma.clinicalSession.findFirst({ where: { id: draftId, patientId, ...draftWhere(user) }, include: { sensorHistory: true, _count: { select: { spikesLog: true } } } });
      if (!draft) return fail(404, 'La sesion no existe o ya fue guardada');
      const readings: Record<string, unknown>[] = draft.sensorHistory.map(r => ({ ...(r.payload && typeof r.payload === 'object' ? r.payload as Record<string, unknown> : {}), timestamp: r.timestamp }));
      const counts = analyze(readings as any);
      const hug: number[] = readings.map(r => r['apreton'] ? 100 : 0);
      const elapsed = Math.round((Date.now() - draft.date.getTime()) / 1000);
      const closed = await prisma.clinicalSession.updateMany({
        where: { id: draftId, completedAt: null, archivedAt: null },
        data: {
          completedAt: new Date(),
          durationSeconds: Math.min(86400, Math.max(0, Math.round(duration) || elapsed)),
          notes: notes ?? '',
          specialistRole: user.accessLevel === 'TERAPEUTA' ? user.role : (specialistRole ?? draft.specialistRole),
          pulses: counts.contacts ?? 0, squeezes: counts.squeezes ?? 0, shakes: counts.shakes ?? 0,
          avgHugForce: hug.length ? Math.round(hug.reduce((a, b) => a + b, 0) / hug.length) : 0,
          maxHugForce: hug.length ? Math.max(...hug) : 0,
          spikesCount: draft._count.spikesLog,
          bilateralSync: pct(metrics['bilateralSync']),
          motorFatigueScore: pct(metrics['motorFatigueScore']),
          stereotypicalCount: Math.min(100000, Math.max(0, Number(metrics['stereotypicalCount']) || 0)),
          comfortIndex: 0, calmStatePercentage: 0
        }
      });
      if (closed.count !== 1) return fail(409, 'La sesion ya fue guardada');
      await audit(user, 'SESSION_SAVE', draftId);
      res.status(201).json(mapSessionResponse(await prisma.clinicalSession.findUnique({ where: { id: draftId }, include: sessionInclude })));
      return;
    }
    const safeSensorHistory = Array.isArray(sensorHistory) ? sensorHistory : [];
    const safeSpikesLog = Array.isArray(spikesLog) ? spikesLog : [];

    if(safeSensorHistory.some(r=>r.deviceId && r.deviceId!==deviceId))return fail(400,'No se pueden mezclar osos en una sesion');
    const counts=analyze(safeSensorHistory as any);
    const newSession = await prisma.clinicalSession.create({
      data: {
        patientId,
        specialistId,
        deviceId,
        pulses:counts.contacts??0, squeezes:counts.squeezes??0, shakes:counts.shakes??0,
        durationSeconds: duration,
        completedAt: new Date(),
        specialistRole: user.accessLevel==='TERAPEUTA'?user.role:(specialistRole ?? 'PSICOLOGIA_CLINICA'),
        notes: notes ?? '',
        deviceType: normalizeDeviceTypeForPrisma(deviceType),
        avgHugForce:         Number(metrics['avgHugForce'])         || 0,
        maxHugForce:         Number(metrics['maxHugForce'])         || 0,
        comfortIndex:        Number(metrics['comfortIndex'])        || 0,
        bilateralSync:       Number(metrics['bilateralSync'])       || 0,
        motorFatigueScore:   Number(metrics['motorFatigueScore'])   || 0,
        stereotypicalCount:  Number(metrics['stereotypicalCount'])  || 0,
        calmStatePercentage: Number(metrics['calmStatePercentage']) || 0,
        spikesCount:         Number(metrics['spikesCount'])         || 0,

        sensorHistory: {
          create: safeSensorHistory.map((s) => ({
            timestamp: String(s['timestamp'] ?? ''),
            payload: readingPayload(s)
          }))
        },

        spikesLog: {
          create: safeSpikesLog.map((sp) => ({
            ...(sp['id'] && typeof sp['id'] === 'string' ? { id: sp['id'] } : {}),
            timestamp: String(sp['timestamp'] ?? ''),
            type:      String(sp['type']      ?? ''),
            value:     Number(sp['value'])    || 0,
            alertText: String(sp['alertText'] ?? ''),
            severity:  String(sp['severity']  ?? 'info')
          }))
        }
      },
      include: {
        specialist: { select: { name: true } },
        patient: { select: { name: true } },
        sensorHistory: true,
        spikesLog: true
      }
    });

    await audit(user,'SESSION_SAVE',newSession.id);
    res.status(201).json(mapSessionResponse(newSession));
  } catch (error) {
    if(error instanceof Error && 'status' in error) throw error;
    console.error('[POST /sessions]', error);
    res.status(500).json({ error: 'Error al guardar sesión' });
  }
});

// ──────────────────────────────────────────
// PATCH /api/sessions/:id/notes  → Update notes only
// ──────────────────────────────────────────
router.patch('/:id/notes', async (req: Request, res: Response) => {
  try {
    const id = String(req.params['id']);
    const u=actor(res);
    const accessSession=await readableSession(u,id);
    // El acceso aprobado es solo de consulta: las notas las edita quien hizo la terapia.
    if(u.accessLevel==='TERAPEUTA'&&accessSession.specialistId!==u.id) return fail(403,'Solo puedes editar las notas de tus propias terapias');
    await auditClinical(u,`session:${id}`);
    const { notes } = req.body as { notes?: string };

    if (typeof notes !== 'string') {
      res.status(400).json({ error: 'notes debe ser una cadena de texto' });
      return;
    }

    const existing = await prisma.clinicalSession.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Sesión no encontrada' });
      return;
    }

    const updated = await prisma.clinicalSession.update({
      where: { id },
      data: { notes }
    });

    res.json(updated);
  } catch (error) {
    if(error instanceof Error && 'status' in error) throw error;
    console.error('[PATCH /sessions/:id/notes]', error);
    res.status(500).json({ error: 'Error al actualizar notas de sesión' });
  }
});

// ──────────────────────────────────────────
// DELETE /api/sessions/:id  → Remove session and all related data
// ──────────────────────────────────────────
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const id = String(req.params['id']);
    managerOnly(actor(res));
    await readableSession(actor(res),id);
    await auditClinical(actor(res),`session:${id}`);

    const existing = await prisma.clinicalSession.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Sesión no encontrada' });
      return;
    }
    await prisma.clinicalSession.update({ where: { id }, data: { archivedAt: new Date() } });
    await audit(actor(res), 'SESSION_ARCHIVE', id);

    res.json({ message: 'Sesión eliminada correctamente', id });
  } catch (error) {
    if(error instanceof Error && 'status' in error) throw error;
    console.error('[DELETE /sessions/:id]', error);
    res.status(500).json({ error: 'Error al eliminar sesión' });
  }
});

export default router;
