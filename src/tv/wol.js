import dgram from 'node:dgram';

export function parseMac(mac) {
  if (typeof mac !== 'string') {
    throw new Error('MAC address must be a string.');
  }
  const cleaned = mac.trim().replace(/[^0-9a-fA-F]/g, '');
  if (cleaned.length !== 12) {
    throw new Error(`Invalid MAC address: ${mac}`);
  }
  const bytes = Buffer.alloc(6);
  for (let i = 0; i < 6; i += 1) {
    bytes[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function formatMac(mac) {
  const bytes = parseMac(mac);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(':');
}

export function buildMagicPacket(mac) {
  const macBytes = parseMac(mac);
  const packet = Buffer.alloc(6 + 16 * 6);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i += 1) {
    macBytes.copy(packet, 6 + i * 6);
  }
  return packet;
}

export function sendWakeOnLan(mac, broadcastAddr = '255.255.255.255', port = 9) {
  const packet = buildMagicPacket(mac);
  const normalizedMac = formatMac(mac);

  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    socket.on('error', (err) => {
      socket.close();
      reject(err);
    });
    socket.bind(() => {
      try {
        socket.setBroadcast(true);
      } catch {
        // Ignore broadcast flag errors on restricted sockets
      }
      socket.send(packet, 0, packet.length, port, broadcastAddr, (err) => {
        socket.close();
        if (err) {
          reject(err);
          return;
        }
        resolve({
          ok: true,
          mac: normalizedMac,
          broadcastAddr,
          port,
          bytes: packet.length,
        });
      });
    });
  });
}
