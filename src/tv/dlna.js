export const AV_TRANSPORT_SERVICE = 'urn:schemas-upnp-org:service:AVTransport:1';
export const RENDERING_CONTROL_SERVICE = 'urn:schemas-upnp-org:service:RenderingControl:1';

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function formatTimeHMS(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return [
    String(hours).padStart(2, '0'),
    String(minutes).padStart(2, '0'),
    String(seconds).padStart(2, '0'),
  ].join(':');
}

export function parseTimeHMS(hms) {
  if (!hms || typeof hms !== 'string') return 0;
  const cleaned = hms.trim().split('.')[0];
  const parts = cleaned.split(':').map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return 0;
}

function upnpClassForType(mediaType) {
  if (mediaType === 'audio') return 'object.item.audioItem.musicTrack';
  if (mediaType === 'image') return 'object.item.imageItem.photo';
  return 'object.item.videoItem.movie';
}

export function buildDidlLite({
  id = '0',
  title = 'MACY Stream',
  url = '',
  mimeType = 'video/mp4',
  mediaType = 'video',
  subtitleUrl = '',
} = {}) {
  const upnpClass = upnpClassForType(mediaType);
  const subtitleBlocks = subtitleUrl
    ? [
        `<sec:CaptionInfoEx sec:type="srt">${escapeXml(subtitleUrl)}</sec:CaptionInfoEx>`,
        `<res protocolInfo="http-get:*:text/srt:*">${escapeXml(subtitleUrl)}</res>`,
      ].join('')
    : '';

  return (
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" ' +
    'xmlns:sec="http://www.sec.co.kr/">' +
    `<item id="${escapeXml(id)}" parentID="0" restricted="1">` +
    `<dc:title>${escapeXml(title)}</dc:title>` +
    `<upnp:class>${escapeXml(upnpClass)}</upnp:class>` +
    `<res protocolInfo="http-get:*:${escapeXml(mimeType)}:*">${escapeXml(url)}</res>` +
    subtitleBlocks +
    '</item></DIDL-Lite>'
  );
}

export function buildSoapEnvelope(serviceType, action, innerXml = '') {
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
    's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    '<s:Body>' +
    `<u:${action} xmlns:u="${escapeXml(serviceType)}">` +
    innerXml +
    `</u:${action}>` +
    '</s:Body></s:Envelope>'
  );
}

export function buildSetAVTransportURI(url, metadataXml = '') {
  const inner =
    '<InstanceID>0</InstanceID>' +
    `<CurrentURI>${escapeXml(url)}</CurrentURI>` +
    `<CurrentURIMetaData>${escapeXml(metadataXml)}</CurrentURIMetaData>`;
  return buildSoapEnvelope(AV_TRANSPORT_SERVICE, 'SetAVTransportURI', inner);
}

export function buildPlayPayload(speed = '1') {
  const inner = `<InstanceID>0</InstanceID><Speed>${escapeXml(speed)}</Speed>`;
  return buildSoapEnvelope(AV_TRANSPORT_SERVICE, 'Play', inner);
}

export function buildPausePayload() {
  return buildSoapEnvelope(AV_TRANSPORT_SERVICE, 'Pause', '<InstanceID>0</InstanceID>');
}

export function buildStopPayload() {
  return buildSoapEnvelope(AV_TRANSPORT_SERVICE, 'Stop', '<InstanceID>0</InstanceID>');
}

export function buildSeekPayload(seconds) {
  const target = formatTimeHMS(seconds);
  const inner =
    '<InstanceID>0</InstanceID>' +
    '<Unit>REL_TIME</Unit>' +
    `<Target>${escapeXml(target)}</Target>`;
  return buildSoapEnvelope(AV_TRANSPORT_SERVICE, 'Seek', inner);
}

export function buildGetTransportInfoPayload() {
  return buildSoapEnvelope(AV_TRANSPORT_SERVICE, 'GetTransportInfo', '<InstanceID>0</InstanceID>');
}

export function buildGetPositionInfoPayload() {
  return buildSoapEnvelope(AV_TRANSPORT_SERVICE, 'GetPositionInfo', '<InstanceID>0</InstanceID>');
}

export function buildGetVolumePayload(channel = 'Master') {
  const inner = `<InstanceID>0</InstanceID><Channel>${escapeXml(channel)}</Channel>`;
  return buildSoapEnvelope(RENDERING_CONTROL_SERVICE, 'GetVolume', inner);
}

export function buildSetVolumePayload(level, channel = 'Master') {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
  const inner =
    '<InstanceID>0</InstanceID>' +
    `<Channel>${escapeXml(channel)}</Channel>` +
    `<DesiredVolume>${clamped}</DesiredVolume>`;
  return buildSoapEnvelope(RENDERING_CONTROL_SERVICE, 'SetVolume', inner);
}

export function buildGetMutePayload(channel = 'Master') {
  const inner = `<InstanceID>0</InstanceID><Channel>${escapeXml(channel)}</Channel>`;
  return buildSoapEnvelope(RENDERING_CONTROL_SERVICE, 'GetMute', inner);
}

export function buildSetMutePayload(muted, channel = 'Master') {
  const value = muted ? '1' : '0';
  const inner =
    '<InstanceID>0</InstanceID>' +
    `<Channel>${escapeXml(channel)}</Channel>` +
    `<DesiredMute>${value}</DesiredMute>`;
  return buildSoapEnvelope(RENDERING_CONTROL_SERVICE, 'SetMute', inner);
}

export function parseSoapTag(xml, tagName) {
  const match = String(xml || '').match(new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, 'i'));
  return match ? match[1].trim() : null;
}

export async function sendSoapAction(controlUrl, serviceType, action, xmlBody, timeoutMs = 4000) {
  if (!controlUrl) {
    throw new Error(`Missing DLNA control URL for ${action}.`);
  }
  const res = await fetch(controlUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset="utf-8"',
      SOAPACTION: `"${serviceType}#${action}"`,
    },
    body: xmlBody,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    const fault = parseSoapTag(text, 'errorDescription') || parseSoapTag(text, 'faultstring') || `HTTP ${res.status}`;
    throw new Error(`DLNA ${action} failed: ${fault}`);
  }
  return text;
}
