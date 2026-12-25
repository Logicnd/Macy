import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMagicPacket, parseMac, deriveSubnetBroadcast } from '../src/tv/wol.js';
import { parseSsdpResponse, parseDeviceDescriptionXml } from '../src/tv/ssdp.js';
import {
  AV_TRANSPORT_SERVICE,
  RENDERING_CONTROL_SERVICE,
  escapeXml,
  formatTimeHMS,
  parseTimeHMS,
  buildDidlLite,
  buildSoapEnvelope,
  buildSetAVTransportURI,
  buildPlayPayload,
  buildPausePayload,
  buildStopPayload,
  buildSeekPayload,
  buildSetVolumePayload,
  buildSetMutePayload,
} from '../src/tv/dlna.js';

test('builds valid 102-byte Wake-on-LAN magic packet for Macy TV MAC', () => {
  const mac = '4c:6b:b8:e6:2c:75';
  const packet = buildMagicPacket(mac);
  assert.equal(packet.length, 102);

  for (let i = 0; i < 6; i += 1) {
    assert.equal(packet[i], 0xff);
  }

  const expectedMac = parseMac(mac);
  for (let r = 0; r < 16; r += 1) {
    const slice = packet.subarray(6 + r * 6, 6 + (r + 1) * 6);
    assert.deepEqual(slice, expectedMac);
  }

  assert.throws(() => buildMagicPacket('invalid-mac'));
  assert.equal(deriveSubnetBroadcast('192.168.1.244'), '192.168.1.255');
  assert.equal(deriveSubnetBroadcast('not-an-ip'), null);
});

test('escapes XML and formats/parses DLNA timestamps', () => {
  assert.equal(escapeXml('A & B <C> "D" \'E\''), 'A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;');
  assert.equal(formatTimeHMS(0), '00:00:00');
  assert.equal(formatTimeHMS(90), '00:01:30');
  assert.equal(formatTimeHMS(3725), '01:02:05');
  assert.equal(parseTimeHMS('01:02:05'), 3725);
  assert.equal(parseTimeHMS('00:01:30.500'), 90);
});

test('builds DIDL-Lite metadata including optional subtitle', () => {
  const didl = buildDidlLite({
    id: 'abc123',
    title: 'Sample & Test',
    url: 'http://192.168.1.10:8765/media/stream/abc123',
    mimeType: 'video/mp4',
    mediaType: 'video',
    subtitleUrl: 'http://192.168.1.10:8765/media/subtitle/abc123?format=raw',
  });
  assert.ok(didl.includes('<dc:title>Sample &amp; Test</dc:title>'));
  assert.ok(didl.includes('object.item.videoItem.movie'));
  assert.ok(didl.includes('http-get:*:video/mp4:*'));
  assert.ok(didl.includes('sec:CaptionInfoEx'));
  assert.ok(didl.includes('http-get:*:text/srt:*'));
});

test('builds DLNA SOAP envelopes for transport and rendering control', () => {
  const env = buildSoapEnvelope(AV_TRANSPORT_SERVICE, 'Test', '<Foo>1</Foo>');
  assert.ok(env.includes('xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"'));
  assert.ok(env.includes(`<u:Test xmlns:u="${AV_TRANSPORT_SERVICE}"><Foo>1</Foo></u:Test>`));

  const setUri = buildSetAVTransportURI('http://192.168.1.10:8765/v.mp4', '<DIDL-Lite/>');
  assert.ok(setUri.includes('SetAVTransportURI'));
  assert.ok(setUri.includes('<CurrentURI>http://192.168.1.10:8765/v.mp4</CurrentURI>'));
  assert.ok(setUri.includes('&lt;DIDL-Lite/&gt;'));

  assert.ok(buildPlayPayload('1').includes('<Speed>1</Speed>'));
  assert.ok(buildPausePayload().includes('u:Pause'));
  assert.ok(buildStopPayload().includes('u:Stop'));
  assert.ok(buildSeekPayload(125).includes('<Target>00:02:05</Target>'));

  const setVol = buildSetVolumePayload(140);
  assert.ok(setVol.includes(RENDERING_CONTROL_SERVICE));
  assert.ok(setVol.includes('<DesiredVolume>100</DesiredVolume>'));

  assert.ok(buildSetMutePayload(true).includes('<DesiredMute>1</DesiredMute>'));
  assert.ok(buildSetMutePayload(false).includes('<DesiredMute>0</DesiredMute>'));
});

test('parses SSDP responses and UPnP device description XML', () => {
  const raw = [
    'HTTP/1.1 200 OK',
    'LOCATION: http://192.168.1.244:49152/description.xml',
    'ST: urn:schemas-upnp-org:device:MediaRenderer:1',
    'USN: uuid:macy-tv::urn:schemas-upnp-org:device:MediaRenderer:1',
    'SERVER: Linux/4.9 UPnP/1.0 TCL/1.0',
    '',
    '',
  ].join('\r\n');

  const ssdp = parseSsdpResponse(raw, { address: '192.168.1.244', port: 1900 });
  assert.equal(ssdp.ip, '192.168.1.244');
  assert.equal(ssdp.location, 'http://192.168.1.244:49152/description.xml');

  const xml = `
    <root>
      <device>
        <friendlyName>Macy TV</friendlyName>
        <manufacturer>TCL</manufacturer>
        <modelName>Smart TV Pro</modelName>
        <serviceList>
          <service>
            <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
            <controlURL>/AVTransport/control</controlURL>
          </service>
          <service>
            <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
            <controlURL>/RenderingControl/control</controlURL>
          </service>
        </serviceList>
      </device>
    </root>
  `;

  const desc = parseDeviceDescriptionXml(xml, ssdp.location);
  assert.equal(desc.friendlyName, 'Macy TV');
  assert.equal(desc.avTransportUrl, 'http://192.168.1.244:49152/AVTransport/control');
  assert.equal(desc.renderingControlUrl, 'http://192.168.1.244:49152/RenderingControl/control');
});
