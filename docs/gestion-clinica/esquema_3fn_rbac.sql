-- =====================================================================
-- NeuroRobi · Sistema Integral de Gestión Clínica y Terapias
-- Esquema relacional en Tercera Forma Normal (3FN) + RBAC dinámico
-- Motor: PostgreSQL 16+ (compatible con Railway PostgreSQL)
-- =====================================================================
-- Convenciones:
--   * Nombres en español, snake_case, tablas en plural.
--   * Llaves primarias: id BIGINT GENERATED ALWAYS AS IDENTITY
--     (los catálogos usan SMALLINT).
--   * Ningún dato derivable se almacena (ej. la edad se calcula desde
--     fecha_nacimiento; el paciente de una sesión se obtiene vía su cita).
--   * Tiempos en TIMESTAMPTZ (UTC).
-- Orden: extensiones → catálogos → RBAC → maestros → transaccionales
--        → acceso a datos → auditoría → funciones → datos semilla.
-- =====================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS clinica;
SET search_path TO clinica, public;

-- Necesaria para impedir citas solapadas del mismo terapeuta (EXCLUDE).
CREATE EXTENSION IF NOT EXISTS btree_gist;
-- Correos sin distinción de mayúsculas.
CREATE EXTENSION IF NOT EXISTS citext;

-- =====================================================================
-- 1. CATÁLOGOS (datos de referencia independientes)
-- =====================================================================

CREATE TABLE alcances_datos (
    id          SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo      VARCHAR(20)  NOT NULL UNIQUE,   -- PROPIO | INSTITUCION | GLOBAL
    descripcion VARCHAR(200) NOT NULL
);

CREATE TABLE especialidades (
    id     SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nombre VARCHAR(100) NOT NULL UNIQUE,
    activo BOOLEAN      NOT NULL DEFAULT TRUE
);

CREATE TABLE tipos_terapia (
    id                 SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nombre             VARCHAR(100) NOT NULL UNIQUE,
    duracion_minutos   SMALLINT     NOT NULL CHECK (duracion_minutos BETWEEN 5 AND 480),
    color_hex          CHAR(7)      NOT NULL CHECK (color_hex ~ '^#[0-9A-Fa-f]{6}$'),
    activo             BOOLEAN      NOT NULL DEFAULT TRUE
);

CREATE TABLE estados_cita (
    id          SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo      VARCHAR(20)  NOT NULL UNIQUE,  -- PROGRAMADA, CONFIRMADA, EN_CURSO, ...
    nombre      VARCHAR(50)  NOT NULL,
    color_hex   CHAR(7)      NOT NULL CHECK (color_hex ~ '^#[0-9A-Fa-f]{6}$'),
    es_final    BOOLEAN      NOT NULL DEFAULT FALSE,  -- no admite más cambios
    ocupa_agenda BOOLEAN     NOT NULL DEFAULT TRUE    -- FALSE: cancelada/no asistió liberan el horario
);

CREATE TABLE diagnosticos (
    id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo_cie  VARCHAR(10)  NOT NULL UNIQUE,   -- CIE-10 / CIE-11
    descripcion VARCHAR(300) NOT NULL
);

CREATE TABLE estados_solicitud (
    id     SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo VARCHAR(20) NOT NULL UNIQUE           -- PENDIENTE, APROBADA, RECHAZADA, REVOCADA
);

CREATE TABLE tipos_reporte (
    id     SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo VARCHAR(30)  NOT NULL UNIQUE,         -- PROGRESO, CERTIFICADO_ASISTENCIA, ...
    nombre VARCHAR(100) NOT NULL
);

CREATE TABLE formatos_exportacion (
    id     SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo VARCHAR(10) NOT NULL UNIQUE,          -- PDF, XLSX
    mime   VARCHAR(100) NOT NULL
);

CREATE TABLE parentescos (
    id     SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nombre VARCHAR(50) NOT NULL UNIQUE
);

-- =====================================================================
-- 2. RBAC DINÁMICO (roles, menús y permisos granulares)
-- =====================================================================

CREATE TABLE roles (
    id               SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nombre           VARCHAR(60)  NOT NULL UNIQUE,
    descripcion      VARCHAR(300) NOT NULL DEFAULT '',
    alcance_datos_id SMALLINT     NOT NULL REFERENCES alcances_datos(id),
    es_sistema       BOOLEAN      NOT NULL DEFAULT FALSE,  -- roles base: no se pueden borrar
    activo           BOOLEAN      NOT NULL DEFAULT TRUE,
    creado_en        TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Árbol de menú. "codigo" es el identificador estable que usa el backend
-- para proteger rutas (ej. 'pacientes', 'notas_clinicas').
CREATE TABLE modulos_menu (
    id         SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo     VARCHAR(50)  NOT NULL UNIQUE,
    nombre     VARCHAR(80)  NOT NULL,
    ruta       VARCHAR(150),                         -- NULL = agrupador sin pantalla
    icono      VARCHAR(50)  NOT NULL DEFAULT 'circle', -- nombre de ícono lucide-react
    padre_id   SMALLINT     REFERENCES modulos_menu(id) ON DELETE RESTRICT,
    orden      SMALLINT     NOT NULL DEFAULT 0,
    activo     BOOLEAN      NOT NULL DEFAULT TRUE,
    CHECK (padre_id IS NULL OR padre_id <> id)
);

-- Tabla pivote: qué puede hacer cada rol en cada módulo.
CREATE TABLE permisos_rol_modulo (
    rol_id         SMALLINT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    modulo_id      SMALLINT NOT NULL REFERENCES modulos_menu(id) ON DELETE CASCADE,
    puede_ver      BOOLEAN  NOT NULL DEFAULT FALSE,
    puede_crear    BOOLEAN  NOT NULL DEFAULT FALSE,
    puede_editar   BOOLEAN  NOT NULL DEFAULT FALSE,
    puede_eliminar BOOLEAN  NOT NULL DEFAULT FALSE,
    PRIMARY KEY (rol_id, modulo_id),
    -- No tiene sentido crear/editar/eliminar sin poder ver.
    CHECK (puede_ver OR NOT (puede_crear OR puede_editar OR puede_eliminar))
);

-- =====================================================================
-- 3. DATOS MAESTROS
-- =====================================================================

CREATE TABLE instituciones (
    id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nombre    VARCHAR(150) NOT NULL,
    ruc       VARCHAR(20)  UNIQUE,
    telefono  VARCHAR(30),
    direccion VARCHAR(250),
    activo    BOOLEAN      NOT NULL DEFAULT TRUE,
    creado_en TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Identidad y credenciales de cualquier persona que entra al sistema.
CREATE TABLE usuarios (
    id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    institucion_id         BIGINT       NOT NULL REFERENCES instituciones(id),
    rol_id                 SMALLINT     NOT NULL REFERENCES roles(id),
    correo                 CITEXT       NOT NULL UNIQUE,
    hash_contrasena        VARCHAR(255) NOT NULL,           -- bcrypt / argon2
    nombres                VARCHAR(100) NOT NULL,
    apellidos              VARCHAR(100) NOT NULL,
    telefono               VARCHAR(30),
    foto_url               VARCHAR(300),
    debe_cambiar_contrasena BOOLEAN     NOT NULL DEFAULT FALSE,
    version_sesion         INTEGER      NOT NULL DEFAULT 0, -- invalida JWT al cambiar
    activo                 BOOLEAN      NOT NULL DEFAULT TRUE,
    ultimo_acceso_en       TIMESTAMPTZ,
    creado_en              TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX ix_usuarios_institucion_rol ON usuarios (institucion_id, rol_id) WHERE activo;

-- Datos profesionales: solo existen para usuarios que atienden pacientes.
-- Relación 1:1 con usuarios (la PK es también FK).
CREATE TABLE terapeutas (
    usuario_id          BIGINT      PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
    registro_profesional VARCHAR(50) UNIQUE,     -- n.º SENESCYT / colegiatura
    biografia           TEXT        NOT NULL DEFAULT ''
);

-- Un terapeuta puede tener varias especialidades (N:M → tabla propia, 1FN).
CREATE TABLE terapeuta_especialidades (
    terapeuta_id    BIGINT   NOT NULL REFERENCES terapeutas(usuario_id) ON DELETE CASCADE,
    especialidad_id SMALLINT NOT NULL REFERENCES especialidades(id),
    PRIMARY KEY (terapeuta_id, especialidad_id)
);

CREATE TABLE pacientes (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    institucion_id      BIGINT       NOT NULL REFERENCES instituciones(id),
    documento_identidad VARCHAR(20)  NOT NULL,
    nombres             VARCHAR(100) NOT NULL,
    apellidos           VARCHAR(100) NOT NULL,
    fecha_nacimiento    DATE         NOT NULL CHECK (fecha_nacimiento > DATE '1900-01-01'),
    observacion_inicial TEXT         NOT NULL DEFAULT '',
    foto_url            VARCHAR(300),
    activo              BOOLEAN      NOT NULL DEFAULT TRUE,
    registrado_por      BIGINT       NOT NULL REFERENCES usuarios(id),
    registrado_en       TIMESTAMPTZ  NOT NULL DEFAULT now(),
    UNIQUE (institucion_id, documento_identidad)
);

-- Responsables / contactos de emergencia (un paciente puede tener varios).
CREATE TABLE contactos_paciente (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    paciente_id   BIGINT       NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE,
    parentesco_id SMALLINT     NOT NULL REFERENCES parentescos(id),
    nombre        VARCHAR(150) NOT NULL,
    telefono      VARCHAR(30)  NOT NULL,
    correo        CITEXT,
    es_principal  BOOLEAN      NOT NULL DEFAULT FALSE
);
-- Solo un contacto principal por paciente.
CREATE UNIQUE INDEX ux_contacto_principal ON contactos_paciente (paciente_id) WHERE es_principal;

-- Diagnósticos del paciente (N:M con historial).
CREATE TABLE paciente_diagnosticos (
    paciente_id       BIGINT  NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE,
    diagnostico_id    INTEGER NOT NULL REFERENCES diagnosticos(id),
    fecha_diagnostico DATE    NOT NULL,
    diagnosticado_por BIGINT  REFERENCES usuarios(id),
    vigente           BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (paciente_id, diagnostico_id, fecha_diagnostico)
);

-- Terapeutas a cargo de cada paciente.
CREATE TABLE paciente_terapeutas (
    paciente_id  BIGINT      NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE,
    terapeuta_id BIGINT      NOT NULL REFERENCES terapeutas(usuario_id) ON DELETE CASCADE,
    asignado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (paciente_id, terapeuta_id)
);
CREATE INDEX ix_paciente_terapeutas_terapeuta ON paciente_terapeutas (terapeuta_id);

-- Osos NeuroRobi (dispositivos de telemetría).
CREATE TABLE dispositivos (
    id             VARCHAR(50)  PRIMARY KEY,                 -- ej. 'oso-principal'
    institucion_id BIGINT       NOT NULL REFERENCES instituciones(id),
    nombre         VARCHAR(100) NOT NULL,
    hash_clave     CHAR(64)     NOT NULL UNIQUE,             -- SHA-256 de la clave
    activo         BOOLEAN      NOT NULL DEFAULT TRUE,
    visto_en       TIMESTAMPTZ
);

-- =====================================================================
-- 4. DATOS TRANSACCIONALES
-- =====================================================================

CREATE TABLE citas (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    paciente_id    BIGINT      NOT NULL REFERENCES pacientes(id),
    terapeuta_id   BIGINT      NOT NULL REFERENCES terapeutas(usuario_id),
    tipo_terapia_id SMALLINT   NOT NULL REFERENCES tipos_terapia(id),
    estado_cita_id SMALLINT    NOT NULL REFERENCES estados_cita(id),
    inicia_en      TIMESTAMPTZ NOT NULL,
    termina_en     TIMESTAMPTZ NOT NULL,
    motivo         VARCHAR(300) NOT NULL DEFAULT '',
    creada_por     BIGINT      NOT NULL REFERENCES usuarios(id),
    creada_en      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (termina_en > inicia_en)
);
CREATE INDEX ix_citas_terapeuta_fecha ON citas (terapeuta_id, inicia_en);
CREATE INDEX ix_citas_paciente_fecha  ON citas (paciente_id, inicia_en);
CREATE INDEX ix_citas_rango ON citas USING gist (terapeuta_id, tstzrange(inicia_en, termina_en, '[)'));

-- Un terapeuta no puede tener dos citas solapadas que ocupen agenda.
-- (Un EXCLUDE no puede consultar el catálogo de estados; por eso trigger.)
CREATE OR REPLACE FUNCTION fn_validar_cita_sin_solape() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT (SELECT ocupa_agenda FROM estados_cita WHERE id = NEW.estado_cita_id) THEN
        RETURN NEW;
    END IF;
    -- Serializa altas concurrentes del mismo terapeuta dentro de la transacción.
    PERFORM pg_advisory_xact_lock(NEW.terapeuta_id);
    IF EXISTS (
        SELECT 1 FROM citas c
        JOIN estados_cita e ON e.id = c.estado_cita_id AND e.ocupa_agenda
        WHERE c.terapeuta_id = NEW.terapeuta_id
          AND c.id IS DISTINCT FROM NEW.id
          AND tstzrange(c.inicia_en, c.termina_en, '[)') && tstzrange(NEW.inicia_en, NEW.termina_en, '[)')
    ) THEN
        RAISE EXCEPTION 'El terapeuta ya tiene una cita en ese horario'
              USING ERRCODE = 'exclusion_violation';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER tg_citas_sin_solape
BEFORE INSERT OR UPDATE OF terapeuta_id, inicia_en, termina_en, estado_cita_id ON citas
FOR EACH ROW EXECUTE FUNCTION fn_validar_cita_sin_solape();

-- Historial de cambios de estado (trazabilidad sin perder el estado actual).
CREATE TABLE citas_historial_estado (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    cita_id        BIGINT      NOT NULL REFERENCES citas(id) ON DELETE CASCADE,
    estado_cita_id SMALLINT    NOT NULL REFERENCES estados_cita(id),
    cambiado_por   BIGINT      NOT NULL REFERENCES usuarios(id),
    cambiado_en    TIMESTAMPTZ NOT NULL DEFAULT now(),
    comentario     VARCHAR(300) NOT NULL DEFAULT ''
);

-- La sesión es la atención efectivamente realizada. Paciente y terapeuta
-- NO se repiten aquí: se obtienen de la cita (evita dependencia transitiva).
CREATE TABLE sesiones (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    cita_id         BIGINT      NOT NULL UNIQUE REFERENCES citas(id),
    dispositivo_id  VARCHAR(50) REFERENCES dispositivos(id),
    inicio_real     TIMESTAMPTZ NOT NULL,
    fin_real        TIMESTAMPTZ,
    CHECK (fin_real IS NULL OR fin_real >= inicio_real)
);

-- Nota de evolución en formato SOAP (1:1 con la sesión).
CREATE TABLE notas_sesion (
    sesion_id    BIGINT      PRIMARY KEY REFERENCES sesiones(id) ON DELETE CASCADE,
    subjetivo    TEXT        NOT NULL DEFAULT '',   -- S: lo que refiere paciente/familia
    objetivo     TEXT        NOT NULL DEFAULT '',   -- O: lo observado / medido
    analisis     TEXT        NOT NULL DEFAULT '',   -- A: interpretación clínica
    plan         TEXT        NOT NULL DEFAULT '',   -- P: próximos pasos
    firmada_por  BIGINT      REFERENCES usuarios(id),
    firmada_en   TIMESTAMPTZ,
    actualizada_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Una nota firmada debe tener firmante y fecha (y viceversa).
    CHECK ((firmada_por IS NULL) = (firmada_en IS NULL))
);

-- Métricas calculadas por NeuroRobi (1:1 con la sesión).
CREATE TABLE metricas_sesion (
    sesion_id            BIGINT  PRIMARY KEY REFERENCES sesiones(id) ON DELETE CASCADE,
    pulsaciones          INTEGER NOT NULL DEFAULT 0 CHECK (pulsaciones >= 0),
    apretones            INTEGER NOT NULL DEFAULT 0 CHECK (apretones >= 0),
    sacudidas            INTEGER NOT NULL DEFAULT 0 CHECK (sacudidas >= 0),
    fuerza_abrazo_prom   NUMERIC(8,2) NOT NULL DEFAULT 0,
    fuerza_abrazo_max    NUMERIC(8,2) NOT NULL DEFAULT 0,
    indice_confort       NUMERIC(5,2) NOT NULL DEFAULT 0,
    sincronia_bilateral  NUMERIC(5,2) NOT NULL DEFAULT 0,
    porcentaje_calma     NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (porcentaje_calma BETWEEN 0 AND 100)
);

-- Lecturas crudas del oso durante la sesión.
CREATE TABLE lecturas_sensor (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sesion_id   BIGINT      NOT NULL REFERENCES sesiones(id) ON DELETE CASCADE,
    registrada_en TIMESTAMPTZ NOT NULL,
    datos       JSONB       NOT NULL     -- carga del sensor (valor atómico: un documento)
);
CREATE INDEX ix_lecturas_sesion_tiempo ON lecturas_sensor (sesion_id, registrada_en);

-- Archivos subidos (metadatos; el binario vive en almacenamiento de objetos).
CREATE TABLE archivos (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nombre       VARCHAR(255) NOT NULL,
    mime         VARCHAR(100) NOT NULL,
    tamano_bytes BIGINT       NOT NULL CHECK (tamano_bytes > 0),
    ruta_almacen VARCHAR(400) NOT NULL UNIQUE,
    sha256       CHAR(64)     NOT NULL,
    subido_por   BIGINT       NOT NULL REFERENCES usuarios(id),
    subido_en    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Un adjunto pertenece al expediente del paciente o a una sesión concreta.
-- Tablas separadas evitan columnas nulas mutuamente excluyentes.
CREATE TABLE adjuntos_paciente (
    archivo_id  BIGINT PRIMARY KEY REFERENCES archivos(id) ON DELETE CASCADE,
    paciente_id BIGINT NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE
);
CREATE TABLE adjuntos_sesion (
    archivo_id BIGINT PRIMARY KEY REFERENCES archivos(id) ON DELETE CASCADE,
    sesion_id  BIGINT NOT NULL REFERENCES sesiones(id) ON DELETE CASCADE
);

-- Reportes y certificados generados.
CREATE TABLE reportes (
    id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    paciente_id           BIGINT      NOT NULL REFERENCES pacientes(id),
    tipo_reporte_id       SMALLINT    NOT NULL REFERENCES tipos_reporte(id),
    formato_exportacion_id SMALLINT   NOT NULL REFERENCES formatos_exportacion(id),
    periodo_desde         DATE        NOT NULL,
    periodo_hasta         DATE        NOT NULL,
    archivo_id            BIGINT      UNIQUE REFERENCES archivos(id),
    generado_por          BIGINT      NOT NULL REFERENCES usuarios(id),
    generado_en           TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (periodo_hasta >= periodo_desde)
);

-- =====================================================================
-- 5. ACCESO EXCEPCIONAL A DATOS (solicitudes al administrador)
-- Un terapeuta con alcance PROPIO solo ve las sesiones que él atendió.
-- Para ver sesiones de otros colegas sobre un paciente, pide permiso;
-- un usuario con alcance INSTITUCION o GLOBAL lo aprueba o rechaza.
-- =====================================================================

CREATE TABLE solicitudes_acceso (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    solicitante_id       BIGINT      NOT NULL REFERENCES usuarios(id),
    paciente_id          BIGINT      NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE,
    estado_solicitud_id  SMALLINT    NOT NULL REFERENCES estados_solicitud(id),
    motivo               VARCHAR(500) NOT NULL CHECK (length(trim(motivo)) >= 10),
    solicitada_en        TIMESTAMPTZ NOT NULL DEFAULT now(),
    revisada_por         BIGINT      REFERENCES usuarios(id),
    revisada_en          TIMESTAMPTZ,
    comentario_revision  VARCHAR(500),
    vence_en             TIMESTAMPTZ,            -- NULL = hasta que se revoque
    CHECK ((revisada_por IS NULL) = (revisada_en IS NULL)),
    CHECK (revisada_por IS NULL OR revisada_por <> solicitante_id),
    CHECK (vence_en IS NULL OR vence_en > solicitada_en)
);
CREATE INDEX ix_solicitudes_solicitante ON solicitudes_acceso (solicitante_id, paciente_id);
CREATE INDEX ix_solicitudes_estado      ON solicitudes_acceso (estado_solicitud_id);

-- =====================================================================
-- 6. AUDITORÍA (solo inserción)
-- =====================================================================

CREATE TABLE auditoria (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    usuario_id  BIGINT      REFERENCES usuarios(id),
    modulo_id   SMALLINT    REFERENCES modulos_menu(id),
    accion      VARCHAR(20) NOT NULL CHECK (accion IN ('VER','CREAR','EDITAR','ELIMINAR','LOGIN','DENEGADO')),
    recurso     VARCHAR(200) NOT NULL,
    ip          INET,
    ocurrio_en  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_auditoria_usuario_fecha ON auditoria (usuario_id, ocurrio_en DESC);

-- =====================================================================
-- 7. FUNCIONES DE AUTORIZACIÓN (la fuente única de verdad)
-- El backend las invoca; también sirven para políticas RLS.
-- =====================================================================

-- ¿El usuario puede ejecutar <accion> sobre <modulo>?
CREATE OR REPLACE FUNCTION fn_tiene_permiso(p_usuario BIGINT, p_modulo VARCHAR, p_accion VARCHAR)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
    SELECT COALESCE(bool_or(CASE upper(p_accion)
               WHEN 'VER'      THEN p.puede_ver
               WHEN 'CREAR'    THEN p.puede_crear
               WHEN 'EDITAR'   THEN p.puede_editar
               WHEN 'ELIMINAR' THEN p.puede_eliminar
               ELSE FALSE END), FALSE)
    FROM usuarios u
    JOIN roles r                 ON r.id = u.rol_id AND r.activo
    JOIN permisos_rol_modulo p   ON p.rol_id = r.id
    JOIN modulos_menu m          ON m.id = p.modulo_id AND m.activo
    WHERE u.id = p_usuario AND u.activo AND m.codigo = p_modulo;
$$;

-- Menú autorizado del usuario (solo módulos con puede_ver), listo para el frontend.
CREATE OR REPLACE FUNCTION fn_menu_usuario(p_usuario BIGINT)
RETURNS TABLE (id SMALLINT, codigo VARCHAR, nombre VARCHAR, ruta VARCHAR, icono VARCHAR,
               padre_id SMALLINT, orden SMALLINT,
               puede_crear BOOLEAN, puede_editar BOOLEAN, puede_eliminar BOOLEAN)
LANGUAGE sql STABLE AS $$
    SELECT m.id, m.codigo, m.nombre, m.ruta, m.icono, m.padre_id, m.orden,
           p.puede_crear, p.puede_editar, p.puede_eliminar
    FROM usuarios u
    JOIN roles r               ON r.id = u.rol_id AND r.activo
    JOIN permisos_rol_modulo p ON p.rol_id = r.id AND p.puede_ver
    JOIN modulos_menu m        ON m.id = p.modulo_id AND m.activo
    WHERE u.id = p_usuario AND u.activo
    ORDER BY m.padre_id NULLS FIRST, m.orden;
$$;

-- Pacientes visibles según el alcance del rol.
CREATE OR REPLACE FUNCTION fn_pacientes_visibles(p_usuario BIGINT)
RETURNS TABLE (paciente_id BIGINT) LANGUAGE sql STABLE AS $$
    SELECT pa.id
    FROM usuarios u
    JOIN roles r          ON r.id = u.rol_id
    JOIN alcances_datos a ON a.id = r.alcance_datos_id
    JOIN pacientes pa     ON a.codigo = 'GLOBAL'
                          OR pa.institucion_id = u.institucion_id
    WHERE u.id = p_usuario AND u.activo
      AND (
            a.codigo IN ('GLOBAL', 'INSTITUCION')
         OR EXISTS (SELECT 1 FROM paciente_terapeutas pt
                    WHERE pt.paciente_id = pa.id AND pt.terapeuta_id = u.id)
         OR pa.registrado_por = u.id
      );
$$;

-- Sesiones visibles: alcance PROPIO ve solo las que atendió, más las de
-- pacientes con una solicitud APROBADA y vigente.
CREATE OR REPLACE FUNCTION fn_sesiones_visibles(p_usuario BIGINT)
RETURNS TABLE (sesion_id BIGINT) LANGUAGE sql STABLE AS $$
    SELECT s.id
    FROM usuarios u
    JOIN roles r          ON r.id = u.rol_id
    JOIN alcances_datos a ON a.id = r.alcance_datos_id
    JOIN sesiones s       ON TRUE
    JOIN citas c          ON c.id = s.cita_id
    JOIN pacientes pa     ON pa.id = c.paciente_id
    WHERE u.id = p_usuario AND u.activo
      AND (
            a.codigo = 'GLOBAL'
         OR (a.codigo = 'INSTITUCION' AND pa.institucion_id = u.institucion_id)
         OR (a.codigo = 'PROPIO' AND c.terapeuta_id = u.id)
         OR (a.codigo = 'PROPIO' AND EXISTS (
                SELECT 1
                FROM solicitudes_acceso sa
                JOIN estados_solicitud es ON es.id = sa.estado_solicitud_id
                WHERE sa.solicitante_id = u.id
                  AND sa.paciente_id    = pa.id
                  AND es.codigo         = 'APROBADA'
                  AND (sa.vence_en IS NULL OR sa.vence_en > now())))
      );
$$;

-- Vista de agenda (lectura frecuente del calendario).
CREATE OR REPLACE VIEW v_agenda AS
SELECT c.id              AS cita_id,
       c.inicia_en, c.termina_en,
       c.terapeuta_id,
       ut.nombres || ' ' || ut.apellidos AS terapeuta,
       c.paciente_id,
       p.nombres  || ' ' || p.apellidos  AS paciente,
       tt.nombre  AS tipo_terapia, tt.color_hex AS color_terapia,
       ec.codigo  AS estado, ec.color_hex AS color_estado,
       (s.id IS NOT NULL)                               AS tiene_sesion,
       (s.id IS NOT NULL AND ns.firmada_en IS NULL)     AS nota_pendiente
FROM citas c
JOIN usuarios ut      ON ut.id = c.terapeuta_id
JOIN pacientes p      ON p.id  = c.paciente_id
JOIN tipos_terapia tt ON tt.id = c.tipo_terapia_id
JOIN estados_cita ec  ON ec.id = c.estado_cita_id
LEFT JOIN sesiones s      ON s.cita_id = c.id
LEFT JOIN notas_sesion ns ON ns.sesion_id = s.id;

-- =====================================================================
-- 8. DATOS SEMILLA
-- =====================================================================

INSERT INTO alcances_datos (codigo, descripcion) VALUES
 ('PROPIO',      'Solo sus pacientes asignados y las sesiones que atendió'),
 ('INSTITUCION', 'Todos los registros de su institución'),
 ('GLOBAL',      'Todos los registros de todas las instituciones');

INSERT INTO estados_solicitud (codigo) VALUES
 ('PENDIENTE'), ('APROBADA'), ('RECHAZADA'), ('REVOCADA');

INSERT INTO estados_cita (codigo, nombre, color_hex, es_final, ocupa_agenda) VALUES
 ('PROGRAMADA', 'Programada', '#5B8DB8', FALSE, TRUE),
 ('CONFIRMADA', 'Confirmada', '#3F8F7A', FALSE, TRUE),
 ('EN_CURSO',   'En curso',   '#C9A227', FALSE, TRUE),
 ('COMPLETADA', 'Completada', '#6B9E78', TRUE,  TRUE),
 ('CANCELADA',  'Cancelada',  '#9AA5B1', TRUE,  FALSE),
 ('NO_ASISTIO', 'No asistió', '#C26D5C', TRUE,  FALSE);

INSERT INTO tipos_terapia (nombre, duracion_minutos, color_hex) VALUES
 ('Terapia sensorial con NeuroRobi', 45, '#7FA7C9'),
 ('Psicología clínica',              60, '#8FB9A8'),
 ('Fisioterapia',                    45, '#A8C3A0'),
 ('Educación especial',              60, '#B7A9D6');

INSERT INTO especialidades (nombre) VALUES
 ('Psicología clínica'), ('Fisioterapia'), ('Educación especial'), ('Terapia ocupacional');

INSERT INTO tipos_reporte (codigo, nombre) VALUES
 ('PROGRESO',               'Reporte de progreso'),
 ('RESUMEN_SESION',         'Resumen de sesión'),
 ('CERTIFICADO_ASISTENCIA', 'Certificado de asistencia');

INSERT INTO formatos_exportacion (codigo, mime) VALUES
 ('PDF',  'application/pdf'),
 ('XLSX', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

INSERT INTO parentescos (nombre) VALUES ('Madre'), ('Padre'), ('Tutor legal'), ('Otro');

INSERT INTO roles (nombre, descripcion, alcance_datos_id, es_sistema) VALUES
 ('Super Admin',   'Visibilidad global y configuración del sistema',
     (SELECT id FROM alcances_datos WHERE codigo = 'GLOBAL'), TRUE),
 ('Administrador', 'Gestiona su institución y aprueba solicitudes de acceso',
     (SELECT id FROM alcances_datos WHERE codigo = 'INSTITUCION'), TRUE),
 ('Terapeuta',     'Atiende a sus pacientes y gestiona sus propias sesiones',
     (SELECT id FROM alcances_datos WHERE codigo = 'PROPIO'), TRUE),
 ('Recepcionista', 'Agenda citas y registra pacientes; sin acceso clínico',
     (SELECT id FROM alcances_datos WHERE codigo = 'INSTITUCION'), FALSE);

-- Menú: agrupadores primero, luego pantallas.
INSERT INTO modulos_menu (codigo, nombre, ruta, icono, orden) VALUES
 ('inicio',        'Inicio',          '/inicio',        'layout-dashboard', 1),
 ('agenda',        'Agenda',          '/agenda',        'calendar-days',    2),
 ('pacientes',     'Pacientes',       '/pacientes',     'users',            3),
 ('clinico',       'Clínico',         NULL,             'stethoscope',      4),
 ('reportes',      'Reportes',        '/reportes',      'file-bar-chart',   5),
 ('administracion','Administración',  NULL,             'shield',           6);

INSERT INTO modulos_menu (codigo, nombre, ruta, icono, padre_id, orden) VALUES
 ('sesiones',        'Sesiones en vivo',       '/clinico/sesiones',     'activity',     (SELECT id FROM modulos_menu WHERE codigo='clinico'), 1),
 ('notas_clinicas',  'Notas de evolución',     '/clinico/notas',        'notebook-pen', (SELECT id FROM modulos_menu WHERE codigo='clinico'), 2),
 ('solicitudes',     'Solicitudes de acceso',  '/clinico/solicitudes',  'key-round',    (SELECT id FROM modulos_menu WHERE codigo='clinico'), 3),
 ('usuarios',        'Usuarios',               '/admin/usuarios',       'user-cog',     (SELECT id FROM modulos_menu WHERE codigo='administracion'), 1),
 ('roles',           'Roles y permisos',       '/admin/roles',          'lock-keyhole', (SELECT id FROM modulos_menu WHERE codigo='administracion'), 2),
 ('dispositivos',    'Dispositivos NeuroRobi', '/admin/dispositivos',   'cpu',          (SELECT id FROM modulos_menu WHERE codigo='administracion'), 3),
 ('auditoria',       'Auditoría',              '/admin/auditoria',      'scroll-text',  (SELECT id FROM modulos_menu WHERE codigo='administracion'), 4),
 ('catalogos',       'Catálogos',              '/admin/catalogos',      'list',         (SELECT id FROM modulos_menu WHERE codigo='administracion'), 5);

-- Matriz de permisos (V=ver C=crear E=editar D=eliminar).
WITH matriz (rol, modulo, v, c, e, d) AS (VALUES
 -- Super Admin: todo
 ('Super Admin','inicio',TRUE,FALSE,FALSE,FALSE), ('Super Admin','agenda',TRUE,TRUE,TRUE,TRUE),
 ('Super Admin','pacientes',TRUE,TRUE,TRUE,TRUE), ('Super Admin','clinico',TRUE,FALSE,FALSE,FALSE),
 ('Super Admin','sesiones',TRUE,TRUE,TRUE,TRUE), ('Super Admin','notas_clinicas',TRUE,TRUE,TRUE,TRUE),
 ('Super Admin','solicitudes',TRUE,TRUE,TRUE,TRUE), ('Super Admin','reportes',TRUE,TRUE,TRUE,TRUE),
 ('Super Admin','administracion',TRUE,FALSE,FALSE,FALSE), ('Super Admin','usuarios',TRUE,TRUE,TRUE,TRUE),
 ('Super Admin','roles',TRUE,TRUE,TRUE,TRUE), ('Super Admin','dispositivos',TRUE,TRUE,TRUE,TRUE),
 ('Super Admin','auditoria',TRUE,FALSE,FALSE,FALSE), ('Super Admin','catalogos',TRUE,TRUE,TRUE,TRUE),
 -- Administrador de institución
 ('Administrador','inicio',TRUE,FALSE,FALSE,FALSE), ('Administrador','agenda',TRUE,TRUE,TRUE,TRUE),
 ('Administrador','pacientes',TRUE,TRUE,TRUE,TRUE), ('Administrador','clinico',TRUE,FALSE,FALSE,FALSE),
 ('Administrador','sesiones',TRUE,FALSE,FALSE,TRUE), ('Administrador','notas_clinicas',TRUE,FALSE,FALSE,FALSE),
 ('Administrador','solicitudes',TRUE,FALSE,TRUE,FALSE), ('Administrador','reportes',TRUE,TRUE,FALSE,FALSE),
 ('Administrador','administracion',TRUE,FALSE,FALSE,FALSE), ('Administrador','usuarios',TRUE,TRUE,TRUE,FALSE),
 ('Administrador','dispositivos',TRUE,TRUE,TRUE,FALSE), ('Administrador','auditoria',TRUE,FALSE,FALSE,FALSE),
 -- Terapeuta: lo suyo; crea solicitudes, no las aprueba
 ('Terapeuta','inicio',TRUE,FALSE,FALSE,FALSE), ('Terapeuta','agenda',TRUE,TRUE,TRUE,FALSE),
 ('Terapeuta','pacientes',TRUE,TRUE,TRUE,FALSE), ('Terapeuta','clinico',TRUE,FALSE,FALSE,FALSE),
 ('Terapeuta','sesiones',TRUE,TRUE,TRUE,FALSE), ('Terapeuta','notas_clinicas',TRUE,TRUE,TRUE,FALSE),
 ('Terapeuta','solicitudes',TRUE,TRUE,FALSE,FALSE), ('Terapeuta','reportes',TRUE,TRUE,FALSE,FALSE),
 -- Recepcionista: agenda y ficha administrativa, nada clínico
 ('Recepcionista','inicio',TRUE,FALSE,FALSE,FALSE), ('Recepcionista','agenda',TRUE,TRUE,TRUE,FALSE),
 ('Recepcionista','pacientes',TRUE,TRUE,TRUE,FALSE)
)
INSERT INTO permisos_rol_modulo (rol_id, modulo_id, puede_ver, puede_crear, puede_editar, puede_eliminar)
SELECT r.id, m.id, x.v, x.c, x.e, x.d
FROM matriz x
JOIN roles r        ON r.nombre = x.rol
JOIN modulos_menu m ON m.codigo = x.modulo;

COMMIT;
