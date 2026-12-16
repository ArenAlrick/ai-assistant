// Encryption for backups that leave this computer (the network folder copy). AES-256-GCM with a
// key made from the user's passphrase by scrypt, streamed so large databases don't sit in memory.
// File layout: "AIABAK1\n" | salt (16) | iv (12) | ciphertext | auth tag (16).
// Without the passphrase an encrypted backup can't be read, by anyone, including us.
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, openSync, readSync, rmSync, statSync } from "node:fs";
import { pipeline } from "node:stream/promises";

const MAGIC = Buffer.from("AIABAK1\n");
const SALT = 16;
const IV = 12;
const TAG = 16;
const HEADER = MAGIC.length + SALT + IV;

export class PassphraseError extends Error {}

function deriveKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(passphrase.normalize("NFC"), salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? reject(e) : resolve(k))));
}

/** True when `file` starts like an encrypted backup. */
export function isEncrypted(file: string): boolean {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(MAGIC.length);
    return readSync(fd, buf, 0, MAGIC.length, 0) === MAGIC.length && buf.equals(MAGIC);
  } finally {
    closeSync(fd);
  }
}

export async function encryptFile(src: string, dst: string, passphrase: string): Promise<void> {
  if (!passphrase) throw new PassphraseError("No backup passphrase is set.");
  const salt = randomBytes(SALT);
  const iv = randomBytes(IV);
  const cipher = createCipheriv("aes-256-gcm", await deriveKey(passphrase, salt), iv);
  const out = createWriteStream(dst, { mode: 0o600 });
  out.write(Buffer.concat([MAGIC, salt, iv]));
  try {
    await pipeline(createReadStream(src), cipher, out, { end: false });
    await new Promise<void>((resolve, reject) => out.end(cipher.getAuthTag(), (e?: Error | null) => (e ? reject(e) : resolve())));
  } catch (e) {
    out.destroy();
    rmSync(dst, { force: true });
    throw e;
  }
}

export async function decryptFile(src: string, dst: string, passphrase: string): Promise<void> {
  const size = statSync(src).size;
  if (size < HEADER + TAG || !isEncrypted(src)) throw new Error("That file isn't an encrypted backup.");
  if (!passphrase) throw new PassphraseError("This backup is encrypted. Enter its passphrase in Settings > Backups > Network folder > Change, then try again.");
  const head = Buffer.alloc(HEADER);
  const tag = Buffer.alloc(TAG);
  const fd = openSync(src, "r");
  try {
    readSync(fd, head, 0, HEADER, 0);
    readSync(fd, tag, 0, TAG, size - TAG);
  } finally {
    closeSync(fd);
  }
  const salt = head.subarray(MAGIC.length, MAGIC.length + SALT);
  const iv = head.subarray(MAGIC.length + SALT);
  const decipher = createDecipheriv("aes-256-gcm", await deriveKey(passphrase, salt), iv);
  decipher.setAuthTag(tag);
  try {
    await pipeline(createReadStream(src, { start: HEADER, end: size - TAG - 1 }), decipher, createWriteStream(dst, { mode: 0o600 }));
  } catch {
    rmSync(dst, { force: true });
    throw new PassphraseError("That backup couldn't be unlocked: the passphrase is different from the one it was made with, or the file is damaged.");
  }
}
