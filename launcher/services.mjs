import { once } from 'node:events';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Named pipes need no PID files and Windows releases them if a terminal closes.
export async function tryLock(name) {
  const pipe = process.platform === 'win32'
    ? String.raw`\\.\pipe\sporty-${name}`
    : path.join(os.tmpdir(), `sporty-${name}.sock`);
  const lock = net.createServer(socket => socket.destroy());
  try {
    lock.listen(pipe);
    await once(lock, 'listening');
  } catch (error) {
    if (error.code === 'EADDRINUSE') return null;
    throw error;
  }
  const release = () => {
    process.off('exit', release);
    lock.close();
  };
  process.once('exit', release);
  return release;
}

// Serialize discovery and builds so the first command owns the whole backend.
export async function acquireStartupLock() {
  const deadline = Date.now() + 10 * 60_000;
  let waiting = false;
  while (Date.now() < deadline) {
    const release = await tryLock('launcher-5000');
    if (release) return release;
    if (!waiting) console.log('[SPORTY] Một lệnh khác đang khởi động dịch vụ, đang chờ...');
    waiting = true;
    await delay(500);
  }
  throw new Error('Quá thời gian chờ lệnh SPORTY đang khởi động.');
}

// The gateway and AI service publish their names at /. Nest exposes OpenAPI
// at /api/docs-json. A listening port alone could belong to a different app.
const probes = new Map([
  [5000, ['/', body => body.service === 'SPORTY API Gateway' && body.status === 'online']],
  [5001, ['/api/docs-json', body => body.info?.title === 'SPORTY - Identity & Catalog Microservice']],
  [5002, ['/api/docs-json', body => body.info?.title === 'SPORTY - Booking Microservice']],
  [5003, ['/api/docs-json', body => body.info?.title === 'SPORTY - Payment Microservice']],
  [5004, ['/', body => body.service === 'SPORTY AI Microservice' && body.status === 'online']],
  [5173, ['/', body => /<title>Sporty Booking\b/i.test(body)]],
]);

export async function isSportyService(port) {
  const [route, matches] = probes.get(port);
  try {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      signal: AbortSignal.timeout(3000), redirect: 'error',
    });
    return response.ok && matches(port === 5173 ? await response.text() : await response.json());
  } catch {
    return false;
  }
}

export async function canReadFields() {
  try {
    const response = await fetch('http://127.0.0.1:5000/api/fields', {
      signal: AbortSignal.timeout(5000), redirect: 'error',
    });
    const body = await response.json();
    return response.ok && body.success === true && Array.isArray(body.data);
  } catch {
    return false;
  }
}

export function targetPorts(includeFrontend) {
  const ports = [5000, 5001, 5002, 5003, 5004];
  if (includeFrontend) ports.push(5173);
  return ports;
}

export async function planServices(ports, isListening, reserve = tryLock) {
  const running = new Set();
  await Promise.all(ports.map(async port => {
    if (!await isListening(port)) return;
    if (!await isSportyService(port)) {
      throw new Error(`Cổng ${port} đang bận và chưa xác nhận được dịch vụ SPORTY. Hãy kiểm tra tiến trình trên cổng này rồi chạy lại.`);
    }
    running.add(port);
  }));
  // A service may have no HTTP listener while loading an AI model or restarting.
  // Only the launcher holding its reservation may start that service.
  const reservations = new Map();
  for (const port of ports) {
    if (running.has(port)) continue;
    const release = await reserve(`service-${port}`);
    if (release) reservations.set(port, release);
    else running.add(port);
  }
  return { running, reservations };
}
