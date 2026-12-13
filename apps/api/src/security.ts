import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { hash, verify, Algorithm } from "@node-rs/argon2";
import { z } from "zod";
import { dictionary } from "@zxcvbn-ts/language-common";
const commonPasswords = new Set([
  ...dictionary["passwords-common"],
  "password123456789",
  "123456789012345",
  "qwertyuiopasdfgh",
  "accadio123456789",
  "letmeinletmein123",
  "passwordpassword",
]);
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const secret = () => randomBytes(32).toString("hex");
export const passwordSchema = z
  .string()
  .min(15, "Use at least 15 characters.")
  .max(128, "Use at most 128 characters.")
  .refine(
    (value) =>
      !commonPasswords.has(value.toLowerCase()) && !/^(.)\1+$/.test(value),
    "Choose a less common passphrase.",
  );
export const usernameSchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9._-]{3,64}$/,
    "Use 3–64 letters, numbers, dots, underscores or hyphens.",
  );
export const passwordHash = (value: string) =>
  hash(value, {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
export async function passwordMatches(encoded: string, value: string) {
  try {
    return await verify(encoded, value);
  } catch {
    return false;
  }
}
export function equal(left: string, right: string) {
  const a = Buffer.from(left),
    b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
