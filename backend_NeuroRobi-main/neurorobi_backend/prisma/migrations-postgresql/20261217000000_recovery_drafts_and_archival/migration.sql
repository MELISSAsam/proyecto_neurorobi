-- Password recovery, resumable clinical sessions and reversible archival.

CREATE TABLE "PasswordResetToken" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "specialistId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PasswordResetToken_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PasswordResetToken_specialistId_fkey" FOREIGN KEY ("specialistId") REFERENCES "Specialist"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PasswordResetToken_tokenHash_key" ON "PasswordResetToken"("tokenHash");
CREATE INDEX "PasswordResetToken_specialistId_createdAt_idx" ON "PasswordResetToken"("specialistId", "createdAt");
CREATE INDEX "PasswordResetToken_expiresAt_idx" ON "PasswordResetToken"("expiresAt");

ALTER TABLE "Patient" ADD COLUMN "archivedAt" TIMESTAMP(3);
CREATE INDEX "Patient_institutionId_archivedAt_registeredAt_idx" ON "Patient"("institutionId", "archivedAt", "registeredAt");

ALTER TABLE "ClinicalSession" ALTER COLUMN "durationSeconds" SET DEFAULT 0;
ALTER TABLE "ClinicalSession" ADD COLUMN "completedAt" TIMESTAMP(3);
ALTER TABLE "ClinicalSession" ADD COLUMN "archivedAt" TIMESTAMP(3);
UPDATE "ClinicalSession" SET "completedAt" = "date" WHERE "completedAt" IS NULL;
CREATE INDEX "ClinicalSession_specialistId_completedAt_idx" ON "ClinicalSession"("specialistId", "completedAt");
CREATE INDEX "ClinicalSession_patientId_archivedAt_idx" ON "ClinicalSession"("patientId", "archivedAt");

ALTER TABLE "NeuroDevice" ADD COLUMN "leaseSessionId" TEXT;
ALTER TABLE "NeuroDevice" ADD CONSTRAINT "NeuroDevice_leaseSessionId_fkey" FOREIGN KEY ("leaseSessionId") REFERENCES "ClinicalSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;
