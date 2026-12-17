import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { HttpRequest, HttpResponse } from "../../src/platform/types";

/** A test CA limited to this process. No certificate installation, global overrides or external origin. */
export function loopbackTLS() {
  const dir = mkdtempSync(join(tmpdir(), "pandora-live-"));
  const keyFile = join(dir, "test.key");
  const cert = join(dir, "test.crt");
  const dispose = () => {
    const actual = realpathSync(dir);
    if (dirname(actual) !== realpathSync(tmpdir()) || !/^pandora-live-[A-Za-z0-9]+$/.test(basename(actual))) {
      throw new Error("Unexpected test directory");
    }
    rmSync(actual, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  };

  try {
    execFileSync(process.env.PANDORA_TEST_OPENSSL || "openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-days", "1", "-nodes", "-subj", "/CN=127.0.0.1",
      "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", keyFile, "-out", cert,
    ], { windowsHide: true, stdio: "ignore" });
    const ca = readFileSync(cert);
    function send(req: HttpRequest, port: number, path: string): Promise<HttpResponse> {
      const url = new URL(req.url);
      if (url.origin !== "https://127.0.0.1:" + port || url.pathname !== path ||
          url.username || url.password || url.search || url.hash) throw new Error("Unexpected network target");
      return new Promise((resolve, reject) => {
        const wire = request(url, {
          ca, rejectUnauthorized: true, minVersion: "TLSv1.2", agent: false, method: req.method,
          headers: req.headers, timeout: 6000,
        }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            if (!res.complete) return reject(new Error("Incomplete response"));
            resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString("utf8"),
              headers: res.headers as Record<string, string> });
          });
          res.on("aborted", () => reject(new Error("Aborted response")));
          res.on("error", reject);
        });
        wire.on("error", reject);
        wire.on("timeout", () => wire.destroy(new Error("Loopback timeout")));
        wire.end(req.body);
      });
    }
    return { dir, keyFile, cert, ca, send, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
