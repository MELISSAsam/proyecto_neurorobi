import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createHash, createHmac, randomBytes } from 'crypto';
import { prisma } from '../shared/db';
import { authenticate, actor, audit, fail, multiUserEnabled, JWT_SECRET } from '../shared/security';
import { handleUpload } from '../middleware/upload';
const router = Router();
const safe = (u: any) => ({ id: u.id, email: u.email, name: u.name, role: u.role, accessLevel: u.accessLevel, institutionId: u.institutionId, clinicalRead: u.accessLevel === 'SUPERADMINISTRADOR' || u.clinicalRead, mustChangePassword: u.mustChangePassword, profileImageUrl: u.profileImageUrl });
const pruneLoginAttempts = () => prisma.loginAttempt.deleteMany({ where: { windowStartedAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } } }).catch((error) => console.error('[Login rate limit cleanup]', error?.message));
void pruneLoginAttempts();
const loginAttemptCleanup = setInterval(pruneLoginAttempts, 60 * 60 * 1000);
loginAttemptCleanup.unref();
const resetWindowMs = 15 * 60 * 1000;
async function sendPasswordResetEmail(email: string, link: string) {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    const from = process.env.EMAIL_FROM?.trim();
    if (!apiKey || !from) throw new Error('Password recovery email provider is not configured');
    const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            from,
            to: [email],
            subject: 'Restablece tu contrasena de NeuroRobi',
            text: `Recibimos una solicitud para restablecer la contrasena de tu cuenta NeuroRobi. Abre este enlace en la siguiente hora: ${link}\n\nSi no solicitaste el cambio, ignora este mensaje.`,
        }),
        signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Password recovery email failed (${response.status})`);
}
router.post('/forgot-password', async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254) return res.json({ message: 'Si el correo corresponde a una cuenta activa, enviaremos un enlace de recuperación.' });
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const ipHash = createHmac('sha256', JWT_SECRET).update(`password-reset:${ip}:${email}`).digest('hex');
    const attempts = await prisma.$queryRaw<{ count: number }[]>`
        INSERT INTO "LoginAttempt" ("ipHash", "count", "windowStartedAt") VALUES (${ipHash}, 1, CURRENT_TIMESTAMP)
        ON CONFLICT ("ipHash") DO UPDATE SET
          "count" = CASE WHEN "LoginAttempt"."windowStartedAt" <= CURRENT_TIMESTAMP - INTERVAL '15 minutes' THEN 1 ELSE "LoginAttempt"."count" + 1 END,
          "windowStartedAt" = CASE WHEN "LoginAttempt"."windowStartedAt" <= CURRENT_TIMESTAMP - INTERVAL '15 minutes' THEN CURRENT_TIMESTAMP ELSE "LoginAttempt"."windowStartedAt" END
        RETURNING "count"
    `;
    if ((attempts[0]?.count ?? 6) > 5) return res.json({ message: 'Si el correo corresponde a una cuenta activa, enviaremos un enlace de recuperación.' });
    const user = await prisma.specialist.findFirst({ where: { email, active: true, institution: { active: true } } });
    if (user) {
        const token = randomBytes(32).toString('base64url');
        const tokenHash = createHash('sha256').update(token).digest('hex');
        const origins = (process.env.FRONTEND_URL || '').split(',').map(value => value.trim()).filter(Boolean);
        const frontend = origins[0] ? new URL(origins[0]).origin : '';
        try {
            if (!frontend) throw new Error('Frontend origin is not configured');
            await prisma.$transaction(async tx => {
                await tx.passwordResetToken.updateMany({ where: { specialistId: user.id, usedAt: null }, data: { usedAt: new Date() } });
                await tx.passwordResetToken.create({ data: { tokenHash, specialistId: user.id, expiresAt: new Date(Date.now() + 60 * 60 * 1000) } });
            });
            await sendPasswordResetEmail(email, `${frontend}/?reset=${encodeURIComponent(token)}`);
        } catch (error) {
            await prisma.passwordResetToken.updateMany({ where: { tokenHash, usedAt: null }, data: { usedAt: new Date() } }).catch(() => {});
            console.error('[Password recovery email]', error instanceof Error ? error.message : 'Email delivery failed');
        }
    }
    res.json({ message: 'Si el correo corresponde a una cuenta activa, enviaremos un enlace de recuperación.' });
});
router.post('/reset-password', async (req, res) => {
    const { token, password } = req.body || {};
    if (typeof token !== 'string' || token.length > 200 || typeof password !== 'string' || password.length < 12 || password.length > 128)
        fail(400, 'Enlace inválido o vencido. Solicita uno nuevo. La contrasena debe tener de 12 a 128 caracteres.');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const passwordHash = await bcrypt.hash(password, 12);
    const now = new Date();
    const result = await prisma.$transaction(async tx => {
        const reset = await tx.passwordResetToken.findFirst({ where: { tokenHash, usedAt: null, expiresAt: { gt: now }, specialist: { active: true, institution: { active: true } } }, include: { specialist: true } });
        if (!reset) return false;
        const claimed = await tx.passwordResetToken.updateMany({ where: { id: reset.id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
        if (claimed.count !== 1) return false;
        await tx.specialist.update({ where: { id: reset.specialistId }, data: { password: passwordHash, mustChangePassword: false, temporaryPasswordExpiresAt: null, sessionVersion: { increment: 1 } } });
        await tx.passwordResetToken.updateMany({ where: { specialistId: reset.specialistId, usedAt: null }, data: { usedAt: now } });
        await tx.auditLog.create({ data: { actorId: reset.specialistId, actorName: reset.specialist.name, institutionId: reset.specialist.institutionId, action: 'PASSWORD_RESET', resource: reset.specialistId, result: 'SUCCESS' } });
        return true;
    });
    if (!result) fail(400, 'Enlace inválido o vencido. Solicita uno nuevo.');
    res.json({ message: 'Contrasena actualizada. Ya puedes iniciar sesion.' });
});
router.post('/login', async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password, ip = req.ip || req.socket.remoteAddress || 'unknown';
    const ipHash = createHmac('sha256', JWT_SECRET).update(ip).digest('hex');
    const attempts = await prisma.$queryRaw<{ count: number }[]>`
        INSERT INTO "LoginAttempt" ("ipHash", "count", "windowStartedAt")
        VALUES (${ipHash}, 1, CURRENT_TIMESTAMP)
        ON CONFLICT ("ipHash") DO UPDATE SET
          "count" = CASE WHEN "LoginAttempt"."windowStartedAt" <= CURRENT_TIMESTAMP - INTERVAL '15 minutes' THEN 1 ELSE "LoginAttempt"."count" + 1 END,
          "windowStartedAt" = CASE WHEN "LoginAttempt"."windowStartedAt" <= CURRENT_TIMESTAMP - INTERVAL '15 minutes' THEN CURRENT_TIMESTAMP ELSE "LoginAttempt"."windowStartedAt" END
        RETURNING "count"
    `;
    if ((attempts[0]?.count ?? 11) > 10)
        fail(429, 'Demasiados intentos. Espera 15 minutos');
    if (!email || typeof password !== 'string' || password.length > 128)
        fail(401, 'Credenciales invalidas');
    const u = await prisma.specialist.findUnique({ where: { email }, include: { institution: true } });
    const single = await multiUserEnabled() ? null : process.env.SINGLE_USER_USERNAME?.trim().toLowerCase();
    const valid = u && await bcrypt.compare(password, u.password);
    if (!u || !valid || !u.active || !u.institution.active || (single && email !== single) || (u.mustChangePassword && u.temporaryPasswordExpiresAt && u.temporaryPasswordExpiresAt < new Date()))
        fail(401, 'Credenciales invalidas o acceso temporal vencido');
    await prisma.loginAttempt.deleteMany({ where: { ipHash } });
    const settings = await prisma.platformSetting.findUnique({ where: { key: 'sessionHours' } });
    const hours = Math.max(1, Math.min(24, Number(settings?.value) || 8));
    const token = jwt.sign({ id: u!.id, email: u!.email, name: u!.name, role: u!.role, version: u!.sessionVersion }, JWT_SECRET, { expiresIn: hours * 3600 });
    await prisma.$transaction(async (tx) => { await tx.specialist.update({ where: { id: u!.id }, data: { lastLoginAt: new Date() } }); await audit(u!, 'LOGIN', u!.id, 'SUCCESS', tx); });
    res.json({ token, user: safe(u) });
});
router.use(authenticate);
router.get('/me', (_req, res) => res.json(safe(actor(res))));
router.post('/logout', async (_req, res) => { const u = actor(res); await prisma.$transaction(async (tx) => { await tx.specialist.update({ where: { id: u.id }, data: { sessionVersion: { increment: 1 } } }); await audit(u, 'LOGOUT', u.id, 'SUCCESS', tx); }); res.json({ ok: true }); });
router.post('/change-password', async (req, res) => {
    const u = actor(res), { currentPassword, password } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof password !== 'string' || password.length < 12 || password.length > 128 || currentPassword === password)
        fail(400, 'Usa una nueva contrasena de 12 a 128 caracteres');
    if (!await bcrypt.compare(currentPassword, u.password))
        fail(403, 'Contrasena actual incorrecta');
    const hashed = await bcrypt.hash(password, 12);
    await prisma.$transaction(async (tx) => { await tx.specialist.update({ where: { id: u.id }, data: { password: hashed, mustChangePassword: false, temporaryPasswordExpiresAt: null, sessionVersion: { increment: 1 } } }); await audit(u, 'PASSWORD_CHANGE', u.id, 'SUCCESS', tx); });
    res.json({ message: 'Contrasena actualizada. Inicia sesion nuevamente.' });
});
router.post('/register', (_req, _res) => fail(403, 'Utiliza Gestion de usuarios'));
router.put('/profile/:id', async (req, res) => {
    const u = actor(res);
    if (String(req.params.id) !== u.id)
        fail(403, 'Solo puedes editar tu perfil');
    await handleUpload('profileImage')(req, res);
    if (req.body?.password)
        fail(400, 'Cambia la contrasena desde Seguridad');
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 150) : u.name;
    if (!name)
        fail(400, 'Nombre requerido');
    const updated = await prisma.$transaction(async (tx) => { const updated = await tx.specialist.update({ where: { id: u.id }, data: { name, ...(req.file ? { profileImageUrl: `/uploads/${req.file.filename}` } : {}) } }); await audit(u, 'PROFILE_UPDATE', u.id, 'SUCCESS', tx); return updated; });
    res.json(safe(updated));
});
router.get('/specialists', async (_req, res) => { const u = actor(res); if (u.accessLevel === 'TERAPEUTA')
    fail(403, 'No autorizado'); const items = await prisma.specialist.findMany({ where: u.accessLevel === 'SUPERADMINISTRADOR' ? {} : { institutionId: u.institutionId }, select: { id: true, name: true, role: true } }); res.json(items); });
export async function seedInitialUser() { }
export default router;
