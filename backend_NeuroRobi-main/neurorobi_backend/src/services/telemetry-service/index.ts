import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { corsOptions, allowedCorsOrigins } from '../../shared/cors-options';
import { createServer } from 'http';
import { createHash } from 'crypto';
import { Server } from 'socket.io';
import { prisma } from '../../shared/db';
import { authenticate, actor, resolveToken, allowedPatient, patientScope, sessionScope, audit, fail, errorHandler } from '../../shared/security';
import { registerService } from '../../shared/service-utils';
import type { NeuroDevice, Prisma } from '@prisma/client';
const app = express();
app.use(cors(corsOptions));
app.use(express.json({ limit: '256kb' }));
const server = createServer(app), io = new Server(server, { cors: { origin: allowedCorsOrigins, methods: ['GET', 'POST'] } });
const LEASE_MS = Math.max(1000, Number(process.env.THERAPY_LEASE_MS) || 12000);
const deviceRoom = (id: string) => `device:${id}`, patientRoom = (id: string, deviceId: string) => `patient:${id}:device:${deviceId}`;
const leaseValidationCache = new Map<string, { valid: boolean; expiresAt: number }>();
const lastSeenWrites = new Map<string, number>();
// Lecturas por petición del firmware (lotes) y ancla del reloj de cada oso por sesión.
const MAX_BATCH = 50;
const deviceClocks = new Map<string, { anchor: number; lastMs: number }>();
const clearLease = { leasePatientId: null, leaseOwnerId: null, leaseVersion: null, leaseControllerId: null, leaseExpiresAt: null, leaseSessionId: null, previousSqueeze: false, previousLeft: false, previousRight: false, previousShake: false };
const status = (d: NeuroDevice) => ({ deviceId: d.id, deviceType: 'oso', name: d.name, connected: d.active && !!d.lastSeenAt && Date.now() - d.lastSeenAt.getTime() < 6000, therapyActive: !!d.leaseExpiresAt && d.leaseExpiresAt.getTime() > Date.now() });
app.get('/health', (_req, res) => res.json({ status: 'ok' }));
async function deviceForUser(res: express.Response, id: unknown) {
    const u = actor(res), where = { institutionId: u.institutionId, active: true, institution: { active: true } };
    const d = typeof id === 'string' && id ? await prisma.neuroDevice.findFirst({ where: { ...where, id } }) : await prisma.neuroDevice.findFirst({ where, orderBy: { createdAt: 'asc' } });
    if (!d)
        return fail(404, 'Oso no disponible en tu institucion');
    return d;
}
async function validLease(d: NeuroDevice) {
    if (!d.leasePatientId || !d.leaseOwnerId || !d.leaseExpiresAt || d.leaseExpiresAt <= new Date())
        return false;
    const key = `${d.id}:${d.leaseOwnerId}:${d.leasePatientId}:${d.leaseVersion}:${d.leaseExpiresAt.getTime()}`;
    const cached = leaseValidationCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.valid;
    const owner = await prisma.specialist.findUnique({ where: { id: d.leaseOwnerId }, include: { institution: true } });
    if (!owner || !owner.active || !owner.institution.active || owner.mustChangePassword || owner.sessionVersion !== d.leaseVersion || owner.institutionId !== d.institutionId)
        return false;
    try {
        await allowedPatient(owner, d.leasePatientId);
        leaseValidationCache.set(key, { valid: true, expiresAt: Date.now() + 1000 });
        return true;
    }
    catch {
        leaseValidationCache.set(key, { valid: false, expiresAt: Date.now() + 1000 });
        return false;
    }
}
app.get('/api/telemetry/devices', authenticate, async (_req, res) => {
    const items = await prisma.neuroDevice.findMany({ where: { institutionId: actor(res).institutionId, active: true }, orderBy: { createdAt: 'asc' } });
    res.json(items.map(status));
});
app.get('/api/telemetry/status', authenticate, async (req, res) => res.json(status(await deviceForUser(res, req.query.deviceId))));
app.post('/api/telemetry/control', authenticate, async (req, res) => {
    const u = actor(res), { action, controllerId, patientId, deviceId } = req.body || {};
    if (typeof controllerId !== 'string' || controllerId.length < 8 || controllerId.length > 100 || !['start', 'stop', 'keepalive'].includes(action))
        fail(400, 'Control invalido');
    const result = await prisma.$transaction(async (tx) => {
        const d = await deviceForUser(res, deviceId), active = await validLease(d);
        if (active && (d.leaseOwnerId !== u.id || d.leaseControllerId !== controllerId))
            fail(409, 'Este oso ya esta en uso');
        if (action === 'start' && active && d.leaseSessionId && d.leasePatientId === patientId)
            return { ...status(d), therapyActive: true, sessionId: d.leaseSessionId };
        if (action === 'stop') {
            await tx.neuroDevice.update({ where: { id: d.id }, data: clearLease });
            await audit(u, 'THERAPY_STOP', d.id, 'SUCCESS', tx);
            return { ...status(d), therapyActive: false };
        }
        if (action === 'keepalive') {
            if (!active)
                fail(409, 'La terapia ya no esta activa');
            await tx.neuroDevice.update({ where: { id: d.id }, data: { leaseExpiresAt: new Date(Date.now() + LEASE_MS) } });
            return { ...status(d), therapyActive: true };
        }
        if (typeof patientId !== 'string')
            fail(400, 'Selecciona un paciente');
        await allowedPatient(u, patientId);
        if (!status(d).connected)
            fail(409, 'Conecta el oso antes de empezar');
        if (active && d.leasePatientId !== patientId)
            fail(409, 'Finaliza la terapia anterior');
        const session = await tx.clinicalSession.create({ data: { patientId, specialistId: u.id, deviceId: d.id, durationSeconds: 0, specialistRole: u.role, notes: '', completedAt: null } });
        const updated = await tx.neuroDevice.updateMany({ where: { id: d.id, active: true, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: new Date() } }, { leaseOwnerId: u.id, leaseControllerId: controllerId }] }, data: { ...clearLease, leasePatientId: patientId, leaseOwnerId: u.id, leaseVersion: u.sessionVersion, leaseControllerId: controllerId, leaseExpiresAt: new Date(Date.now() + LEASE_MS), leaseSessionId: session.id } });
        if (updated.count !== 1)
            fail(409, 'Este oso ya esta en uso');
        await audit(u, 'THERAPY_START', session.id, 'SUCCESS', tx);
        return { ...status(d), therapyActive: true, sessionId: session.id };
    });
    io.to(deviceRoom(result.deviceId)).emit('therapy-status', { deviceId: result.deviceId, active: result.therapyActive });
    res.json(result);
});
app.get('/api/stats', authenticate, async (_req, res) => {
    const scope = patientScope(actor(res)), sessions = { AND: [sessionScope(actor(res)), { completedAt: { not: null } }] };
    const [totalPatients, totalSessions, recentSessions] = await Promise.all([prisma.patient.count({ where: scope }), prisma.clinicalSession.count({ where: sessions }), prisma.clinicalSession.findMany({ where: sessions, select: { id: true, date: true, durationSeconds: true }, orderBy: { date: 'desc' }, take: 10 })]);
    res.json({ totalPatients, totalSessions, activePatients: 0, recentSessions });
});
// Each device is authenticated here as well as at the gateway. Legacy firmware is identified by its key.
app.post('/api/telemetry', async (req, res) => {
    const key = req.get('x-device-key');
    if (!key || key.length > 256)
        fail(401, 'Credencial de dispositivo requerida');
    if(!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) fail(400,'Paquete JSON requerido');
    const d = await prisma.neuroDevice.findUnique({ where: { keyHash: createHash('sha256').update(key).digest('hex') }, include: { institution: true } });
    const supplied = req.get('x-device-id') || req.body?.deviceId;
    if (!d || !d.active || !d.institution.active || (supplied && supplied !== d.id))
        fail(401, 'Dispositivo no autorizado');
    if (req.body?.deviceType && String(req.body.deviceType).toLowerCase() !== 'oso')
        fail(400, 'Solo se admite el oso');
    const lastSeenAt = new Date();
    if (lastSeenAt.getTime() - (lastSeenWrites.get(d.id) || 0) >= 2000) {
        await prisma.neuroDevice.update({ where: { id: d.id }, data: { lastSeenAt } });
        lastSeenWrites.set(d.id, lastSeenAt.getTime());
    }
    const s = { ...status({ ...d, lastSeenAt }), connected: true };
    io.to(deviceRoom(d.id)).emit('device-status', s);
    const active = await validLease(d);
    if (!active && d.leaseExpiresAt) {
        await prisma.neuroDevice.update({ where: { id: d.id }, data: clearLease });
        io.to(deviceRoom(d.id)).emit('therapy-status', { deviceId: d.id, active: false });
    }
    // El oso sincroniza su umbral de apretón con el valor configurado en la plataforma.
    const reply = { status: 'ok', deviceId: d.id, deviceConnected: true, squeezeThreshold: d.squeezeThreshold };
    if (req.body.heartbeat === true || !active) {
        res.json({ ...reply, therapyActive: active, stored: false });
        return;
    }
    // Firmware actual: { readings: [...] } (lote). Firmware anterior: una lectura por petición.
    const batch: Record<string, any>[] = Array.isArray(req.body.readings) ? req.body.readings : [req.body];
    if (!batch.length || batch.length > MAX_BATCH || batch.some(r => !r || typeof r !== 'object' || Array.isArray(r)))
        fail(400, `Envia entre 1 y ${MAX_BATCH} lecturas`);
    const validNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
    for (const raw of batch) {
        const motion = raw.movimiento ?? raw.shakeIntensity;
        if ((typeof raw.apreton !== 'boolean' && !(validNumber(raw.flexIzq) && raw.flexIzq >= 0 && raw.flexIzq <= 4095)) ||
            (typeof raw.switchIzq !== 'boolean' && typeof raw.switch1 !== 'boolean') ||
            (typeof raw.switchDer !== 'boolean' && typeof raw.switch2 !== 'boolean') ||
            typeof raw.mpu !== 'boolean' ||
            (raw.mpu && (!validNumber(motion) || motion < 0 || motion > 100)) ||
            (raw.ms !== undefined && (!validNumber(raw.ms) || raw.ms < 0)))
            fail(400, 'Lectura incompleta o fuera de rango');
    }
    const finite = (value: unknown, fallback = 0) => validNumber(value) ? value : fallback;
    // Hora de cada lectura: el reloj del oso (ms desde su arranque) se ancla a la hora
    // del servidor una vez por sesión, así los tiempos no dependen de la latencia de red.
    const now = Date.now(), clockKey = d.leaseSessionId || d.id;
    const lastMs = batch.reduce((max, r) => validNumber(r.ms) ? Math.max(max, r.ms) : max, -1);
    let clock = deviceClocks.get(clockKey);
    if (lastMs >= 0 && (!clock || lastMs < clock.lastMs || clock.anchor + lastMs > now + 2000 || clock.anchor + lastMs < now - 30000))
        clock = { anchor: now - lastMs, lastMs };
    if (clock && lastMs >= 0) {
        clock.lastMs = lastMs;
        deviceClocks.delete(clockKey); deviceClocks.set(clockKey, clock);
        if (deviceClocks.size > 200) deviceClocks.delete(deviceClocks.keys().next().value!);
    }
    let previousSqueeze = d.previousSqueeze, previousShake = d.previousShake, previousLeft = d.previousLeft, previousRight = d.previousRight;
    const readings: (Prisma.InputJsonObject & { timestamp: string })[] = [];
    const spikeEvents: { id: string; timestamp: string; type: string; value: number; alertText: string; severity: string }[] = [];
    for (const [index, raw] of batch.entries()) {
        const at = clock && validNumber(raw.ms) ? new Date(Math.min(now, clock.anchor + raw.ms)) : new Date(now);
        const receivedAt = at.toISOString(), timestamp = at.toLocaleTimeString('en-GB', { timeZone: 'America/Guayaquil' });
        const flexIzq = finite(raw.flexIzq);
        // Con lectura analógica, el servidor aplica el umbral configurado para este oso.
        const apreton = validNumber(raw.flexIzq) ? flexIzq > d.squeezeThreshold : raw.apreton === true;
        const switchIzq = typeof raw.switchIzq === 'boolean' ? raw.switchIzq : raw.switch1 === true;
        const switchDer = typeof raw.switchDer === 'boolean' ? raw.switchDer : raw.switch2 === true;
        const mpu = raw.mpu !== false, movimiento = Math.max(0, Math.min(100, finite(raw.movimiento ?? raw.shakeIntensity)));
        const giroX = finite(raw.giroX ?? raw.rotationX), giroY = finite(raw.giroY ?? raw.rotationY), giroZ = finite(raw.giroZ ?? raw.rotationZ);
        const shaking = mpu && movimiento >= 60;
        const payload = { deviceId: d.id, deviceType: 'oso', receivedAt, timestamp, ...(validNumber(raw.seq) ? { seq: raw.seq } : {}), ...(validNumber(raw.ms) ? { deviceMs: raw.ms } : {}), flexIzq, apreton, switchIzq, switchDer, mpu, movimiento, accX: finite(raw.accX), accY: finite(raw.accY), accZ: finite(raw.accZ, 1), giroX, giroY, giroZ, hugForce: apreton ? 100 : 0, rotationX: giroX, rotationY: giroY, rotationZ: giroZ, switch1: switchIzq, switch2: switchDer, shakeIntensity: movimiento };
        readings.push(payload);
        const eventId = (kind: string) => `${kind}-${d.id}-${at.getTime()}-${index}`;
        if (apreton && !previousSqueeze) spikeEvents.push({ id: eventId('squeeze'), timestamp, type: 'Presion', value: 1, alertText: 'Apreton del estomago registrado.', severity: 'warning' });
        if (shaking && !previousShake) spikeEvents.push({ id: eventId('shake'), timestamp, type: 'Cinematica', value: movimiento, alertText: 'Sacudida fuerte registrada.', severity: 'warning' });
        previousSqueeze = apreton; previousShake = shaking; previousLeft = switchIzq; previousRight = switchDer;
    }
    await prisma.$transaction(async (tx) => {
        if (d.leaseSessionId) {
            await tx.sensorReading.createMany({ data: readings.map(payload => ({ sessionId: d.leaseSessionId!, timestamp: payload.timestamp, payload })) });
            if (spikeEvents.length) await tx.spikesLogItem.createMany({ data: spikeEvents.map(event => ({ ...event, sessionId: d.leaseSessionId! })), skipDuplicates: true });
        } else {
            await tx.telemetryPacket.createMany({ data: readings.map(payload => ({ deviceId: d.id, patientId: d.leasePatientId, payload })) });
        }
        await tx.neuroDevice.update({ where: { id: d.id }, data: { previousSqueeze, previousLeft, previousRight, previousShake } });
    });
    const room = patientRoom(d.leasePatientId!, d.id);
    for (const payload of readings) io.to(room).emit('sensor-data', payload);
    for (const event of spikeEvents) io.to(room).emit('spike-triggered', { ...event, deviceType: 'oso' });
    res.json({ ...reply, therapyActive: true, stored: true, received: readings.length });
});
io.use(async (socket, next) => { try {
    const u = await resolveToken(socket.handshake.auth.token || '');
    if (u.mustChangePassword)
        fail(403, 'Cambia tu contrasena');
    socket.data.user = u;
    next();
}
catch {
    next(new Error('Sesion invalida o expirada'));
} });
io.on('connection', async (socket) => {
    const u = socket.data.user;
    const devices = await prisma.neuroDevice.findMany({ where: { institutionId: u.institutionId, active: true } });
    for (const d of devices) {
        await socket.join(deviceRoom(d.id));
        socket.emit('device-status', status(d));
        socket.emit('therapy-status', { deviceId: d.id, active: status(d).therapyActive });
    }
    socket.on('start-stream', async (payload: any) => {
        try {
            const user = await resolveToken(socket.handshake.auth.token || '');
            const p = await allowedPatient(user, payload?.patientId);
            const d = await prisma.neuroDevice.findFirst({ where: { ...(payload?.deviceId ? { id: String(payload.deviceId) } : {}), institutionId: p.institutionId, leasePatientId: p.id, leaseOwnerId: user.id } });
            if (!d || !await validLease(d))
                return;
            if (socket.data.patientRoom)
                await socket.leave(socket.data.patientRoom);
            socket.data.patientRoom = patientRoom(p.id, d.id);
            socket.data.deviceId = d.id;
            await socket.join(socket.data.patientRoom);
            socket.emit('device-status', status(d));
        }
        catch {
            socket.disconnect(true);
        }
    });
    socket.on('stop-stream', async () => { if (socket.data.patientRoom)
        await socket.leave(socket.data.patientRoom); socket.data.patientRoom = null; });
});
let checking = false;
let nextPacketPruneAt = Date.now() + 6 * 60 * 60 * 1000;
setInterval(async () => {
    if (checking)
        return;
    checking = true;
    try {
        // Revalidate idle sockets too, so revocations do not require another user action.
        for (const socket of io.sockets.sockets.values()) {
            try {
                const user = await resolveToken(socket.handshake.auth.token || '');
                if (user.mustChangePassword)
                    throw new Error();
                if (socket.data.patientRoom) {
                    const d = await prisma.neuroDevice.findUnique({ where: { id: socket.data.deviceId } });
                    if (!d || !await validLease(d) || d.leaseOwnerId !== user.id)
                        throw new Error();
                }
            }
            catch {
                socket.disconnect(true);
            }
        }
        const devices = await prisma.neuroDevice.findMany();
        for (const d of devices) {
            const active = await validLease(d);
            if (d.leaseExpiresAt && !active) {
                await prisma.neuroDevice.update({ where: { id: d.id }, data: clearLease });
                io.to(deviceRoom(d.id)).emit('therapy-status', { deviceId: d.id, active: false });
            }
            io.to(deviceRoom(d.id)).emit('device-status', status(d));
        }
        const now = Date.now();
        if (now >= nextPacketPruneAt) {
            const cutoff = new Date(now - 30 * 24 * 60 * 60 * 1000);
            const removed = await prisma.telemetryPacket.deleteMany({ where: { receivedAt: { lt: cutoff } } });
            nextPacketPruneAt = now + 6 * 60 * 60 * 1000;
            if (removed.count) console.log(`[Telemetry retention] Removed ${removed.count} packets older than 30 days`);
        }
    }
    catch (e) {
        console.error('[Telemetry status]', e instanceof Error ? e.message : 'Error');
    }
    finally {
        checking = false;
    }
}, 5000);
app.use(errorHandler);
server.listen(Number(process.env.TELEMETRY_PORT) || 3005, () => registerService('telemetry-service', Number(process.env.TELEMETRY_PORT) || 3005));
