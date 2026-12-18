// Crea una base PostgreSQL temporal para las pruebas y la elimina al terminar.
// Usa el servidor de DATABASE_URL (PostgreSQL local o de Railway); el usuario debe poder crear bases.
require('dotenv').config();
const crypto = require('node:crypto');
const { Client } = require('pg');

function withDatabase(url, name) {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

async function adminQuery(baseUrl, sql) {
  const client = new Client({ connectionString: withDatabase(baseUrl, 'postgres') });
  await client.connect();
  try { return await client.query(sql); } finally { await client.end(); }
}

async function createTestDatabase(baseUrl = process.env.DATABASE_URL) {
  if (!/^postgres(ql)?:\/\//i.test(baseUrl || '')) throw new Error('DATABASE_URL debe ser una URL PostgreSQL para las pruebas.');
  const name = `neurorobi_test_${crypto.randomBytes(6).toString('hex')}`;
  await adminQuery(baseUrl, `CREATE DATABASE "${name}"`);
  const url = withDatabase(baseUrl, name);
  return {
    name,
    url,
    async query(sql, params = []) {
      const client = new Client({ connectionString: url });
      await client.connect();
      try { return (await client.query(sql, params)).rows; } finally { await client.end(); }
    },
    async drop() {
      await adminQuery(baseUrl, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    },
  };
}

module.exports = { createTestDatabase };
