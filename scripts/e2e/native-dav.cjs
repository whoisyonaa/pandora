"use strict";
/**
 * Test fixture, not a service. A single UTF-8 filename, credentials generated in
 * memory, two synthetic clients and two short-lived ciphertexts on loopback.
 */
const { strict: assert } = require("node:assert");
const { randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { once } = require("node:events");
const { createServer } = require("node:https");

const file = "Архив QA/копия 1.pdv";
const route = "/dav/" + file.split("/").map(encodeURIComponent).join("/");

async function serveDav(cert, key) {
  const secret = randomBytes(20).toString("hex");
  const credentials = new Map(["phone", "desktop"].map(name => [
    "Basic " + Buffer.from("qa-" + name + ":preview-é-" + secret, "utf8").toString("base64"), name,
  ]));
  let revision = 0;
  let current = "";
  let problem = false;
  const trace = [];
  const etag = () => '"test-' + revision + '"';
  const server = createServer({ cert:readFileSync(cert), key:readFileSync(key) }, async (req, res) => {
    try {
      const role = credentials.get(req.headers.authorization);
      assert(role && req.socket.remoteAddress === "127.0.0.1" && req.url === route);
      assert(!req.headers.cookie && !req.headers.referer);
      if (req.method === "GET") {
        trace.push(role + ":read:" + revision);
        assert(!req.headers["if-none-match"]);
        if (!revision) res.writeHead(404).end();
        else res.writeHead(200, { "Content-Type":"application/octet-stream", ETag:etag(),
          "Content-Length":Buffer.byteLength(current), "Cache-Control":"no-store" }).end(current);
        return;
      }
      assert(role === "phone" && req.method === "PUT" && revision < 2);
      if (revision === 0) assert(req.headers["if-none-match"] === "*" && !req.headers["if-match"]);
      else assert(req.headers["if-match"] === etag() && !req.headers["if-none-match"]);
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        assert(size <= 8 * 1024 * 1024);
        chunks.push(chunk);
      }
      assert(req.complete && size > 0);
      const text = Buffer.concat(chunks).toString("utf8");
      const body = JSON.parse(text);
      assert(body.format === "pandora-vault" && body.version === 2 && body.kind === "sync" && typeof body.payload?.ct === "string");
      assert(text !== current);
      for (const marker of [secret, "preview-é-", "Mobile QA title", "QA Stations", "Phone note survives", "Android QA Station",
        "windows@example.test", "Synthetic", "Legacy QA", "WebDAV only QA", "Clip sample", "Archive QA only"]) {
        assert(!text.includes(marker));
      }
      current = text;
      revision++;
      trace.push(role + ":write:" + revision);
      res.writeHead(revision === 1 ? 201 : 204, { ETag:etag(), "Cache-Control":"no-store" }).end();
    } catch {
      problem = true;
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address.address === "127.0.0.1" && address.port > 1024);
  return {
    port:address.port, secret,
    verify() {
      assert(!problem && revision === 2);
      const route = ["phone:read:0", "phone:write:1", "phone:read:1", "phone:write:2", "phone:read:2", "desktop:read:2"];
      let cursor = 0;
      for (const step of trace) if (step === route[cursor]) cursor++;
      assert.equal(cursor, route.length, "Native DAV transfer incomplete");
    },
    async close() {
      current = "";
      credentials.clear();
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

module.exports = { file, route, serveDav };
