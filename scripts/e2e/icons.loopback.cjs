"use strict";
/** Transport test adapter. The executable only ships electron/, never this file.
 * Validate production HTTPS options and pinned DNS in memory; all sockets then
 * go to the ephemeral loopback fixture with its own strictly verified certificate.
 */
const fs = require("node:fs");
const https = require("node:https");
const path = require("node:path");
const { once } = require("node:events");
const assert = require("node:assert/strict");

async function serveIcon(cert, key, android = false) {
  const icon = fs.readFileSync(path.resolve(__dirname, "../../build/icon.ico"));
  const requests = [];
  const server = https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key), minVersion: "TLSv1.2" },
    (req, res) => {
      const allowedFields = new Set(["host", "accept", "connection"]);
      if (android) allowedFields.add("accept-encoding");
      const valid = req.method === "GET" && req.url === "/favicon.ico" &&
        (!android || (req.headers.host === "microsoft.com" && req.headers["accept-encoding"] === "identity")) &&
        Object.keys(req.headers).every((k) => allowedFields.has(k)) &&
        req.headers.accept === "image/png,image/x-icon,image/vnd.microsoft.icon" &&
        req.socket.remoteAddress === "127.0.0.1";
      requests.push(valid);
      if (!valid) { res.writeHead(400).end(); return; }
      res.writeHead(200, { "Content-Type": "image/x-icon", "Content-Length": icon.length, "Connection": "close" });
      res.end(icon);
    });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port, address } = server.address();
  assert.equal(address, "127.0.0.1");
  return { port, requests, stop() { server.close(); server.closeAllConnections(); } };
}

function useLoopbackAdapter(fixture, certFile, onUnexpected) {
  const api = require("../../electron/favicon.cjs");
  const actual = api.fetchIcon;
  const ca = fs.readFileSync(certFile);
  const { X509Certificate } = require("node:crypto");
  assert.equal(new X509Certificate(ca).fingerprint256, fixture.certHash);
  assert(Number.isInteger(fixture.iconPort) && fixture.iconPort > 0 && fixture.iconPort <= 65535);
  // This documentation example address is a pure in-memory return value; it is never dialed.
  const sample = { address: "93.184.216.34", family: 4 };
  api.fetchIcon = (host) => {
    if (host !== "microsoft.com" || fixture.scenario !== "primary") {
      onUnexpected("Unexpected icon request");
      return Promise.resolve(null);
    }
    return actual(host, {
      lookup: async (name, query) => {
        assert.equal(name, host);
        assert.equal(query.all, true);
        return [sample];
      },
      request(opts, reply) {
        assert.equal(opts.hostname, host);
        assert.equal(opts.servername, host);
        assert.equal(opts.path, "/favicon.ico");
        assert.equal(opts.port, 443);
        assert.equal(opts.agent, false);
        assert.equal(opts.method, "GET");
        assert.equal(opts.rejectUnauthorized, true);
        assert.equal(opts.minVersion, "TLSv1.2");
        assert.deepEqual(Object.keys(opts.headers), ["Accept"]);
        let pinned = false;
        opts.lookup(host, {}, (err, addr, family) => {
          assert.ifError(err);
          pinned = addr === sample.address && family === sample.family;
        });
        assert(pinned);
        return https.request({
          hostname: "127.0.0.1", port: fixture.iconPort, servername: "localhost", ca, agent: false,
          path: opts.path, method: opts.method, minVersion: opts.minVersion,
          headers: opts.headers, signal: opts.signal, rejectUnauthorized: opts.rejectUnauthorized,
        }, reply);
      },
    });
  };
}

module.exports = { serveIcon, useLoopbackAdapter };
