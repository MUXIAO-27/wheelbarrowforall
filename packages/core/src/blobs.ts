import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const DEFAULT_INLINE_LIMIT_BYTES = 16 * 1024; // ATIF v2.0 16 KiB inline preview rule
export const BROTLI_QUALITY = 6;

const BROTLI_PARAMS = {
  params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
  },
};

export function compressBrotli(input: string | Buffer): Buffer {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return zlib.brotliCompressSync(buf, BROTLI_PARAMS);
}

export function decompressBrotli(buf: Buffer): Buffer {
  return zlib.brotliDecompressSync(buf);
}

function writeBufferAtomic(filePath: string, buf: Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function writeTextBrotli(filePath: string, text: string): void {
  writeBufferAtomic(filePath, compressBrotli(text));
}

export function readTextAuto(filePath: string): string {
  const raw = fs.readFileSync(filePath);
  if (filePath.endsWith('.br')) {
    return decompressBrotli(raw).toString('utf8');
  }
  if (filePath.endsWith('.gz')) {
    return zlib.gunzipSync(raw).toString('utf8');
  }
  return raw.toString('utf8');
}

export class BlobStore {
  private readonly baseDir: string;

  constructor(dataDir: string) {
    this.baseDir = path.join(dataDir, 'blobs', 'sha256');
  }

  private filePathForHash(hash: string): string {
    return path.join(this.baseDir, hash.slice(0, 2), hash);
  }

  private brPathForHash(hash: string): string {
    return path.join(this.baseDir, hash.slice(0, 2), `${hash}.br`);
  }

  put(content: string | Buffer): string {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    // Always hash the UNCOMPRESSED bytes so sha256:<hash> references remain invariant!
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    const brPath = this.brPathForHash(hash);
    const rawPath = this.filePathForHash(hash);
    if (!fs.existsSync(brPath)) {
      writeBufferAtomic(brPath, compressBrotli(buf));
    }
    if (fs.existsSync(rawPath)) {
      try {
        fs.rmSync(rawPath, { force: true });
      } catch {
        // ignore if locked
      }
    }
    return `sha256:${hash}`;
  }

  get(ref: string): string | null {
    const hash = ref.startsWith('sha256:') ? ref.slice(7) : ref;
    if (!/^[a-f0-9]{64}$/i.test(hash)) return null;
    const brPath = this.brPathForHash(hash);
    if (fs.existsSync(brPath)) {
      return decompressBrotli(fs.readFileSync(brPath)).toString('utf8');
    }
    const rawPath = this.filePathForHash(hash);
    if (fs.existsSync(rawPath)) {
      return fs.readFileSync(rawPath, 'utf8');
    }
    return null;
  }

  has(ref: string): boolean {
    const hash = ref.startsWith('sha256:') ? ref.slice(7) : ref;
    if (!/^[a-f0-9]{64}$/i.test(hash)) return false;
    return fs.existsSync(this.brPathForHash(hash)) || fs.existsSync(this.filePathForHash(hash));
  }

  compactBlobs(): { converted: number; bytesBefore: number; bytesAfter: number } {
    if (!fs.existsSync(this.baseDir)) {
      return { converted: 0, bytesBefore: 0, bytesAfter: 0 };
    }
    let converted = 0;
    let bytesBefore = 0;
    let bytesAfter = 0;
    for (const prefixEntry of fs.readdirSync(this.baseDir, { withFileTypes: true })) {
      if (!prefixEntry.isDirectory()) continue;
      const prefixDir = path.join(this.baseDir, prefixEntry.name);
      for (const fileEntry of fs.readdirSync(prefixDir, { withFileTypes: true })) {
        if (!fileEntry.isFile()) continue;
        const full = path.join(prefixDir, fileEntry.name);
        if (fileEntry.name.endsWith('.tmp') || fileEntry.name.includes('.tmp.')) continue;
        if (fileEntry.name.endsWith('.br')) {
          const sz = fs.statSync(full).size;
          bytesBefore += sz;
          bytesAfter += sz;
          continue;
        }
        const hash = fileEntry.name.toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(hash)) continue;
        const rawBuf = fs.readFileSync(full);
        bytesBefore += rawBuf.byteLength;
        const brPath = `${full}.br`;
        if (!fs.existsSync(brPath)) {
          const compressed = compressBrotli(rawBuf);
          writeBufferAtomic(brPath, compressed);
          const verifyHash = crypto
            .createHash('sha256')
            .update(decompressBrotli(fs.readFileSync(brPath)))
            .digest('hex');
          if (verifyHash !== hash) {
            fs.rmSync(brPath, { force: true });
            bytesAfter += rawBuf.byteLength;
            continue;
          }
          bytesAfter += fs.statSync(brPath).size;
          fs.rmSync(full, { force: true });
          converted += 1;
        } else {
          // Verify existing .br file matches hash before removing redundant raw file
          try {
            const verifyHash = crypto
              .createHash('sha256')
              .update(decompressBrotli(fs.readFileSync(brPath)))
              .digest('hex');
            if (verifyHash === hash) {
              fs.rmSync(full, { force: true });
              converted += 1;
            }
          } catch {
            // keep raw if .br is unreadable
          }
        }
      }
    }
    return { converted, bytesBefore, bytesAfter };
  }

  inlineOrBlob(
    content: string,
    maxInlineBytes = DEFAULT_INLINE_LIMIT_BYTES
  ): { preview: string; blobRef?: string } {
    const buf = Buffer.from(content, 'utf8');
    if (buf.byteLength <= maxInlineBytes) {
      return { preview: content };
    }
    const blobRef = this.put(buf);
    // Walk backward if cut lands inside a multi-byte UTF-8 sequence (continuation bytes: 10xxxxxx)
    let cut = maxInlineBytes;
    while (cut > 0 && (buf[cut] & 0xc0) === 0x80) {
      cut -= 1;
    }
    const preview = buf.subarray(0, cut).toString('utf8');
    return { preview, blobRef };
  }
}

export function sha256Text(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}
