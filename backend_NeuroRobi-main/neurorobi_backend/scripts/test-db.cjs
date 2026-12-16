// Crea una base PostgreSQL temporal para las pruebas y la elimina al terminar.
// Neon expone dos hosts: el pooled (con "-pooler") para la app y el directo para migraciones y administración.
require('dotenv').config();
const crypto = require('node:crypto');
const { Client } = require('pg');

function withDatabase(url, name) {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

function directOf(url) {
  const u = new URL(url);
  u.hostname = u.hostname.replace(/-pooler(?=\.)/, '');
  return u.toString();
}

async function adminQuery(directBase, sql) {
  const client = new Client({ connectionString: directBase });
  await client.connect();
  try { return await client.query(sql); } finally { await client.end(); }
}

async function createTestDatabase(baseUrl = process.env.DATABASE_URL) {
  if (!/^postgres(ql)?:\/\//i.test(baseUrl || '')) throw new Error('DATABASE_URL debe ser una URL PostgreSQL para las pruebas.');
  const name = `neurorobi_test_${crypto.randomBytes(6).toString('hex')}`;
  const directBase = directOf(baseUrl);
  await adminQuery(directBase, `CREATE DATABASE "${name}"`);
  return {
    name,
    url: withDatabase(baseUrl, name),
    directUrl: withDatabase(directBase, name),
    async query(sql, params = []) {
      const client = new Client({ connectionString: withDatabase(directBase, name) });
      await client.connect();
      try { return (await client.query(sql, params)).rows; } finally { await client.end(); }
    },
    async drop() {
      await adminQuery(directBase, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    },
  };
}

module.exports = { createTestDatabase };
