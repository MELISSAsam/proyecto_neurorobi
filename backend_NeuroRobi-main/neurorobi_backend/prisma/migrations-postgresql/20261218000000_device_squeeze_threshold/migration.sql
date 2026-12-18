-- Umbral del sensor de apretón configurable por oso.
ALTER TABLE "NeuroDevice" ADD COLUMN "squeezeThreshold" INTEGER NOT NULL DEFAULT 600;
