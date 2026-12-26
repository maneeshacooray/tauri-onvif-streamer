#!/usr/bin/env node
'use strict';

/**
 * A minimal mock ONVIF PTZ camera, for testing this app's PTZ handling (in
 * particular the auto-stop watchdog) without real camera hardware.
 *
 * It implements just enough of WS-Discovery and the ONVIF SOAP device/media/PTZ
 * services for the app's "Discover" button, device connection, and the PTZ d-pad
 * to work end to end:
 *   - WS-Discovery probe/probe-match (UDP multicast) so "Discover" finds it
 *   - GetDeviceInformation, GetServices, GetProfiles (enough to connect)
 *   - GetStatus, ContinuousMove, Stop (enough to drive and observe PTZ)
 *
 * Anything else the app asks for (stream/snapshot URIs, presets, OSD, encoder
 * config) gets a SOAP fault, which the app already treats as non-fatal.
 *
 * Run with: node mock-camera/server.js
 * See mock-camera/README.md for how to use it to test the PTZ auto-stop.
 */

const dgram = require('dgram');
const http = require('http');
const os = require('os');

const HTTP_PORT = Number(process.env.MOCK_CAMERA_PORT || 8554);
const WS_DISCOVERY_PORT = 3702;
const MULTICAST_ADDR = '239.255.255.250';
const DEVICE_UUID = 'urn:uuid:4c4f434b-0000-1000-8000-00805f9b34fb';
const PROFILE_TOKEN = 'profile_1';
const PROFILE_NAME = 'MockProfile';

const startedAt = Date.now();
function ts() {
  return `+${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
}

function defaultLocalIp() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
}

// Default to loopback: the simplest setup is running this alongside `npm run
// tauri dev` on the same machine. Set MOCK_CAMERA_IP to this machine's LAN
// address if you want a packaged build on another device to discover it.
const HOST_IP = process.env.MOCK_CAMERA_IP || '127.0.0.1';
const DEVICE_SERVICE_URL = `http://${HOST_IP}:${HTTP_PORT}/onvif/device_service`;

// ---------------------------------------------------------------------------
// WS-Discovery responder
// ---------------------------------------------------------------------------

const discoverySocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

discoverySocket.on('error', (err) => {
  console.error(`WS-Discovery socket error: ${err.message}`);
});

discoverySocket.on('message', (msg, rinfo) => {
  const text = msg.toString('utf8');
  if (!text.includes('Probe')) return;

  const idMatch = text.match(/MessageID>([^<]+)</);
  if (!idMatch) return;
  const messageId = idMatch[1].trim();

  const response = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"',
    ' xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"',
    ' xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"',
    ' xmlns:dn="http://www.onvif.org/ver10/network/wsdl">',
    `<s:Header><w:RelatesTo>${messageId}</w:RelatesTo></s:Header>`,
    '<s:Body><d:ProbeMatches><d:ProbeMatch>',
    `<w:EndpointReference><w:Address>${DEVICE_UUID}</w:Address></w:EndpointReference>`,
    '<d:Types>dn:NetworkVideoTransmitter</d:Types>',
    '<d:Scopes>onvif://www.onvif.org/type/ptz onvif://www.onvif.org/name/Mock-PTZ-Camera',
    ' onvif://www.onvif.org/hardware/MOCK-HW-1000</d:Scopes>',
    `<d:XAddrs>${DEVICE_SERVICE_URL}</d:XAddrs>`,
    '</d:ProbeMatch></d:ProbeMatches></s:Body></s:Envelope>',
  ].join('');

  discoverySocket.send(response, rinfo.port, rinfo.address, (err) => {
    if (err) {
      console.error(`[${ts()}] Failed to reply to probe from ${rinfo.address}:${rinfo.port}: ${err.message}`);
    } else {
      console.log(`[${ts()}] WS-Discovery probe from ${rinfo.address}:${rinfo.port} -> replied with ${DEVICE_SERVICE_URL}`);
    }
  });
});

discoverySocket.bind(WS_DISCOVERY_PORT, () => {
  try {
    discoverySocket.addMembership(MULTICAST_ADDR);
    console.log(`WS-Discovery responder listening on udp 0.0.0.0:${WS_DISCOVERY_PORT} (${MULTICAST_ADDR})`);
  } catch (err) {
    console.error(`Could not join multicast group ${MULTICAST_ADDR}: ${err.message}`);
    console.error('The HTTP/SOAP side will still work; you can skip "Discover" and point the app at this camera manually if your build supports it.');
  }
});

// ---------------------------------------------------------------------------
// SOAP device/media/PTZ service
// ---------------------------------------------------------------------------

function soapEnvelope(bodyXml) {
  return `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>${bodyXml}</s:Body></s:Envelope>`;
}

function soapFault(reason) {
  return soapEnvelope(
    '<s:Fault><s:Code><s:Value>s:Receiver</s:Value></s:Code>' +
      `<s:Reason><s:Text xml:lang="en">${reason}</s:Text></s:Reason></s:Fault>`,
  );
}

let lastMoveAt = null;

function extractAttr(xml, attr) {
  const matches = [...xml.matchAll(new RegExp(`${attr}="(-?[\\d.]+)"`, 'g'))];
  return matches.map((m) => m[1]);
}

function handleOperation(name, bodyXml) {
  switch (name) {
    case 'GetDeviceInformation':
      return soapEnvelope(
        '<tds:GetDeviceInformationResponse xmlns:tds="http://www.onvif.org/ver10/device/wsdl">' +
          '<tds:Manufacturer>Mock Vendor</tds:Manufacturer>' +
          '<tds:Model>Mock-PTZ-1000</tds:Model>' +
          '<tds:FirmwareVersion>1.0.0</tds:FirmwareVersion>' +
          '<tds:SerialNumber>MOCKSN0001</tds:SerialNumber>' +
          '<tds:HardwareId>MOCKHW0001</tds:HardwareId>' +
          '</tds:GetDeviceInformationResponse>',
      );

    case 'GetServices':
      return soapEnvelope(
        '<tds:GetServicesResponse xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">' +
          '<tds:Service>' +
          '<tds:Namespace>http://www.onvif.org/ver10/media/wsdl</tds:Namespace>' +
          `<tds:XAddr>${DEVICE_SERVICE_URL}</tds:XAddr>` +
          '<tds:Version><tt:Major>2</tt:Major><tt:Minor>60</tt:Minor></tds:Version>' +
          '</tds:Service>' +
          '<tds:Service>' +
          '<tds:Namespace>http://www.onvif.org/ver20/ptz/wsdl</tds:Namespace>' +
          `<tds:XAddr>${DEVICE_SERVICE_URL}</tds:XAddr>` +
          '<tds:Version><tt:Major>2</tt:Major><tt:Minor>60</tt:Minor></tds:Version>' +
          '</tds:Service>' +
          '</tds:GetServicesResponse>',
      );

    case 'GetProfiles':
      return soapEnvelope(
        '<trt:GetProfilesResponse xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">' +
          `<trt:Profiles token="${PROFILE_TOKEN}"><tt:Name>${PROFILE_NAME}</tt:Name></trt:Profiles>` +
          '</trt:GetProfilesResponse>',
      );

    case 'GetStatus':
      return soapEnvelope(
        '<tptz:GetStatusResponse xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">' +
          '<tptz:PTZStatus>' +
          '<tt:Position><tt:PanTilt x="0" y="0" /><tt:Zoom x="0" /></tt:Position>' +
          '<tt:UtcTime>2024-01-01T00:00:00Z</tt:UtcTime>' +
          '</tptz:PTZStatus></tptz:GetStatusResponse>',
      );

    case 'ContinuousMove': {
      lastMoveAt = Date.now();
      const xs = extractAttr(bodyXml, 'x');
      const ys = extractAttr(bodyXml, 'y');
      const pan = xs[0] ?? '?';
      const tilt = ys[0] ?? '?';
      const zoom = xs[1] ?? '?';
      console.log(`[${ts()}] ContinuousMove  pan=${pan} tilt=${tilt} zoom=${zoom}`);
      return soapEnvelope('<tptz:ContinuousMoveResponse xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" />');
    }

    case 'Stop': {
      const elapsed = lastMoveAt ? `${((Date.now() - lastMoveAt) / 1000).toFixed(1)}s after last move` : 'no prior move seen';
      console.log(`[${ts()}] Stop            (${elapsed})`);
      lastMoveAt = null;
      return soapEnvelope('<tptz:StopResponse xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" />');
    }

    default:
      console.log(`[${ts()}] ${name} is not implemented by this mock -> replying with a SOAP fault (the app treats this as non-fatal)`);
      return soapFault(`Operation not implemented by mock camera: ${name}`);
  }
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405);
    res.end();
    return;
  }

  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    const match = body.match(/<s:Body>\s*<(?:[\w.-]+:)?([A-Za-z0-9]+)[\s/>]/);
    const opName = match ? match[1] : null;
    const responseXml = opName ? handleOperation(opName, body) : soapFault('Could not parse request body');

    res.writeHead(200, { 'Content-Type': 'application/soap+xml; charset=utf-8' });
    res.end(responseXml);
  });
});

server.listen(HTTP_PORT, () => {
  console.log(`Mock ONVIF device service listening at ${DEVICE_SERVICE_URL}`);
  console.log('Waiting for the app to discover this camera and send PTZ commands ...\n');
});
