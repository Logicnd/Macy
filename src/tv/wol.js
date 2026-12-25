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

export function deriveSubnetBroadcast(ip) {
  const parts = String(ip || '').trim().split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) {
    return null;
  }
  return `${parts[0]}.${parts[1]}.${parts[2]}.255`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bindSocket(socket, localAddress) {
  return new Promise((resolve) => {
    const onErr = () => {
      socket.removeListener('error', onErr);
      try {
        socket.bind(0, '0.0.0.0', () => resolve('0.0.0.0'));
      } catch {
        resolve('0.0.0.0');
      }
    };
    socket.once('error', onErr);
    if (localAddress && localAddress !== '127.0.0.1') {
      socket.bind(0, localAddress, () => {
        socket.removeListener('error', onErr);
        resolve(localAddress);
      });
    } else {
      socket.bind(0, '0.0.0.0', () => {
        socket.removeListener('error', onErr);
        resolve('0.0.0.0');
      });
    }
  });
}

function sendOnce(socket, packet, port, host) {
  return new Promise((resolve) => {
    socket.send(packet, 0, packet.length, port, host, () => resolve());
  });
}

export async function sendWakeOnLan(mac, optionsOrBroadcast = '255.255.255.255', port = 9) {
  const packet = buildMagicPacket(mac);
  const normalizedMac = formatMac(mac);

  const isOpts = optionsOrBroadcast && typeof optionsOrBroadcast === 'object';
  const localAddress = isOpts ? optionsOrBroadcast.localAddress || null : null;
  const tvIp = isOpts ? optionsOrBroadcast.tvIp || null : null;
  const rounds = isOpts ? Math.max(1, Math.min(5, Number(optionsOrBroadcast.rounds) || 3)) : 1;
  const intervalMs = isOpts ? Math.max(0, Number(optionsOrBroadcast.intervalMs) || 150) : 0;

  const targets = [];
  if (isOpts) {
    const subnetBcast = deriveSubnetBroadcast(tvIp || localAddress);
    if (subnetBcast) {
      targets.push({ host: subnetBcast, port: 9 });
      targets.push({ host: subnetBcast, port: 7 });
    }
    if (tvIp) {
      targets.push({ host: tvIp, port: 9 });
    }
    targets.push({ host: '255.255.255.255', port: 9 });
  } else {
    targets.push({ host: optionsOrBroadcast || '255.255.255.255', port });
  }

  const socket = dgram.createSocket('udp4');
  let boundTo = '0.0.0.0';
  let packetsSent = 0;

  try {
    boundTo = await bindSocket(socket, localAddress);
    try {
      socket.setBroadcast(true);
    } catch {
      // Ignore broadcast flag errors on restricted sockets
    }

    for (let r = 0; r < rounds; r += 1) {
      for (const target of targets) {
        await sendOnce(socket, packet, target.port, target.host);
        packetsSent += 1;
      }
      if (r < rounds - 1 && intervalMs > 0) {
        await sleep(intervalMs);
      }
    }
  } finally {
    try {
      socket.close();
    } catch {
      // already closed
    }
  }

  return {
    ok: true,
    mac: normalizedMac,
    localAddress: boundTo,
    targets,
    packetsSent,
    bytes: packet.length,
  };
}
