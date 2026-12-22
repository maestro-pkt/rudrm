import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { timed } from "./metrics.ts";

// Object store for encrypted segment blobs (plan.md §10). Talks to RustFS
// (see CLAUDE.md for why RustFS, not MinIO) over its S3-compatible API.
// forcePathStyle is required - RustFS, like most self-hosted S3-compatible
// stores, doesn't do virtual-hosted-style bucket subdomains.
const client = new S3Client({
  endpoint: process.env.S3_ENDPOINT,
  region: "us-east-1",
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY ?? "",
    secretAccessKey: process.env.S3_SECRET_KEY ?? "",
  },
});

const BUCKET = process.env.S3_BUCKET ?? "drm-content";

async function putObjectUntimed(key: string, body: Buffer): Promise<void> {
  await client.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body }));
}

async function getObjectUntimed(key: string): Promise<Buffer> {
  const res = await client.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  const bytes = await res.Body!.transformToByteArray();
  return Buffer.from(bytes);
}

// Timed under rudrm_op_duration_seconds (utils/metrics.ts).
export const putObject = (...args: Parameters<typeof putObjectUntimed>): ReturnType<typeof putObjectUntimed> =>
  timed("s3_put", () => putObjectUntimed(...args));
export const getObject = (...args: Parameters<typeof getObjectUntimed>): ReturnType<typeof getObjectUntimed> =>
  timed("s3_get", () => getObjectUntimed(...args));

async function deleteObjectUntimed(key: string): Promise<void> {
  // Deleting a missing key succeeds in S3, so a retried content delete is safe.
  await client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
}

export const deleteObject = (...args: Parameters<typeof deleteObjectUntimed>): ReturnType<typeof deleteObjectUntimed> =>
  timed("s3_delete", () => deleteObjectUntimed(...args));
