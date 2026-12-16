# NeuroRobi — Backend

Backend de microservicios en Node.js + Express + Prisma, con base de datos **PostgreSQL en Neon**.

Este documento es el registro de estado del proyecto: qué está conectado, cómo se conecta y qué se verificó.

## 1. Estado general

| Área | Estado | Verificado con |
|---|---|---|
| Base de datos Neon (producción) | ✅ Migrada (5 migraciones) y con cuenta de administración | `node scripts/migrate.cjs`, `node scripts/bootstrap-admin.cjs` |
| Compilación TypeScript | ✅ | `npm run build` |
| Pruebas de despliegue (`test:deploy`) | ✅ | `npm run test:deploy` (rama `qa-tests`) |
| Pruebas de administración (`test:admin`) | ✅ | `npm run test:admin` (rama `qa-tests`) |
| Aplicación corriendo contra Neon producción | ✅ 17/17 comprobaciones | `npm run start:prod` + prueba e2e |
| Frontend conectado al gateway | ⚠️ No verificado en esta sesión | Requiere levantar el frontend |
| Dispositivo oso (ESP32) | ⚠️ Probado en pruebas automáticas, no con hardware | `test:deploy`, `test:admin` |

## 2. Neon

Proyecto: **NEUROROBI** (`noisy-star-24889834`), organización `org-winter-firefly-33895591`, región `aws-us-east-2`.

| Rama | ID | Uso | Notas |
|---|---|---|---|
| `production` (por defecto) | `br-proud-violet-bdrhdg82` | Datos reales de la aplicación | Compute `ep-lingering-credit-bd9d0lue` |
| `qa-tests` | `br-blue-band-bdztwwu8` | Pruebas automáticas | Compute `ep-cool-cloud-bdgzewg2`. Las pruebas crean y borran bases `neurorobi_test_*` aquí |

Servicios de Neon habilitados: **solo Postgres** (`--services postgres`). Neon Auth, Functions y Object Storage no están configurados.

Archivos de configuración de Neon:
- `neon.ts`: declara los servicios y la política de ramas (las ramas creadas con `neon checkout` expiran a los 7 días; `qa-tests` se creó con `neon branches create` y no expira).
- `.neon`: vínculo local con el proyecto (ignorado por git).
- `.env`: variables `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `NEON_BRANCH`, `NEON_BRANCH_ID`, `NEON_FUNCTION_HOST_SUFFIX`. Lo escribe `neon init` / `neon deploy`.

## 3. Conexiones a la base de datos

| # | Quién se conecta | Variable | Tipo de conexión | Driver | Estado |
|---|---|---|---|---|---|
| 1 | Servicios de la aplicación (runtime) | `DATABASE_URL` | **Pooled** (`-pooler`, PgBouncer) | `pg` vía `@prisma/adapter-pg` (`src/shared/db.ts`) | ✅ Funciona en producción |
| 2 | Migraciones y CLI de Prisma | `DATABASE_URL_UNPOOLED` | **Directa** (sin pooler) | Prisma CLI, configurado en `prisma.config.ts` | ✅ Funciona en producción y en `qa-tests` |
| 3 | Pruebas automáticas | `DATABASE_URL` + `DATABASE_URL_UNPOOLED` de la rama `qa-tests` | Pooled para la app, directa para migraciones | `scripts/test-db.cjs` | ✅ Pasan ambas suites |

Reglas aplicadas (según la guía de Neon):
- La app usa la conexión **pooled**, porque es un servidor de larga duración con varios procesos.
- Prisma Migrate usa la conexión **directa**, porque el pooler en modo transacción no admite sesiones persistentes.
- `prisma.config.ts` prefiere `DATABASE_URL_UNPOOLED` para el CLI, y la app sigue usando `DATABASE_URL`.
- `scripts/test-db.cjs` crea y borra bases temporales con la conexión directa y devuelve también la URL directa de cada base de prueba.

## 4. Servicios de la aplicación

Cada servicio se arranca con `npm run start:prod` (o individualmente con `node dist/services/<nombre>/index.js`). Todos usan la misma base de datos Neon.

| Servicio | Puerto por defecto | Responsabilidad | Verificación en producción |
|---|---|---|---|
| `service-registry` | 4000 | Registro y latido de servicios | Responde (HTTP 404 en la raíz, esperado) |
| `api-gateway` | 3001 | Punto de entrada único, CORS, proxy a los demás servicios y WebSocket | `/health` = 200 |
| `auth-service` | 3002 | Login, perfil, administración de usuarios, medios | Login 200, `/me` 200, `/api/admin/overview` 200 |
| `patient-service` | 3003 | Pacientes y solicitudes de acceso | `/api/patients` 200, `/api/access-requests` 200 |
| `session-service` | 3004 | Sesiones clínicas | `/api/sessions` 200 |
| `telemetry-service` | 3005 | Telemetría del oso, control de terapia, estadísticas, Socket.IO | `/api/stats` 200, `/api/telemetry/devices` 200, WebSocket autenticado OK |

Sin token, cada servicio responde 401 (verificado directamente en su puerto).

## 5. Cómo verificar el estado

```powershell
# Compilar
npm run build

# Pruebas (usan una base temporal en la rama qa-tests)
npm test

# Arrancar la aplicación contra la base configurada en .env
npm run start:prod

# Aplicar migraciones pendientes (usa DATABASE_URL_UNPOOLED)
node scripts/migrate.cjs

# Crear o actualizar la cuenta de administración desde .env
node scripts/bootstrap-admin.cjs
```

Comprobación rápida con la app levantada: `GET http://127.0.0.1:3001/health` debe responder 200.

## 6. Variables de entorno relevantes

| Variable | Valor esperado | Dónde |
|---|---|---|
| `DATABASE_URL` | URL **pooled** de Neon (`...-pooler...`) | `.env` y variables del hosting |
| `DATABASE_URL_UNPOOLED` | URL **directa** de Neon (sin `-pooler`) | `.env`, solo para migraciones |
| `FRONTEND_URL` | Origen del frontend (CORS) | `.env` |
| `JWT_SECRET`, `TELEMETRY_API_KEY`, `SUPERADMIN_*` | Secretos | `.env` (no versionar) |
| `SEED_DEMO_DATA` | `false` en producción | `.env` |

Para desplegar en Railway o Render, configura las dos URL de Neon en el servicio. Si el hosting solo permite una, usa la pooled; las migraciones deben ejecutarse con la directa.

## 7. Pendientes

- [ ] **Revocar la API key de Neon que se pegó en el chat** (`[fragmento de clave redactado]`) y crear una nueva en https://console.neon.tech/app/settings/api-keys. Guarda la nueva solo en tu terminal.
- [ ] Revisar `.env.backup-local-*` (copia del `.env` anterior con la conexión local). Está ignorada por git, pero contiene credenciales antiguas; bórrala cuando ya no la necesites.
- [ ] Los datos del SQLite/PostgreSQL local no se migraron a Neon. Si hace falta, usar `npm run db:import-sqlite` contra la rama que corresponda.
- [ ] `.env.render.example` aún apunta a SQLite (`file:...`); debe apuntar a PostgreSQL/Neon.
- [ ] Las fechas de nacimiento de los pacientes existentes (migración `20261209000000_third_normal_form`) son estimadas a partir de la edad anterior; corregirlas con las fechas reales.
- [ ] `pg` muestra un aviso sobre `sslmode=require`. Para quitarlo, cambiar la URL a `sslmode=verify-full`.
- [ ] La rama `qa-tests` no tiene expiración; eliminarla cuando ya no se use (`neon branches delete qa-tests --project-id noisy-star-24889834`) o dejarla para las pruebas.
- [ ] Verificar el frontend conectado al gateway.
