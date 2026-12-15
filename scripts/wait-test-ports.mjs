import { connect } from 'node:net';
import { setTimeout } from 'node:timers/promises';

const ports = process.argv.slice(2).map(Number);
const probe = (port) => new Promise((resolve) => {
  const socket = connect({ host: '127.0.0.1', port, timeout: 500 });
  const done = (ok) => { socket.destroy(); resolve(ok); };
  socket.once('connect', () => done(true));
  socket.once('error', () => done(false));
  socket.once('timeout', () => done(false));
});
const deadline = Date.now() + 30_000;
while (Date.now() < deadline) {
  if ((await Promise.all(ports.map(probe))).every(Boolean)) process.exit(0);
  await setTimeout(250);
}
throw new Error(`Local test server did not start on ${ports.join(', ')}`);
