/**
 * @module utils/s3
 * Object store for encrypted segment blobs (plan.md §10). Talks to RustFS
 * (see CLAUDE.md for why RustFS, not MinIO) over its S3-compatible API.
 * forcePathStyle is required - RustFS, like most self-hosted S3-compatible
 * stores, doesn't do virtual-hosted-style bucket subdomains. Objects are
 * ciphertext only; keys/objects here never carry plaintext. All calls are timed.
 */
import { secretEnv } from "./secret-env.ts";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { timed } from "./metrics.ts";

// The SDK does not sign requests without a region.
const client = new S3Client({
  endpoint: process.env.S3_ENDPOINT,
  region: "us-east-1",
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY ?? "",
    secretAccessKey: secretEnv("S3_SECRET_KEY") ?? "",
  },
});

const BUCKET = process.env.S3_BUCKET ?? "drm-content";

/**
 * Stores one ciphertext blob (async).
 * Called by: putObject().
 */
async function putObjectUntimed(key: string, body: Buffer): Promise<void> {
  await client.send(
    new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body }),
  );
}

/**
 * Fetches one ciphertext blob (async). Throws when the key doesn't exist.
 * Called by: getObject().
 */
async function getObjectUntimed(key: string): Promise<Buffer> {
  const res = await client.send(
    new GetObjectCommand({ Bucket: BUCKET, Key: key }),
  );
  const bytes = await res.Body!.transformToByteArray();
  return Buffer.from(bytes);
}

// Timed under rudrm_op_duration_seconds (utils/metrics.ts).
/**
 * Stores one ciphertext blob (async, timed as s3_put).
 * Called by: api/content.post.ts, for each segment.
 */
export const putObject = (
  ...args: Parameters<typeof putObjectUntimed>
): ReturnType<typeof putObjectUntimed> =>
  timed("s3_put", () => putObjectUntimed(...args));
/**
 * Fetches one ciphertext blob (async, timed as s3_get).
 * Called by: api/segment/[id].get.ts, and issueClip() in utils/clip-issue.ts.
 */
export const getObject = (
  ...args: Parameters<typeof getObjectUntimed>
): ReturnType<typeof getObjectUntimed> =>
  timed("s3_get", () => getObjectUntimed(...args));

/**
 * Deletes one blob (async).
 * Called by: deleteObject().
 */
async function deleteObjectUntimed(key: string): Promise<void> {
  // Deleting a missing key succeeds in S3, so a retried content delete is safe.
  await client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
}

/**
 * Deletes one blob (async, timed as s3_delete).
 * Called by: api/content/[id].delete.ts, for each segment.
 */
export const deleteObject = (
  ...args: Parameters<typeof deleteObjectUntimed>
): ReturnType<typeof deleteObjectUntimed> =>
  timed("s3_delete", () => deleteObjectUntimed(...args));
