-- Normalización a Tercera Forma Normal (3FN) conservando los datos existentes.
-- Cada columna redundante se elimina SOLO después de trasladar su información.

-- 1. Catálogo de diagnósticos: Patient.diagnosis (texto repetido) -> Diagnosis
CREATE TABLE "Diagnosis" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    CONSTRAINT "Diagnosis_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Diagnosis_name_key" ON "Diagnosis"("name");

INSERT INTO "Diagnosis" ("name")
SELECT DISTINCT COALESCE(NULLIF(btrim("diagnosis"), ''), 'Sin diagnóstico registrado')
FROM "Patient";

ALTER TABLE "Patient" ADD COLUMN "diagnosisId" INTEGER;
UPDATE "Patient" p
SET "diagnosisId" = d."id"
FROM "Diagnosis" d
WHERE d."name" = COALESCE(NULLIF(btrim(p."diagnosis"), ''), 'Sin diagnóstico registrado');
ALTER TABLE "Patient" ALTER COLUMN "diagnosisId" SET NOT NULL;
ALTER TABLE "Patient" DROP COLUMN "diagnosis";
CREATE INDEX "Patient_diagnosisId_idx" ON "Patient"("diagnosisId");
ALTER TABLE "Patient" ADD CONSTRAINT "Patient_diagnosisId_fkey" FOREIGN KEY ("diagnosisId") REFERENCES "Diagnosis"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 2. Patient.age (dato derivado que envejece) -> Patient.birthDate.
--    Para los registros existentes se estima a partir de la edad que tenían
--    al registrarse; conviene corregirla con la fecha real desde la ficha.
ALTER TABLE "Patient" ADD COLUMN "birthDate" DATE;
UPDATE "Patient" SET "birthDate" = ("registeredAt" - make_interval(years => GREATEST("age", 0)))::date;
ALTER TABLE "Patient" ALTER COLUMN "birthDate" SET NOT NULL;
ALTER TABLE "Patient" DROP COLUMN "age";

-- 3. ClinicalSession.patientName dependía de patientId (dependencia transitiva).
ALTER TABLE "ClinicalSession" DROP COLUMN "patientName";

-- 4. SensorReading: las columnas copiaban datos del documento de la lectura y
--    deviceType dependía de la sesión. Se fusiona todo en payload (JSONB).
ALTER TABLE "SensorReading" ALTER COLUMN "payload" TYPE JSONB USING (
    jsonb_build_object(
        'hugForce',  "hugForce",
        'rotationX', "rotationX",
        'rotationY', "rotationY",
        'rotationZ', "rotationZ",
        'heartRate', "heartRate"
    ) || COALESCE(NULLIF(btrim("payload"), '')::jsonb, '{}'::jsonb)
);
ALTER TABLE "SensorReading" ALTER COLUMN "payload" SET NOT NULL;
ALTER TABLE "SensorReading"
    DROP COLUMN "deviceType",
    DROP COLUMN "heartRate",
    DROP COLUMN "hugForce",
    DROP COLUMN "rotationX",
    DROP COLUMN "rotationY",
    DROP COLUMN "rotationZ";

-- 5. SpikesLogItem.deviceType dependía de la sesión.
ALTER TABLE "SpikesLogItem" DROP COLUMN "deviceType";

-- 6. Llaves foráneas que faltaban (se limpian antes referencias huérfanas).
UPDATE "TelemetryPacket" t SET "patientId" = NULL
WHERE t."patientId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Patient" p WHERE p."id" = t."patientId");
ALTER TABLE "TelemetryPacket" ADD CONSTRAINT "TelemetryPacket_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

UPDATE "NeuroDevice" d SET "leasePatientId" = NULL
WHERE d."leasePatientId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Patient" p WHERE p."id" = d."leasePatientId");
UPDATE "NeuroDevice" d SET "leaseOwnerId" = NULL
WHERE d."leaseOwnerId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Specialist" s WHERE s."id" = d."leaseOwnerId");
ALTER TABLE "NeuroDevice" ADD CONSTRAINT "NeuroDevice_leasePatientId_fkey" FOREIGN KEY ("leasePatientId") REFERENCES "Patient"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "NeuroDevice" ADD CONSTRAINT "NeuroDevice_leaseOwnerId_fkey" FOREIGN KEY ("leaseOwnerId") REFERENCES "Specialist"("id") ON DELETE SET NULL ON UPDATE CASCADE;
