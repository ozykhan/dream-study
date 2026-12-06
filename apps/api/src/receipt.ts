// Checking a mesh receipt (github.com/ozykhan/impossible-mesh, packages/protocol/src/Signing.ts).
// A node signs `impossible-mesh/result/v1\n<job id>\n<output hash>` with its Ed25519 key, where the
// output hash is the SHA-256 of the output as JSON with sorted keys, and its node id is the public
// key itself (32 bytes, base64url). So anyone can check which machine made a result.

import { createHash, createPublicKey, verify } from 'node:crypto';

/** JSON with object keys sorted and undefined fields left out, the same as the mesh's `canonicalJson`. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const fields = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${fields.join(',')}}`;
  }
  return JSON.stringify(value);
}

export const sha256Hex = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/** The hash a node signs: SHA-256 of the output's canonical JSON, as lowercase hex. */
export const hashOutput = (output: unknown) => sha256Hex(canonicalJson(output));

/** The exact bytes a result signature covers. */
export const resultMessage = (jobId: string, outputHash: string) => Buffer.from(`impossible-mesh/result/v1\n${jobId}\n${outputHash}`, 'utf8');

const NODE_ID = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;

/** True only when `signature` is the node's Ed25519 signature over `message`. A malformed id or signature is simply not valid. */
export function verifySignature(nodeId: string, signature: string, message: Buffer): boolean {
  if (!NODE_ID.test(nodeId) || !SIGNATURE.test(signature)) return false;
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: nodeId }, format: 'jwk' });
    return verify(null, message, key, Buffer.from(signature, 'base64url'));
  } catch {
    return false;
  }
}

export type ReceiptCheck = { verified: boolean; trusted: boolean };

/**
 * Checks a finished job's receipt against its output: the hash must be the output's, and the
 * signature the node's over it. `trusted` says whether the node is on the app's list (any node
 * counts when the list is empty).
 */
export function checkReceipt(
  jobId: string,
  output: unknown,
  receipt: { nodeId: string; outputHash: string; signature: string },
  trustedNodes: readonly string[],
): ReceiptCheck {
  const hash = hashOutput(output);
  const verified = hash === receipt.outputHash && verifySignature(receipt.nodeId, receipt.signature, resultMessage(jobId, hash));
  const trusted = trustedNodes.length === 0 || trustedNodes.includes(receipt.nodeId);
  return { verified, trusted };
}
