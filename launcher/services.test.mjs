import assert from 'node:assert/strict';
import test from 'node:test';
import { canReadFields, planServices, targetPorts, tryLock } from './services.mjs';

const backend = [5000, 5001, 5002, 5003, 5004];

for (const webFirst of [true, false]) {
  test(webFirst ? 'web then Android' : 'Android then web', async t => {
    // Neither launcher can rely on HTTP while the first one is still starting.
    const reserve = async name => {
      const release = await tryLock(`test-${process.pid}-${name}`);
      if (release) t.after(release);
      return release;
    };
    const first = await planServices(targetPorts(webFirst), () => false, reserve);
    const second = await planServices(targetPorts(!webFirst), () => false, reserve);
    assert.deepEqual([...first.reservations.keys()], webFirst ? [...backend, 5173] : backend);
    assert.deepEqual([...second.running], backend);
    assert.deepEqual([...second.reservations.keys()], webFirst ? [] : [5173]);
  });
}

test('reuse a running gateway and a loading AI service, start only missing services', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'http://127.0.0.1:5000/');
    return Response.json({ service: 'SPORTY API Gateway', status: 'online' });
  });
  const result = await planServices(backend, port => port === 5000,
    name => name === 'service-5004' ? null : () => {});
  assert.deepEqual([...result.running], [5000, 5004]);
  assert.deepEqual([...result.reservations.keys()], [5001, 5002, 5003]);
});

test('an unrelated listener blocks startup before reserving any service', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ service: 'Other' }));
  await assert.rejects(planServices(backend, port => port === 5002, () => assert.fail()), /5002/);
});

test('gateway readiness requires a successful field list, even if it is empty', async t => {
  let body = { success: false, data: [] };
  t.mock.method(globalThis, 'fetch', async () => Response.json(body));
  assert.equal(await canReadFields(), false);
  body = { success: true, data: [] };
  assert.equal(await canReadFields(), true);
})
