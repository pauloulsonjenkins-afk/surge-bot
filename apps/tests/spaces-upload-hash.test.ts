/**
 * The backup upload is signed with a SHA-256 worked out off the engine's thread (storage/spaces-sync.ts upload): the
 * S3 signer's own hash of the whole database held the thread for 0.8-1.2 s on every backup (29 Nov 2026). Nothing is
 * sent: the request is caught just after it is signed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import type { S3Client } from "@aws-sdk/client-s3";
import { payloadSha256, SpacesSync } from "../src/storage/spaces-sync";

test("the body's SHA-256 is worked out correctly, as hex", async () => {
  const bytes = randomBytes(100_000);
  assert.equal(await payloadSha256(bytes), createHash("sha256").update(bytes).digest("hex"));
  assert.equal(await payloadSha256(new Uint8Array(0)), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});

test("the upload is signed with that hash, given to the signer rather than worked out by it", async () => {
  const sync = new SpacesSync({ bucket: "test-bucket", endpoint: "https://lon1.digitaloceanspaces.com", accessKeyId: "test", secretAccessKey: "test", objectKey: "engine/engine.db" });
  const s3 = (sync as unknown as { s3: S3Client }).s3;
  let headers: Record<string, string> | null = null;
  s3.middlewareStack.addRelativeTo(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (() => async (args: any) => {
      headers = { ...args.request.headers };
      return { output: { $metadata: {} }, response: {} };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any,
    { relation: "after", toMiddleware: "httpSigningMiddleware", name: "catchSignedRequest" },
  );
  const bytes = randomBytes(250_000);
  await sync.upload("engine/engine.db", bytes);
  assert.ok(headers, "the signed request was caught");
  const h = headers as Record<string, string>;
  assert.equal(h["x-amz-content-sha256"], createHash("sha256").update(bytes).digest("hex"));
  assert.match(h["authorization"] ?? "", /SignedHeaders=[^,]*x-amz-content-sha256/, "the hash is part of the signature");
});
