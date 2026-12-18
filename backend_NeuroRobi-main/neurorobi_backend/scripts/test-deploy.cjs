// Production smoke test with an isolated database and dedicated ports.
const assert = require('node:assert/strict');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createTestDatabase } = require('./test-db.cjs');
const root = path.resolve(__dirname, '..');
const data = mkdtempSync(path.join(tmpdir(), 'neurorobi-deploy-'));
const env = { ...process.env, NODE_ENV: 'production', SEED_DEMO_DATA: 'false',
  DATABASE_URL: '',
  UPLOADS_DIR: path.join(data, 'uploads'), JWT_SECRET: 'isolated-test-secret-with-at-least-32-characters',
  INITIAL_ADMIN_EMAIL: 'deploy@example.test', INITIAL_ADMIN_PASSWORD: 'isolated-password-123',
  MULTI_USER_ENABLED: 'false', SUPERADMIN_EMAIL:'', SUPERADMIN_PASSWORD:'', LEGACY_DEVICE_ID:'oso-principal', SINGLE_USER_USERNAME: 'melissa', SINGLE_USER_PASSWORD: 'isolated-test-password',
  TELEMETRY_API_KEY: 'isolated-device-key', THERAPY_LEASE_MS: '5000', PORT: '43101', REGISTRY_PORT: '43100',
  AUTH_PORT: '43102', PATIENT_PORT: '43103', SESSION_PORT: '43104', TELEMETRY_PORT: '43105',
  REGISTRY_URL: 'http://127.0.0.1:43100', SERVICE_HOSTNAME: '127.0.0.1',
  AUTH_SERVICE_URL: 'http://127.0.0.1:43102', PATIENT_SERVICE_URL: 'http://127.0.0.1:43103',
  SESSION_SERVICE_URL: 'http://127.0.0.1:43104', TELEMETRY_SERVICE_URL: 'http://127.0.0.1:43105' };
const children = [];
let testDb = null;
let logs = '';
const packetCount = async () => (await testDb.query('SELECT COUNT(*)::int AS total FROM "TelemetryPacket"'))[0].total;
const base = 'http://127.0.0.1:43101';
async function request(route, options = {}, status = 200) {
  const res = await fetch(base + route, { ...options, signal: AbortSignal.timeout(12000) });
  const body = await res.json();
  assert.equal(res.status, status, `${route}: ${JSON.stringify(body)}`);
  return body;
}
async function main() {
  testDb = await createTestDatabase();
  env.DATABASE_URL = testDb.url;
  for (const script of ['migrate.cjs', 'bootstrap-admin.cjs', 'bootstrap-admin.cjs']) {
    const result = spawnSync(process.execPath, [path.join('scripts', script)], { cwd: root, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
  for (const service of ['service-registry', 'auth-service', 'patient-service', 'session-service', 'telemetry-service', 'api-gateway']) {
    const child = spawn(process.execPath, [`dist/services/${service}/index.js`], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => { logs += chunk; });
    child.stderr.on('data', chunk => { logs += chunk; });
    children.push(child);
  }
  let ready = false;
  for (let n = 0; n < 60; n++) {
    try { await request('/health'); ready = true; break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.ok(ready, 'Services did not become ready');
  await request('/api/patients', {}, 401);
  await request('/api/telemetry', { method: 'POST' }, 401);
  let login = await request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.SINGLE_USER_USERNAME, password: env.SINGLE_USER_PASSWORD }) });
  await request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.INITIAL_ADMIN_EMAIL, password: env.INITIAL_ADMIN_PASSWORD }) }, 401);
  await request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.SINGLE_USER_USERNAME, password: 'wrong-password' }) }, 401);
  await request(`/api/admin/users/${login.user.id}`,{method:'PATCH',headers:{Authorization:`Bearer ${login.token}`,'Content-Type':'application/json'},body:JSON.stringify({clinicalRead:true})});
  login=await request('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:env.SINGLE_USER_USERNAME,password:env.SINGLE_USER_PASSWORD})});
  const headers = { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' };
  const staffToken = require('jsonwebtoken').sign({ id: login.user.id, email: env.SINGLE_USER_USERNAME, role: 'FISIOTERAPIA',version:require('jsonwebtoken').decode(login.token).version }, env.JWT_SECRET);
  for (const route of ['/api/auth/register', '/api/AUTH/REGISTER']) {
    await request(route, { method: 'POST', headers: { Authorization: `Bearer ${staffToken}` } }, 403);
  }
  assert.deepEqual(await request('/api/patients', { headers }), []);
  await request(`/api/auth/profile/${login.user.id}`, { method: 'PUT', headers, body: JSON.stringify({ name: 'Smoke Admin' }) });
  const profile = new FormData();
  profile.set('name', 'Multipart Admin');
  profile.set('profileImage', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1cAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' }), 'test.png');
  const updated = await request(`/api/auth/profile/${login.user.id}`, { method: 'PUT', headers: { Authorization: headers.Authorization }, body: profile });
  assert.equal((await fetch(base + updated.profileImageUrl)).status,404);assert.ok((await fetch(base + '/api/media/' + updated.profileImageUrl.split('/').pop(),{headers:{Authorization:headers.Authorization}})).ok);
  await request('/api/auth/profile/other-user', { method: 'PUT', headers, body: '{}' }, 403);
  const patient = await request('/api/patients', { method: 'POST', headers, body: JSON.stringify({ name: 'Smoke Patient', birthDate: '2018-03-10', diagnosis: 'TEA', initialObservation: 'Test' }) }, 201);
  assert.ok(patient.id);
  const session = await request('/api/sessions', { method: 'POST', headers, body: JSON.stringify({
    patientId: patient.id, specialistId: login.user.id, durationSeconds: 60, metrics: {}, notes: 'Smoke session', sensorHistory: [{ timestamp: '12:00:00', flexIzq: 750, apreton: true, switchIzq: true, switchDer: false, mpu: true, accX: 0.1, accY: 0.2, accZ: 1, giroX: 3, giroY: 0, giroZ: 0, movimiento: 1 }]
  }) }, 201);
  assert.equal((await request(`/api/sessions/${session.id}`, { headers })).notes, 'Smoke session');
  assert.equal(session.specialistName, 'Multipart Admin');
  await request('/api/sessions/' + session.id + '/notes', { method: 'PATCH', headers, body: JSON.stringify({ notes: 'Observacion profesional guardada' }) });
  assert.equal((await request('/api/sessions/' + session.id, { headers })).notes, 'Observacion profesional guardada');
  await request('/api/sessions/' + session.id + '/notes', { method: 'PATCH', headers, body: JSON.stringify({ notes: 'Smoke session' }) });
  assert.equal(session.sensorHistory[0].flexIzq, 750);
  assert.equal(session.sensorHistory[0].switchIzq, true);
  await request('/api/stats', { headers });
  await request('/api/stats', { headers: { ...headers, Origin: 'https://proyecto-neurorobi-l9b7ucvwf-melissa-chuquis-projects.vercel.app' } }, 403);
  const deviceHeaders = { 'Content-Type': 'application/json', 'x-device-key': env.TELEMETRY_API_KEY };
  const standby = await request('/api/telemetry', { method: 'POST', headers: deviceHeaders, body: JSON.stringify({ deviceType: 'oso', heartbeat: true }) });
  assert.equal(standby.therapyActive, false); assert.equal(standby.stored, false);
  const countBefore = await packetCount();
  const ignored = await request('/api/telemetry', { method: 'POST', headers: deviceHeaders, body: JSON.stringify({ flexIzq: 900, apreton: true }) });
  assert.equal(ignored.stored, false);
  assert.equal(await packetCount(), countBefore);
  const controllerId = 'smoke-controller-123';
  const started = await request('/api/telemetry/control', { method: 'POST', headers, body: JSON.stringify({ action: 'start', patientId: patient.id, controllerId }) });
  assert.equal(started.therapyActive, true);
  await request('/api/telemetry/control', { method: 'POST', headers, body: JSON.stringify({ action: 'start', patientId: patient.id, controllerId: 'another-controller' }) }, 409);
  await request('/api/telemetry/control', { method: 'POST', headers, body: JSON.stringify({ action: 'stop', controllerId: 'another-controller' }) }, 409);
  await request('/api/telemetry', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-device-key': env.TELEMETRY_API_KEY }, body: JSON.stringify({ deviceType: 'oso', flexIzq: 750, apreton: true, switchIzq: true, switchDer: false, mpu: true, giroX: 3, giroY: 0, giroZ: 0, movimiento: 1 }) });
  // Durante la terapia las lecturas se guardan en el borrador de la sesion, no como paquetes sueltos.
  assert.ok(started.sessionId);
  const [stored] = await testDb.query('SELECT payload FROM "SensorReading" WHERE "sessionId" = $1', [started.sessionId]);
  assert.equal(stored.payload.flexIzq, 750);
  assert.equal(stored.payload.mpu, true);
  assert.ok(Number.isFinite(Date.parse(stored.payload.receivedAt)));
  assert.equal(stored.payload.hugForce, 100);
  assert.equal(stored.payload.flexDer, undefined);
  assert.equal(stored.payload.nivelDer, undefined);
  // Lote del firmware nuevo: la hora sale del reloj del oso y el apretón usa el umbral de ese oso.
  await testDb.query('UPDATE "NeuroDevice" SET "squeezeThreshold" = 800');
  const batchReply = await request('/api/telemetry', { method: 'POST', headers: deviceHeaders, body: JSON.stringify({ deviceType: 'oso', readings: [0, 1, 2].map(i => ({ seq: i + 1, ms: 5000 + i * 100, flexIzq: i === 1 ? 900 : 750, apreton: true, switchIzq: false, switchDer: false, mpu: true, movimiento: 0 })) }) });
  assert.equal(batchReply.received, 3);
  assert.equal(batchReply.squeezeThreshold, 800);
  const batchRows = await testDb.query(`SELECT payload FROM "SensorReading" WHERE "sessionId" = $1 AND payload ? 'seq' ORDER BY (payload->>'seq')::int`, [started.sessionId]);
  assert.deepEqual(batchRows.map(r => r.payload.apreton), [false, true, false]);
  assert.equal(Date.parse(batchRows[2].payload.receivedAt) - Date.parse(batchRows[0].payload.receivedAt), 200);
  await request('/api/telemetry', { method: 'POST', headers: deviceHeaders, body: JSON.stringify({ readings: [] }) }, 400);
  await testDb.query('UPDATE "NeuroDevice" SET "squeezeThreshold" = 600');
  await request('/api/telemetry/control', { method: 'POST', headers, body: JSON.stringify({ action: 'stop', controllerId }) });
  const stopped = await request('/api/telemetry', { method: 'POST', headers: deviceHeaders, body: JSON.stringify({ heartbeat: true }) });
  assert.equal(stopped.therapyActive, false);
  // Terapia interrumpida: el borrador se recupera y se cierra sin duplicar lecturas.
  const drafts = await request('/api/sessions/drafts', { headers });
  assert.ok(drafts.some(d => d.id === started.sessionId && d.readings === 4));
  assert.ok(!(await request('/api/sessions', { headers })).some(s => s.id === started.sessionId));
  const closeBody = JSON.stringify({ draftId: started.sessionId, patientId: patient.id, durationSeconds: 5, notes: 'Borrador cerrado', metrics: { bilateralSync: 250 } });
  const closed = await request('/api/sessions', { method: 'POST', headers, body: closeBody }, 201);
  assert.equal(closed.id, started.sessionId);
  assert.equal(closed.sensorHistory.length, 4);
  assert.equal(closed.metrics.maxHugForce, 100);
  assert.equal(closed.metrics.bilateralSync, 100);
  await request('/api/sessions', { method: 'POST', headers, body: closeBody }, 404);
  assert.ok((await request('/api/sessions', { headers })).some(s => s.id === started.sessionId));
  const second = await request('/api/telemetry/control', { method: 'POST', headers, body: JSON.stringify({ action: 'start', patientId: patient.id, controllerId }) });
  await new Promise(resolve => setTimeout(resolve, 5500));
  const expired = await request('/api/telemetry', { method: 'POST', headers: deviceHeaders, body: JSON.stringify({ heartbeat: true }) });
  assert.equal(expired.therapyActive, false);
  assert.equal(await packetCount(), countBefore);
  await request(`/api/sessions/${second.sessionId}/discard`, { method: 'POST', headers });
  assert.ok(!(await request('/api/sessions/drafts', { headers })).some(d => d.id === second.sessionId));
  const { io } = require(path.resolve(root, '../../fronted_NeuroRobi-main/neurorobi_fronted/node_modules/socket.io-client'));
  for (const transport of ['websocket', 'polling']) {
    await new Promise((resolve, reject) => {
      const socket = io(base, { transports: [transport], auth: { token: login.token }, reconnection: false });
      const timer = setTimeout(() => { socket.close(); reject(new Error(`Socket timeout: ${transport}`)); }, 10000);
      socket.on('connect', () => { clearTimeout(timer); socket.close(); resolve(); });
      socket.on('connect_error', err => { clearTimeout(timer); socket.close(); reject(err); });
    });
  }
  await new Promise((resolve, reject) => {
    const socket = io(base, { transports: ['websocket'], reconnection: false });
    const timer = setTimeout(() => { socket.close(); reject(new Error('Unauthenticated socket timeout')); }, 10000);
    socket.on('connect', () => { clearTimeout(timer); socket.close(); reject(new Error('Unauthenticated socket accepted')); });
    socket.on('connect_error', err => { clearTimeout(timer); socket.close(); assert.match(err.message, /Sesion invalida/); resolve(); });
  });
  // Restart the process that owns patient queries and verify persisted records.
  const patientProcess = children[2];
  await new Promise(resolve => { patientProcess.once('exit', resolve); patientProcess.kill(); });
  await request('/health', {}, 503);
  await request('/api/patients', { headers }, 502);
  const restarted = spawn(process.execPath, ['dist/services/patient-service/index.js'], { cwd: root, env, windowsHide: true, stdio: 'ignore' });
  children[2] = restarted;
  let recovered = false;
  for (let n = 0; n < 40; n++) {
    try { await request('/health'); recovered = true; break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(recovered);
  assert.equal((await request(`/api/patients/${patient.id}`, { headers })).id, patient.id);
  assert.equal((await request(`/api/sessions/${session.id}`, { headers })).notes, 'Smoke session');
  assert.equal((await fetch(base + updated.profileImageUrl)).status,404);assert.ok((await fetch(base + '/api/media/' + updated.profileImageUrl.split('/').pop(),{headers:{Authorization:headers.Authorization}})).ok);
  console.log('PASS: migrations, bootstrap, login, authorization, JSON/multipart profile, uploads, patients, session save/read, stats, device key, Socket.IO websocket/polling, rejected anonymous socket, readiness 503, proxy 502, restart persistence.');
  console.log(`Isolated test artifacts: ${data}`);
}
main().catch(err => { console.error(err, logs); process.exitCode = 1; }).finally(async () => {
  await Promise.all(children.map(child => new Promise(resolve => { child.once('exit', resolve); if (!child.kill()) resolve(); })));
  await testDb?.drop();
});
