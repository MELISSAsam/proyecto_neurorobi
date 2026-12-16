/// <reference types="node" />
import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations-postgresql",
  },
  datasource: {
    // Migraciones y CLI usan la conexión directa (sin pooler); la app usa DATABASE_URL (pooled).
    url: process.env["DATABASE_URL_UNPOOLED"] ?? process.env["DATABASE_URL"] ?? "postgresql://postgres:postgres@localhost:5432/neurorobi?schema=public",
  },
});
