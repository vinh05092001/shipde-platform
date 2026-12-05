import { Injectable, Inject, OnModuleDestroy } from '@nestjs/common';
import {
  S3Client,
  HeadBucketCommand,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { type AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';

@Injectable()
export class StorageService implements OnModuleDestroy {
  private client: S3Client | null = null;
  private readonly config: AppConfig;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.config = config;
  }

  getClient(): S3Client {
    if (!this.client) {
      this.client = new S3Client({
        endpoint: this.config.S3_ENDPOINT,
        region: this.config.S3_REGION,
        credentials: {
          accessKeyId: this.config.S3_ACCESS_KEY,
          secretAccessKey: this.config.S3_SECRET_KEY,
        },
        forcePathStyle: this.config.S3_FORCE_PATH_STYLE,
      });
    }
    return this.client;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client) {
      this.client.destroy();
      this.client = null;
    }
  }

  /**
   * Bounded S3 storage readiness check.
   * Executes HeadBucketCommand scoped to the configured bucket with an internal timeout (Finding 9).
   */
  async checkReadiness(timeoutMs = 2000): Promise<'up' | 'down'> {
    try {
      const s3 = this.getClient();
      const checkPromise = s3.send(
        new HeadBucketCommand({
          Bucket: this.config.S3_BUCKET,
        })
      );
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('S3 check timeout')), timeoutMs)
      );

      await Promise.race([checkPromise, timeoutPromise]);
      return 'up';
    } catch {
      return 'down';
    }
  }

  objectPath(key: string): string {
    return `s3://${this.config.S3_BUCKET}/${key}`;
  }

  /**
   * Puts an object into private S3 storage (FEAT-COM-04/06, ADR-005) and returns its storage path.
   * Fails closed: an S3 error is thrown to the caller and never redirected to local disk.
   * `deadlineMs` aborts the whole send (retries included) once it elapses.
   */
  async putObject(
    key: string,
    body: Buffer | Uint8Array | string,
    contentType?: string,
    metadata?: Record<string, string>,
    deadlineMs?: number
  ): Promise<string> {
    await this.getClient().send(
      new PutObjectCommand({
        Bucket: this.config.S3_BUCKET,
        Key: key,
        Body: body,
        ContentType: contentType,
        Metadata: metadata,
      }),
      deadlineMs === undefined ? undefined : { abortSignal: AbortSignal.timeout(deadlineMs) }
    );
    return this.objectPath(key);
  }

  private parseStoragePath(storagePath: string): { bucket: string; key: string } {
    const rest = storagePath.startsWith('s3://') ? storagePath.slice('s3://'.length) : '';
    const idx = rest.indexOf('/');
    if (idx <= 0) {
      throw new Error('Unsupported storage path');
    }
    return { bucket: rest.slice(0, idx), key: rest.slice(idx + 1) };
  }

  /**
   * Reads an object back from private storage (FEAT-COM-04 async processing).
   * The durable import record references the storage path, so asynchronous workers can
   * re-read the exact uploaded bytes without relying on in-memory buffers.
   */
  async getObject(storagePath: string): Promise<Buffer> {
    const parsed = this.parseStoragePath(storagePath);
    const res = await this.getClient().send(
      new GetObjectCommand({ Bucket: parsed.bucket, Key: parsed.key })
    );
    if (!res.Body) {
      throw Object.assign(new Error(`S3 GetObject returned empty body for key ${parsed.key}`), {
        name: 'EmptyObject',
      });
    }
    return Buffer.from(await res.Body.transformToByteArray());
  }

  /**
   * Best-effort compensating delete for storage objects written before a failed
   * durable record commit, so unsuccessful ingestion never accumulates untracked
   * storage objects. Returns true when nothing needed to be deleted or deletion succeeded.
   */
  async discardObject(storagePath: string | null | undefined): Promise<boolean> {
    if (!storagePath) {
      return true;
    }
    try {
      const parsed = this.parseStoragePath(storagePath);
      await this.getClient().send(
        new DeleteObjectCommand({ Bucket: parsed.bucket, Key: parsed.key })
      );
      return true;
    } catch {
      console.error('[StorageService] Object cleanup failed', { code: 'STORAGE_DELETE_ERROR' });
      return false;
    }
  }

  /**
   * Delete object from private S3 bucket.
   */
  async deleteObject(key: string): Promise<void> {
    const s3 = this.getClient();
    await s3.send(
      new DeleteObjectCommand({
        Bucket: this.config.S3_BUCKET,
        Key: key,
      })
    );
  }

  /**
   * Read a private object into memory, at most maxBytes. Returns null when the
   * object is missing or larger than the caller allows; other failures throw.
   * Always reads the configured private bucket, never one named by a stored row.
   */
  async readPrivateObject(key: string, maxBytes: number): Promise<Buffer | null> {
    let res;
    try {
      res = await this.getClient().send(
        new GetObjectCommand({ Bucket: this.config.S3_BUCKET, Key: key })
      );
    } catch (err: any) {
      if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null;
      throw err;
    }
    if (!res.Body || res.ContentLength === undefined || res.ContentLength > maxBytes) {
      (res.Body as { destroy?: () => void } | undefined)?.destroy?.();
      return null;
    }
    return Buffer.from(await res.Body.transformToByteArray());
  }

  /**
   * Check if object exists in S3.
   */
  async headObject(
    key: string
  ): Promise<{ exists: boolean; contentLength?: number; contentType?: string }> {
    try {
      const s3 = this.getClient();
      const res = await s3.send(
        new HeadObjectCommand({
          Bucket: this.config.S3_BUCKET,
          Key: key,
        })
      );
      return {
        exists: true,
        contentLength: res.ContentLength,
        contentType: res.ContentType,
      };
    } catch (err: any) {
      if (err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404) {
        return { exists: false };
      }
      throw err;
    }
  }
}
