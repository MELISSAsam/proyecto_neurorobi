# NeuroRobi · Sistema Integral de Gestión Clínica y Terapias

Propuesta de arquitectura, modelo de datos en 3FN, control de acceso por roles (RBAC) dinámico y guía de interfaz.

Se construye **sobre la plataforma que ya está en producción**: el frontend en Vercel, el backend en Railway y PostgreSQL en Railway. Así se reutilizan el despliegue, la autenticación JWT, la auditoría y la telemetría del oso NeuroRobi.

| Entregable | Dónde |
|---|---|
| 1. Arquitectura tecnológica | [§1](#1-arquitectura-tecnológica) |
| 2. Script SQL (DDL) en 3FN + RBAC | [`esquema_3fn_rbac.sql`](esquema_3fn_rbac.sql) y [§2](#2-modelo-de-datos-3fn) |
| 3. Validación de permisos (backend) y menú dinámico (frontend) | [§3](#3-control-de-acceso-rbac) |
| 4. Paleta de colores y pantallas clave | [§4](#4-guía-de-interfaz) |
| Plan de migración desde el sistema actual | [§5](#5-plan-de-implementación) |

---

## 1. Arquitectura tecnológica

```mermaid
flowchart LR
    subgraph Cliente["Navegador (móvil, tableta, escritorio)"]
        SPA["SPA React 19 + Vite + Tailwind 4<br/>Vercel"]
    end
    subgraph Railway["Railway (red privada)"]
        GW["API Gateway Express<br/>JWT · CORS · límite de peticiones"]
        AUTH["auth-service<br/>login · menú · permisos"]
        PAC["patient-service<br/>pacientes · expediente"]
        AG["agenda-service (nuevo)<br/>citas · calendario"]
        SES["session-service<br/>sesiones · notas SOAP"]
        REP["report-service (nuevo)<br/>PDF / Excel"]
        TEL["telemetry-service<br/>oso NeuroRobi · Socket.IO"]
        DB[("PostgreSQL 17<br/>esquema clinica")]
        VOL[("Volumen / almacén<br/>de objetos: adjuntos")]
    end
    OSO["Oso ESP32"] -- HTTPS + x-device-key --> GW
    SPA -- HTTPS + Bearer JWT --> GW
    GW --> AUTH & PAC & AG & SES & REP & TEL
    AUTH & PAC & AG & SES & REP & TEL --> DB
    PAC & REP --> VOL
```

| Capa | Tecnología | Motivo |
|---|---|---|
| Frontend | React 19, Vite, Tailwind CSS 4, `lucide-react`, Recharts, React Router | Ya es el stack actual. Tailwind permite diseñar *mobile-first* con tokens de color. |
| Calendario | FullCalendar (vistas día, semana y mes) o `react-big-calendar` | Arrastrar y soltar, vistas responsivas y accesibilidad resueltas. |
| Exportación | `jspdf` (ya instalado) para PDF; `exceljs` en el backend para XLSX | Los reportes con datos clínicos se generan en el servidor y quedan auditados. |
| Backend | Node 22, Express 5, microservicios detrás de un gateway | Es la arquitectura actual. Se agregan dos servicios: agenda y reportes. |
| Acceso a datos | Prisma 7 + `@prisma/adapter-pg`; consultas SQL tipadas (`$queryRaw`) para las funciones de autorización | Prisma para el CRUD; las funciones SQL son la única fuente de verdad de los permisos. |
| Base de datos | PostgreSQL 17 (Railway), copias programadas + PITR | Integridad referencial, `CHECK`, triggers y funciones `STABLE`. |
| Seguridad | JWT corto con `version_sesion`, bcrypt, CORS por origen, auditoría | Todo esto ya existe en el proyecto. |

**Principios:**
- **Denegar por defecto.** Sin una fila en `permisos_rol_modulo`, no hay acceso.
- **Doble barrera.** El frontend oculta lo no permitido (experiencia de usuario) y el backend lo bloquea (seguridad). El frontend **nunca** es la barrera de seguridad.
- **El alcance de datos está en la base de datos.** El filtro "solo lo mío / mi institución / todo" lo resuelven las funciones SQL, no un `if` repetido en cada endpoint.

---

## 2. Modelo de datos (3FN)

El DDL completo, con restricciones, funciones y datos semilla, está en **[`esquema_3fn_rbac.sql`](esquema_3fn_rbac.sql)**.

### 2.1 Diagrama entidad-relación (simplificado)

```mermaid
erDiagram
    roles ||--o{ usuarios : "tiene"
    alcances_datos ||--o{ roles : "define"
    roles ||--o{ permisos_rol_modulo : ""
    modulos_menu ||--o{ permisos_rol_modulo : ""
    modulos_menu ||--o{ modulos_menu : "padre"
    instituciones ||--o{ usuarios : ""
    instituciones ||--o{ pacientes : ""
    usuarios ||--o| terapeutas : "1:1"
    terapeutas ||--o{ terapeuta_especialidades : ""
    especialidades ||--o{ terapeuta_especialidades : ""
    pacientes ||--o{ paciente_terapeutas : ""
    terapeutas ||--o{ paciente_terapeutas : ""
    pacientes ||--o{ paciente_diagnosticos : ""
    diagnosticos ||--o{ paciente_diagnosticos : ""
    pacientes ||--o{ contactos_paciente : ""
    pacientes ||--o{ citas : ""
    terapeutas ||--o{ citas : ""
    tipos_terapia ||--o{ citas : ""
    estados_cita ||--o{ citas : ""
    citas ||--o| sesiones : "1:0..1"
    sesiones ||--o| notas_sesion : "SOAP"
    sesiones ||--o| metricas_sesion : ""
    sesiones ||--o{ lecturas_sensor : ""
    dispositivos ||--o{ sesiones : ""
    pacientes ||--o{ reportes : ""
    tipos_reporte ||--o{ reportes : ""
    usuarios ||--o{ solicitudes_acceso : "solicita"
    pacientes ||--o{ solicitudes_acceso : ""
    estados_solicitud ||--o{ solicitudes_acceso : ""
```

### 2.2 Clasificación de tablas

| Tipo | Tablas |
|---|---|
| **Catálogos** | `alcances_datos`, `especialidades`, `tipos_terapia`, `estados_cita`, `diagnosticos`, `estados_solicitud`, `tipos_reporte`, `formatos_exportacion`, `parentescos` |
| **RBAC** | `roles`, `modulos_menu`, `permisos_rol_modulo` |
| **Maestros** | `instituciones`, `usuarios`, `terapeutas`, `pacientes`, `dispositivos` + relaciones N:M (`terapeuta_especialidades`, `paciente_terapeutas`, `paciente_diagnosticos`, `contactos_paciente`) |
| **Transaccionales** | `citas`, `citas_historial_estado`, `sesiones`, `notas_sesion`, `metricas_sesion`, `lecturas_sensor`, `archivos`, `adjuntos_paciente`, `adjuntos_sesion`, `reportes`, `solicitudes_acceso` |
| **Auditoría** | `auditoria` (solo inserción) |

### 2.3 Cómo se cumple cada forma normal

| Forma | Regla | Aplicación en el esquema |
|---|---|---|
| **1FN** | Valores atómicos, sin grupos repetidos | Las especialidades, los diagnósticos y los contactos de un paciente van en tablas propias, no en columnas `especialidad1, especialidad2` ni en listas separadas por comas. Los nombres se separan en `nombres` y `apellidos`. |
| **2FN** | Ningún atributo depende solo de una parte de una clave compuesta | Las tablas con clave compuesta (`permisos_rol_modulo`, `paciente_terapeutas`, `paciente_diagnosticos`) solo guardan atributos de la relación completa (por ejemplo, `puede_ver` depende del par rol y módulo). |
| **3FN** | Ningún atributo depende de otro atributo que no sea clave | `sesiones` **no** repite `paciente_id` ni `terapeuta_id`: se obtienen desde `cita_id`. La **edad** no se guarda: se calcula desde `fecha_nacimiento`. El color y el nombre del estado viven en `estados_cita`, no en `citas`. El alcance de datos depende del **rol**, no del usuario. |

Decisiones relevantes:
- **`terapeutas` es una tabla 1:1 con `usuarios`.** Una recepcionista no tiene registro profesional, así que se evitan columnas nulas que solo aplican a un tipo de usuario.
- **Los adjuntos van en dos tablas** (`adjuntos_paciente` y `adjuntos_sesion`). Así se evita una fila con dos FK nulas mutuamente excluyentes y la dependencia transitiva sesión → paciente.
- **`lecturas_sensor.datos` es JSONB.** Cada lectura del oso es un documento atómico producido por el firmware; descomponerlo no aporta integridad y multiplicaría las filas.
- **Las citas no se solapan.** Un trigger lo valida y respeta `estados_cita.ocupa_agenda`, de modo que una cita cancelada libera el horario. Un `pg_advisory_xact_lock` evita condiciones de carrera.

### 2.4 Verificación

El script se ejecutó sobre PostgreSQL embebido y pasó **24 de 24 pruebas** de reglas de negocio:

| Prueba | Resultado |
|---|---|
| El terapeuta ve **solo sus sesiones** | ✅ |
| El administrador ve todas las sesiones de **su** institución y ninguna de otras | ✅ |
| El Super Admin ve todo | ✅ |
| Una solicitud **pendiente** o **vencida** no da acceso; una **aprobada** sí | ✅ |
| Nadie puede aprobar su propia solicitud | ✅ |
| Se bloquea una cita solapada; una cita cancelada libera el horario | ✅ |
| La recepcionista no ve notas clínicas; el terapeuta no ve "Roles y permisos" | ✅ |
| El menú de cada rol contiene solo sus módulos | ✅ |
| No se puede dar permiso de crear, editar o eliminar sin permiso de ver | ✅ |

---

## 3. Control de acceso (RBAC)

### 3.1 Modelo

```
usuarios ──► roles ──► alcances_datos       (QUÉ registros: PROPIO | INSTITUCION | GLOBAL)
               │
               └──► permisos_rol_modulo ◄── modulos_menu   (QUÉ pantallas y acciones)
```

Una petición se autoriza en **dos preguntas independientes**:

1. **¿Puede usar este módulo con esta acción?** → `fn_tiene_permiso(usuario, 'notas_clinicas', 'EDITAR')`
2. **¿Puede tocar *este* registro?** → `fn_pacientes_visibles(usuario)` / `fn_sesiones_visibles(usuario)`

| Rol semilla | Alcance | Qué ve |
|---|---|---|
| Super Admin | GLOBAL | Todo, en todas las instituciones |
| Administrador | INSTITUCION | Todo lo de su institución; **aprueba solicitudes** |
| Terapeuta | PROPIO | Sus pacientes y **solo las sesiones que él atendió** |
| Recepcionista | INSTITUCION | Agenda y ficha administrativa; **ningún módulo clínico** |

Para crear un rol nuevo desde la interfaz basta con insertar una fila en `roles` y sus filas en `permisos_rol_modulo`. **No hay que tocar código.**

### 3.2 Solicitud de acceso a terapias de otros colegas

```mermaid
sequenceDiagram
    participant T as Terapeuta
    participant API
    participant A as Administrador
    T->>API: POST /api/solicitudes {pacienteId, motivo}
    API->>API: fn_tiene_permiso(T,'solicitudes','CREAR')<br/>¿el paciente está en fn_pacientes_visibles(T)?
    API-->>A: Notificación "1 solicitud pendiente"
    A->>API: PATCH /api/solicitudes/:id {decision: APROBADA, venceEn?}
    API->>API: fn_tiene_permiso(A,'solicitudes','EDITAR')<br/>¿el paciente está en fn_pacientes_visibles(A)?<br/>¿A ≠ solicitante?
    API-->>T: Ahora fn_sesiones_visibles(T) incluye<br/>todas las sesiones de ese paciente
    A->>API: PATCH {decision: REVOCADA} (cuando quiera)
```

### 3.3 Backend: validación de permisos (Express + TypeScript)

```ts
// shared/authz.ts
type Accion = 'VER' | 'CREAR' | 'EDITAR' | 'ELIMINAR';
const HTTP_A_ACCION: Record<string, Accion> = {
  GET: 'VER', POST: 'CREAR', PUT: 'EDITAR', PATCH: 'EDITAR', DELETE: 'ELIMINAR',
};

// Caché corta por usuario: evita consultar la BD en cada petición.
// Se invalida al cambiar permisos del rol (evento) o a los 60 s.
const cache = new Map<string, { permisos: Set<string>; expira: number }>();

async function permisosDe(usuarioId: bigint): Promise<Set<string>> {
  const key = usuarioId.toString(), hit = cache.get(key);
  if (hit && hit.expira > Date.now()) return hit.permisos;
  const filas = await prisma.$queryRaw<MenuFila[]>`SELECT * FROM clinica.fn_menu_usuario(${usuarioId})`;
  const permisos = new Set<string>();
  for (const f of filas) {
    permisos.add(`${f.codigo}:VER`);
    if (f.puede_crear)    permisos.add(`${f.codigo}:CREAR`);
    if (f.puede_editar)   permisos.add(`${f.codigo}:EDITAR`);
    if (f.puede_eliminar) permisos.add(`${f.codigo}:ELIMINAR`);
  }
  cache.set(key, { permisos, expira: Date.now() + 60_000 });
  return permisos;
}

// Middleware: protege un router completo por módulo.
export const requiereModulo = (modulo: string, accion?: Accion) =>
  async (req: Request, res: Response, next: NextFunction) => {
    const u = actor(res);                                   // puesto por authenticate()
    const a = accion ?? HTTP_A_ACCION[req.method];
    if (!(await permisosDe(u.id)).has(`${modulo}:${a}`)) {
      await auditar(u, modulo, 'DENEGADO', req.originalUrl);
      return res.status(403).json({ error: 'No tienes permiso para esta acción' });
    }
    next();
  };

// Filtro de registros: siempre por las funciones SQL, nunca a mano.
export const sesionesVisibles = (u: Actor) => prisma.$queryRaw<{ sesion_id: bigint }[]>`
  SELECT sesion_id FROM clinica.fn_sesiones_visibles(${u.id})`;

export async function exigirSesionVisible(u: Actor, sesionId: bigint) {
  const [fila] = await prisma.$queryRaw<{ ok: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM clinica.fn_sesiones_visibles(${u.id}) WHERE sesion_id = ${sesionId}) AS ok`;
  if (!fila?.ok) fail(404, 'Sesión no disponible');      // 404: no revela que existe
}
```

```ts
// routes/sesiones.ts
router.use(authenticate, requiereModulo('sesiones'));

router.get('/', async (req, res) => {
  const u = actor(res);
  const sesiones = await prisma.$queryRaw`
    SELECT s.*, c.paciente_id, c.terapeuta_id
    FROM clinica.sesiones s
    JOIN clinica.citas c ON c.id = s.cita_id
    WHERE s.id IN (SELECT sesion_id FROM clinica.fn_sesiones_visibles(${u.id}))
    ORDER BY s.inicio_real DESC`;
  res.json(sesiones);
});

router.get('/:id', async (req, res) => {
  const u = actor(res), id = BigInt(req.params.id);
  await exigirSesionVisible(u, id);
  await auditar(u, 'sesiones', 'VER', `sesion:${id}`);
  res.json(await obtenerSesion(id));
});

// routes/solicitudes.ts: aprobar o rechazar
router.patch('/:id', requiereModulo('solicitudes', 'EDITAR'), async (req, res) => {
  const u = actor(res);
  const s = await prisma.solicitudesAcceso.findUniqueOrThrow({ where: { id: BigInt(req.params.id) } });
  if (s.solicitanteId === u.id) fail(403, 'No puedes revisar tu propia solicitud');
  if (!(await pacienteVisible(u, s.pacienteId))) fail(404, 'Solicitud no disponible');
  // ...actualizar estado, revisada_por, revisada_en, vence_en; auditar; notificar.
});
```

```ts
// routes/auth.ts: el frontend pide su menú al iniciar sesión
router.get('/me/menu', authenticate, async (_req, res) => {
  res.json(await prisma.$queryRaw`SELECT * FROM clinica.fn_menu_usuario(${actor(res).id})`);
});
```

**Defensa adicional (opcional): Row-Level Security.** Las mismas funciones sirven como política RLS. Por ejemplo: `CREATE POLICY p ON sesiones USING (id IN (SELECT sesion_id FROM fn_sesiones_visibles(current_setting('app.usuario_id')::bigint)))`. El backend ejecuta `SET LOCAL app.usuario_id = …` en cada transacción. Así, un error de programación en un endpoint tampoco filtra datos.

### 3.4 Frontend: menú dinámico (React)

```tsx
// context/PermisosContext.tsx
type ItemMenu = { id: number; codigo: string; nombre: string; ruta: string | null; icono: string;
                  padre_id: number | null; puede_crear: boolean; puede_editar: boolean; puede_eliminar: boolean };

const PermisosContext = createContext<{ menu: ItemMenu[]; puede: (m: string, a: Accion) => boolean }>(null!);

export function PermisosProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<ItemMenu[]>([]);
  useEffect(() => { api.get('/api/auth/me/menu').then(r => setMenu(r.data)); }, []);
  const indice = useMemo(() => new Map(menu.map(m => [m.codigo, m])), [menu]);
  const puede = (m: string, a: Accion) => {
    const it = indice.get(m); if (!it) return false;       // sin fila = sin acceso
    return a === 'VER' || (a === 'CREAR' && it.puede_crear) ||
           (a === 'EDITAR' && it.puede_editar) || (a === 'ELIMINAR' && it.puede_eliminar);
  };
  return <PermisosContext.Provider value={{ menu, puede }}>{children}</PermisosContext.Provider>;
}

// components/shared/MenuLateral.tsx: construye el árbol a partir de la lista plana
export function MenuLateral() {
  const { menu } = useContext(PermisosContext);
  const raices = menu.filter(m => m.padre_id === null);
  const hijos = (id: number) => menu.filter(m => m.padre_id === id);
  return (
    <nav aria-label="Principal">
      {raices.map(r => {
        const sub = hijos(r.id);
        if (!r.ruta && sub.length === 0) return null;        // agrupador vacío: no se muestra
        return r.ruta
          ? <ItemNav key={r.id} item={r} />
          : <Grupo key={r.id} titulo={r.nombre} icono={r.icono}>{sub.map(h => <ItemNav key={h.id} item={h} />)}</Grupo>;
      })}
    </nav>
  );
}

// Protección de rutas y botones
export const RutaProtegida = ({ modulo, children }: { modulo: string; children: ReactNode }) =>
  useContext(PermisosContext).puede(modulo, 'VER') ? <>{children}</> : <Navigate to="/inicio" replace />;

export const Puede = ({ modulo, accion, children }: { modulo: string; accion: Accion; children: ReactNode }) =>
  useContext(PermisosContext).puede(modulo, accion) ? <>{children}</> : null;

// Uso:  <Puede modulo="pacientes" accion="CREAR"><Boton>Nuevo paciente</Boton></Puede>
```

El ícono se resuelve por nombre desde `lucide-react` (`icons[pascalCase(item.icono)]`), así que agregar un módulo nuevo **no requiere desplegar el frontend** si su pantalla ya existe.

---

## 4. Guía de interfaz

### 4.1 Paleta (tokens de Tailwind 4)

| Token | Hex | Uso |
|---|---|---|
| `--color-primario` | `#3E7CB1` | Azul sereno: botones principales y enlaces |
| `--color-primario-suave` | `#E8F1F8` | Fondos de selección y chips |
| `--color-salvia` | `#7FA88E` | Verde salvia: éxito, confirmaciones y progreso positivo |
| `--color-salvia-suave` | `#EEF5F0` | Fondos de tarjetas de logro |
| `--color-fondo` | `#F7F9FB` | Fondo de la aplicación |
| `--color-superficie` | `#FFFFFF` | Tarjetas y paneles |
| `--color-texto` | `#1F2D3A` | Texto principal (contraste AA sobre el fondo) |
| `--color-texto-suave` | `#5B6B7A` | Texto secundario |
| `--color-alerta` | `#C9A227` | Ámbar: notas pendientes y avisos |
| `--color-peligro` | `#C26D5C` | Terracota suave: errores e inasistencias (sin rojo agresivo) |

**Estados de cita** (vienen de `estados_cita.color_hex`, editables desde el catálogo):
🔵 Programada `#5B8DB8` · 🟢 Confirmada `#3F8F7A` · 🟡 En curso `#C9A227` · 🌿 Completada `#6B9E78` · ⚪ Cancelada `#9AA5B1` · 🟤 No asistió `#C26D5C`

Reglas: el color **nunca va solo** (siempre se acompaña de un ícono y un texto, por accesibilidad). Los modos claro y oscuro usan los mismos tokens. Las micro-interacciones son de 150–200 ms (un *check* que se dibuja al guardar, un *toast* de salvia con la opción **Deshacer** en las acciones destructivas) y se respeta `prefers-reduced-motion`.

### 4.2 Pantallas clave (*mobile-first*)

| Pantalla | Móvil (≤ 640 px) | Escritorio (≥ 1024 px) | Tarea frecuente en ≤ 3 clics |
|---|---|---|---|
| **Inicio (Dashboard)** | Tarjetas apiladas: *Próxima cita*, *Hoy (n)*, *Notas pendientes (n)* | 4 KPIs arriba; agenda del día a la izquierda; pacientes activos y notas pendientes a la derecha | Inicio → *Nota pendiente* → editor SOAP (**2**) |
| **Agenda** | Vista **día** por defecto, deslizar para cambiar de día; botón flotante **+** | Vista **semana**; arrastrar para reprogramar; panel lateral con el detalle | Agenda → hueco libre → *Guardar cita* (**3**) |
| **Paciente / línea de tiempo** | Encabezado compacto y pestañas *Resumen · Sesiones · Archivos* | Columna izquierda con la ficha; centro con la **línea de tiempo** (citas, sesiones, notas, hitos) y la gráfica de evolución de métricas NeuroRobi | Pacientes → paciente → sesión (**3**) |
| **Sesión en vivo** | Indicadores grandes del oso; botón *Finalizar* fijo abajo | Telemetría en tiempo real + nota SOAP en paralelo | Agenda → cita → *Iniciar sesión* (**3**) |
| **Nota SOAP** | Un acordeón por sección S/O/A/P, autoguardado | 4 bloques en una cuadrícula 2×2, plantillas, *Firmar* | Notas → nota → *Firmar* (**3**) |
| **Reportes** | Lista de plantillas con *Generar* | Filtros (paciente, periodo, tipo) y vista previa con *PDF* / *Excel* | Paciente → *Reporte de progreso* → *PDF* (**3**) |
| **Solicitudes de acceso** | Terapeuta: *Pedir acceso* desde el paciente. Admin: bandeja con *Aprobar* / *Rechazar* | Tabla con motivo, solicitante, paciente y vigencia | Admin: Solicitudes → *Aprobar* (**2**) |
| **Roles y permisos** | Lista de roles; matriz de permisos por módulo como tarjetas | **Matriz** módulos × (Ver/Crear/Editar/Eliminar) con casillas y *Guardar* | Roles → rol → casilla → *Guardar* (**3**) |

Cuando un terapeuta abre un paciente con sesiones de otros colegas que no puede ver, la línea de tiempo muestra un aviso: *"Hay 3 sesiones de otros profesionales. [Solicitar acceso]"*. No se muestra su contenido, solo el aviso.

---

## 5. Plan de implementación

El sistema actual usa el esquema Prisma `public` (`Specialist`, `Patient`, `ClinicalSession`…), con datos reales importados a Railway. La migración se hace **por fases, sin perder datos ni dejar el sistema caído**:

| Fase | Contenido | Resultado visible |
|---|---|---|
| **1. Aislamiento de sesiones** *(lo más urgente)* | Tabla `solicitudes_acceso`; filtrar `ClinicalSession` por `specialistId` para terapeutas; bandeja de solicitudes en la Consola de administración | El terapeuta ve solo sus terapias y pide permiso para ver las demás |
| 2. RBAC dinámico | `roles`, `modulos_menu`, `permisos_rol_modulo`; reemplazar `AccessLevel` por `rol_id` (los tres niveles actuales pasan a ser roles semilla); endpoint `/me/menu`; menú dinámico | Se pueden crear roles (ej. Recepcionista) desde la interfaz |
| 3. Agenda | `citas`, `estados_cita`, `tipos_terapia`; calendario día/semana/mes; cada sesión NeuroRobi se vincula a una cita | Calendario y dashboard del día |
| 4. Expediente | `notas_sesion` (SOAP, firma), adjuntos, diagnósticos CIE, contactos | Notas de evolución formales y archivos |
| 5. Reportes | `reportes`, generación de PDF y XLSX en el servidor, certificados | Reportes de progreso descargables |

**Ya aplicado en producción:**
- Fase 1, con la tabla `AccessRequest`.
- Normalización a 3FN del esquema actual (migración `20261209000000_third_normal_form`):
  - catálogo `Diagnosis` con llave foránea desde `Patient`;
  - `Patient.birthDate` en lugar de la edad;
  - se eliminaron `ClinicalSession.patientName` y los `deviceType` y valores repetidos de `SensorReading` y `SpikesLogItem`;
  - las lecturas del oso pasaron a un solo documento JSONB;
  - se agregaron llaves foráneas en `TelemetryPacket.patientId`, `NeuroDevice.leasePatientId` y `NeuroDevice.leaseOwnerId`.

  Se conservaron dos campos a propósito, porque no son copias de otra tabla:
  - `ClinicalSession.specialistRole` es la especialidad con la que se hizo esa terapia;
  - `AuditLog.actorName` es una foto histórica que debe sobrevivir aunque se borre el usuario.

  Los totales `pulses`, `squeezes` y `shakes` son valores calculados que se guardan para no recalcular cada lectura en los reportes. No rompen la 3FN porque no dependen de otro atributo de la misma fila.

Cada fase es una migración de Prisma independiente (`prisma/migrations-postgresql/`) que se aplica sola en Railway con el *pre-deploy* que ya existe. Antes de cada fase se toma una copia de seguridad de PostgreSQL.
