import { argon2id } from "hash-wasm";
import { fromBase64 } from "./bytes";

/** Constructed only after the format and cost limits pass assertKdf. Neither
 * the encrypted vault nor account or device metadata is part of this job. */
export type Derivation = { password: Uint8Array; m: number; t: number; p: number; salt: string };

/** One implementation for desktop, Android, test runners and the fallback. */
export function computeDigest(job: Derivation): Promise<Uint8Array> {
  return argon2id({
    password: job.password, salt: fromBase64(job.salt),
    parallelism: job.p, iterations: job.t, memorySize: job.m,
    hashLength: 32, outputType: "binary",
  });
}
