# NeuroRobi — Backend

Backend de microservicios en Node.js con Express, Prisma y Socket.IO, sobre **PostgreSQL**:
- **Producción:** PostgreSQL de Railway; el backend también se despliega en Railway.
- **Desarrollo y pruebas:** PostgreSQL local.

El frontend se publica en Vercel. La guía de despliegue completa está en [`DESPLIEGUE.md`](../../DESPLIEGUE.md).

## Servicios

Todos se arrancan juntos con `npm run start:prod` (en Railway, `npm run start:railway`). Solo el gateway escucha en el puerto público (`PORT`); los demás quedan dentro del contenedor.

| Servicio | Puerto | Responsabilidad |
|---|---|---|
| `service-registry` | 4000 | Registro y latido de servicios |
| `api-gateway` | `PORT` / 3001 | Punto de entrada único, CORS, proxy y WebSocket. `/health` responde 200 cuando todos los servicios están listos |
| `auth-service` | 3002 | Login, recuperación de contraseña, perfil, administración, medios |
| `patient-service` | 3003 | Pacientes y solicitudes de acceso |
| `session-service` | 3004 | Sesiones clínicas, borradores y archivado |
| `telemetry-service` | 3005 | Telemetría del oso (lecturas individuales o en lotes), control de terapia, estadísticas y Socket.IO |

## Base de datos

Una sola variable, `DATABASE_URL`, sirve para la app, las migraciones (`prisma.config.ts`) y las pruebas. Las migraciones están en `prisma/migrations-postgresql`.

```powershell
npm run db:migrate                 # aplica migraciones pendientes
node scripts/bootstrap-admin.cjs   # crea la institución, las cuentas iniciales y el oso legacy
```

## Desarrollo local

1. Necesitas PostgreSQL local, ya sea instalado o con `docker compose up -d postgres` desde la raíz.
2. En `.env` define `DATABASE_URL=postgresql://postgres:CLAVE@localhost:5432/neurorobi?schema=public`. Usa `.env.example` como guía.
3. Ejecuta `npm install`, `npm run db:migrate` y `npm run dev`.

## Pruebas

```powershell
npm test
```

Crean una base temporal `neurorobi_test_*` en el servidor de `DATABASE_URL` y la eliminan al terminar. El usuario de la base debe poder crear bases (el `postgres` local puede). No ejecutes las pruebas contra la base de producción.

## Variables de entorno

| Variable | Uso |
|---|---|
| `DATABASE_URL` | PostgreSQL. En Railway: `${{Postgres.DATABASE_URL}}` |
| `FRONTEND_URL` | Origen exacto del frontend de Vercel (CORS y enlaces de recuperación). Varios, separados por comas |
| `JWT_SECRET` | Secreto aleatorio de 32 caracteres o más |
| `TELEMETRY_API_KEY` | Clave del oso `oso-principal` (`LEGACY_DEVICE_ID`) |
| `MULTI_USER_ENABLED` | `true` |
| `INITIAL_ADMIN_EMAIL`, `INITIAL_ADMIN_PASSWORD` | Solo para el primer arranque; elimínalas después |
| `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD` | Cuenta superadministradora inicial (opcional) |
| `UPLOADS_DIR` | `/app/data/uploads` en Railway (volumen) |
| `RESEND_API_KEY`, `EMAIL_FROM` | Correo de recuperación de contraseña (opcional) |
| `SEED_DEMO_DATA` | `false` en producción |

Consulta `.env.railway.example` para ver los valores de Railway.
