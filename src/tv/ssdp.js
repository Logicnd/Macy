import dgram from 'node:dgram';

const SSDP_MULTICAST = '239.255.255.250';
const SSDP_PORT = 1900;

export function parseSsdpResponse(raw, rinfo = {}) {
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || '');
  const lines = text.split(/\r?\n/);
  const headers = {};
  const statusLine = lines[0] || '';

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    const sep = line.indexOf(':');
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim().toLowerCase();
    const value = line.slice(sep + 1).trim();
    headers[key] = value;
  }

  return {
    statusLine,
    ip: rinfo.address || null,
    port: rinfo.port || null,
    location: headers.location || null,
    usn: headers.usn || null,
    st: headers.st || headers.nt || null,
    server: headers.server || null,
    headers,
  };
}

function extractXmlTag(xml, tagName) {
  const pattern = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, 'i');
  const match = String(xml || '').match(pattern);
  return match ? match[1].trim() : null;
}

function resolveServiceUrl(baseUrl, controlUrl) {
  if (!controlUrl) return null;
  if (/^https?:\/\//i.test(controlUrl)) return controlUrl;
  try {
    return new URL(controlUrl, baseUrl).toString();
  } catch {
    return null;
  }
}

export function parseDeviceDescriptionXml(xml, baseUrl = '') {
  const text = String(xml || '');
  const friendlyName = extractXmlTag(text, 'friendlyName');
  const manufacturer = extractXmlTag(text, 'manufacturer');
  const modelName = extractXmlTag(text, 'modelName');
  const udn = extractXmlTag(text, 'UDN');
  const urlBase = extractXmlTag(text, 'URLBase') || baseUrl;

  let avTransportUrl = null;
  let renderingControlUrl = null;
  let connectionManagerUrl = null;

  const serviceBlocks = text.match(/<service(?:\s[^>]*)?>[\s\S]*?<\/service>/gi) || [];
  for (const block of serviceBlocks) {
    const serviceType = extractXmlTag(block, 'serviceType') || '';
    const controlUrl = extractXmlTag(block, 'controlURL');
    if (/AVTransport/i.test(serviceType) && controlUrl) {
      avTransportUrl = resolveServiceUrl(urlBase, controlUrl);
    } else if (/RenderingControl/i.test(serviceType) && controlUrl) {
      renderingControlUrl = resolveServiceUrl(urlBase, controlUrl);
    } else if (/ConnectionManager/i.test(serviceType) && controlUrl) {
      connectionManagerUrl = resolveServiceUrl(urlBase, controlUrl);
    }
  }

  return {
    friendlyName,
    manufacturer,
    modelName,
    udn,
    location: baseUrl || null,
    avTransportUrl,
    renderingControlUrl,
    connectionManagerUrl,
  };
}

export async function fetchDeviceDescription(locationUrl, timeoutMs = 2500) {
  try {
    const res = await fetch(locationUrl, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const xml = await res.text();
    const parsed = parseDeviceDescriptionXml(xml, locationUrl);
    if (!parsed.avTransportUrl && !parsed.renderingControlUrl) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildMSearchPacket(searchTarget = 'urn:schemas-upnp-org:device:MediaRenderer:1', mx = 2) {
  return Buffer.from(
    [
      'M-SEARCH * HTTP/1.1',
      `HOST: ${SSDP_MULTICAST}:${SSDP_PORT}`,
      'MAN: "ssdp:discover"',
      `MX: ${mx}`,
      `ST: ${searchTarget}`,
      '',
      '',
    ].join('\r\n'),
    'utf8'
  );
}

export async function discoverDevices({ timeoutMs = 2500, targetIp = null } = {}) {
  const seenLocations = new Set();
  const responses = [];

  await new Promise((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve();
    };

    const timer = setTimeout(finish, timeoutMs);

    socket.on('error', () => {
      clearTimeout(timer);
      finish();
    });

    socket.on('message', (msg, rinfo) => {
      const parsed = parseSsdpResponse(msg, rinfo);
      if (!parsed.location || seenLocations.has(parsed.location)) return;
      seenLocations.add(parsed.location);
      responses.push(parsed);
    });

    socket.bind(0, () => {
      const targets = [
        'urn:schemas-upnp-org:device:MediaRenderer:1',
        'urn:schemas-upnp-org:service:AVTransport:1',
      ];
      for (const st of targets) {
        const packet = buildMSearchPacket(st, 2);
        socket.send(packet, 0, packet.length, SSDP_PORT, SSDP_MULTICAST);
        if (targetIp) {
          socket.send(packet, 0, packet.length, SSDP_PORT, targetIp);
        }
      }
    });
  });

  const enriched = await Promise.all(
    responses.map(async (entry) => {
      const desc = await fetchDeviceDescription(entry.location);
      if (!desc) return null;
      return {
        ...desc,
        ip: entry.ip,
        usn: entry.usn,
        server: entry.server,
      };
    })
  );

  return enriched.filter(Boolean);
}
