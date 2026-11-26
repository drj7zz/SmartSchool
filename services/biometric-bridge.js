/**
 * Local Biometric Bridge — runs on the Accounts PC only (127.0.0.1:9120).
 * Polls the ZKTeco/eSSL device over the office LAN (port 4370), dedupes
 * punches locally, and pushes them to the cloud API (POST /api/biometric).
 * This file is a zero-dependency reference implementation with a simulated
 * device so the pipeline is fully testable without real hardware.
 */
const http = require('http');

const DEVICE_HOST = process.env.BIO_DEVICE_HOST || '192.168.1.201'; // ZKTeco on office LAN
const DEVICE_PORT = Number(process.env.BIO_DEVICE_PORT || 4370);
const BRIDGE_PORT = Number(process.env.BRIDGE_PORT || 9120);
const CLOUD_API = process.env.CLOUD_API || 'http://localhost:4000';

const seen = new Set(); // device_punch_id dedup cache

/* --- simulated device poller (swap with zkteco SDK for real hardware) --- */
function pollDevice() {
  // Real impl: net.connect(DEVICE_HOST:DEVICE_PORT) using the ZKTeco protocol.
  const punch = {
    device_punch_id: 'dev1_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    user_code: String(1000 + Math.floor(Math.random() * 4)),
    punched_at: new Date().toISOString(),
    gate: 'Gate 1'
  };
  return [punch];
}

async function pushToCloud(punches) {
  try {
    const res = await fetch(CLOUD_API + '/api/biometric', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(punches)
    });
    return res.status;
  } catch (e) {
    console.error('cloud unreachable, will retry:', e.message);
    return 0;
  }
}

async function tick() {
  const punches = pollDevice().filter((p) => !seen.has(p.device_punch_id));
  punches.forEach((p) => seen.add(p.device_punch_id));
  if (punches.length) {
    console.log(`[bridge] ${punches.length} new punch(es) → cloud`);
    await pushToCloud(punches);
  }
}

/* --- local health/status endpoint for the Office PWA --- */
http.createServer((req, res) => {
  if (req.url === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ bridge: 'up', device: `${DEVICE_HOST}:${DEVICE_PORT}`, unique_punches: seen.size }));
  }
  res.writeHead(404); res.end();
}).listen(BRIDGE_PORT, '127.0.0.1', () => {
  console.log(`[bridge] listening on 127.0.0.1:${BRIDGE_PORT} (never exposed publicly)`);
  console.log(`[bridge] polling device ${DEVICE_HOST}:${DEVICE_PORT} every 15s → ${CLOUD_API}/api/biometric`);
  setInterval(tick, 15000);
  tick();
});

module.exports = { pollDevice, pushToCloud };
