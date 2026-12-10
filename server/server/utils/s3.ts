import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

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

export async function putObject(key: string, body: Buffer): Promise<void> {
  await client.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body }));
}

export async function getObject(key: string): Promise<Buffer> {
  const res = await client.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  const bytes = await res.Body!.transformToByteArray();
  return Buffer.from(bytes);
}
