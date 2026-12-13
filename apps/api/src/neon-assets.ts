import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import type { AssetStore } from "./asset-store.js";

export function neonAssets(
  bucket: string,
  client = new S3Client({
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 3,
  }),
): AssetStore {
  const keyOf = (key: string) => {
    if (!/^(?:proof-)?[a-f0-9-]+\.webp$/.test(key))
      throw new Error("Invalid private asset key.");
    return "accadio/" + key;
  };
  return {
    async write(key, bytes) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: keyOf(key),
          Body: bytes,
          ContentType: "image/webp",
          CacheControl: "private, no-store",
          IfNoneMatch: "*",
        }),
      );
    },
    async read(key) {
      const result = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: keyOf(key) }),
      );
      if (!result.Body) throw new Error("Private photo unavailable.");
      return Buffer.from(await result.Body.transformToByteArray());
    },
    async remove(key) {
      await client.send(
        new DeleteObjectCommand({ Bucket: bucket, Key: keyOf(key) }),
      );
    },
  };
}
