import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ConfigService } from '@nestjs/config';
import { MulterFile } from '../types/multer.types';
import { StorageService } from 'src/types/storage.interface';
import { AppLogger } from 'src/common/logging/app-logger';

@Injectable()
export class SupabaseStorageService implements StorageService {
  private supabase?: SupabaseClient;
  private bucketName?: string;
  private readonly enabled: boolean;

  constructor(private configService: ConfigService) {
    this.enabled =
      this.configService.get<string>('STORAGE_DRIVER') === 'supabase';

    const supabaseUrl = this.configService.get<string>('SUPABASE_URL');
    const supabaseKey = this.configService.get<string>('SUPABASE_KEY');
    const bucketName = this.configService.get<string>('SUPABASE_BUCKET_NAME');

    this.bucketName = bucketName;

    if (!this.enabled) {
      return;
    }

    if (!supabaseUrl || !supabaseKey || !bucketName) {
      throw new Error('Supabase URL and Key and BucketName must be provided');
    }

    // console.log('Supabase Config:', {
    //   url: supabaseUrl,
    //   bucket: this.bucketName,
    //   keyPresent: !!supabaseKey
    // });

    this.supabase = createClient(supabaseUrl, supabaseKey);
    this.initializeBucket();
  }

  /**
   * Initialize bucket if it doesn't exist
   */
  private async initializeBucket() {
    try {
      this.assertEnabled();

      const { data: buckets } = await this.supabase.storage.listBuckets();
      const bucketExists = buckets?.some(
        (bucket) => bucket.name === this.bucketName,
      );

      if (!bucketExists) {
        await this.supabase.storage.createBucket(this.bucketName, {
          public: true,
          fileSizeLimit: 52428800, // 50MB limit
          allowedMimeTypes: [
            'image/*',
            'video/*',
            'audio/*',
            'application/pdf',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'text/*',
          ],
        });
        // console.log(`Bucket '${this.bucketName}' created successfully`);
      } else {
        await this.supabase.storage.updateBucket(this.bucketName, {
          public: true,
          fileSizeLimit: 52428800,
          allowedMimeTypes: [
            'image/*',
            'video/*',
            'audio/*',
            'application/pdf',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'text/*',
          ],
        });
      }
    } catch (error) {
      AppLogger.error('SupabaseStorageService', 'Error initializing bucket');
    }
  }

  /**
   * Upload file to Supabase Storage
   */
  async uploadFile(file: MulterFile, path: string): Promise<string> {
    this.assertEnabled();

    const { error } = await this.supabase.storage
      .from(this.bucketName)
      .upload(path, file.buffer, {
        contentType: file.mimetype || 'application/octet-stream',
        upsert: false,
      });

    if (error) {
      const underlyingError =
        'originalError' in error ? error.originalError : error;
      const cause =
        underlyingError instanceof Error ? underlyingError.cause : undefined;
      const code =
        cause && typeof cause === 'object' && 'code' in cause &&
        typeof cause.code === 'string'
          ? cause.code
          : undefined;
      AppLogger.error('SupabaseStorageService', 'Resource upload failed', {
        errorName: error.name,
        ...(code && { code }),
      });

      if (underlyingError instanceof TypeError) {
        throw new HttpException(
          'File storage is temporarily unreachable. Try uploading again.',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      throw new HttpException(
        `Failed to upload file: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    const { data } = this.supabase.storage
      .from(this.bucketName)
      .getPublicUrl(path);
    return data.publicUrl;
  }

  /**
   * Delete file from Supabase Storage
   */
  async deleteFile(filePath: string): Promise<void> {
    try {
      this.assertEnabled();

      const { error } = await this.supabase.storage
        .from(this.bucketName)
        .remove([this.normalizeStorageKey(filePath)]);

      if (error) {
        throw new HttpException(
          `Failed to delete file: ${error.message}`,
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    } catch (error) {
      throw new HttpException(
        `Failed to delete file: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Get signed URL for private files (expires in 1 hour by default)
   */
  async getSignedUrl(
    filePath: string,
    expiresIn: number = 3600,
  ): Promise<string> {
    try {
      this.assertEnabled();

      const { data, error } = await this.supabase.storage
        .from(this.bucketName)
        .createSignedUrl(this.normalizeStorageKey(filePath), expiresIn);

      if (error) {
        throw new HttpException(
          `Failed to generate signed URL: ${error.message}`,
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }

      return data.signedUrl;
    } catch (error) {
      throw new HttpException(
        `Failed to generate signed URL: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Download file from Supabase Storage
   */
  async downloadFile(filePath: string): Promise<Buffer> {
    try {
      this.assertEnabled();

      const { data, error } = await this.supabase.storage
        .from(this.bucketName)
        .download(this.normalizeStorageKey(filePath));

      if (error) {
        throw new HttpException(
          `Failed to download file: ${error.message}`,
          HttpStatus.NOT_FOUND,
        );
      }

      const arrayBuffer = await data.arrayBuffer();
      return Buffer.from(arrayBuffer);

      // return data;
    } catch (error) {
      throw new HttpException(
        `Failed to download file: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * List files in a directory
   */
  async listFiles(path: string): Promise<any[]> {
    try {
      this.assertEnabled();

      const { data, error } = await this.supabase.storage
        .from(this.bucketName)
        .list(path);

      if (error) {
        throw new HttpException(
          `Failed to list files: ${error.message}`,
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }

      return data;
    } catch (error) {
      throw new HttpException(
        `Failed to list files: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Move/Rename file
   */
  async moveFile(fromPath: string, toPath: string): Promise<void> {
    try {
      this.assertEnabled();

      const { error } = await this.supabase.storage
        .from(this.bucketName)
        .move(
          this.normalizeStorageKey(fromPath),
          this.normalizeStorageKey(toPath),
        );

      if (error) {
        throw new HttpException(
          `Failed to move file: ${error.message}`,
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    } catch (error) {
      throw new HttpException(
        `Failed to move file: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Generate file path with timestamp and sanitization
   */
  generateFilePath(
    projectId: number,
    taskId: number | null,
    filename: string,
  ): string {
    const timestamp = Date.now();
    const sanitizedFilename = filename.replace(/[^a-zA-Z0-9.-]/g, '_');

    if (taskId) {
      return `projects/${projectId}/tasks/${taskId}/resources/${timestamp}_${sanitizedFilename}`;
    }
    return `projects/${projectId}/resources/${timestamp}_${sanitizedFilename}`;
  }

  /**
   * Get file metadata
   */
  async getFileMetadata(filePath: string): Promise<any> {
    try {
      this.assertEnabled();

      const normalizedPath = this.normalizeStorageKey(filePath);

      const { data, error } = await this.supabase.storage
        .from(this.bucketName)
        .list(normalizedPath.split('/').slice(0, -1).join('/'), {
          search: normalizedPath.split('/').pop(),
        });

      if (error || !data || data.length === 0) {
        throw new HttpException('File not found', HttpStatus.NOT_FOUND);
      }

      return data[0];
    } catch (error) {
      throw new HttpException(
        `Failed to get file metadata: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private assertEnabled() {
    if (!this.enabled || !this.supabase || !this.bucketName) {
      throw new HttpException(
        'Supabase storage is not enabled for this environment',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private normalizeStorageKey(filePath: string): string {
    const trimmed = String(filePath || '').trim();
    if (!trimmed) {
      return trimmed;
    }

    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
      return trimmed.replace(/^\/+/, '');
    }

    try {
      const url = new URL(trimmed);
      const marker = `/storage/v1/object/public/${this.bucketName}/`;
      const markerIndex = url.pathname.indexOf(marker);

      if (markerIndex >= 0) {
        return url.pathname
          .slice(markerIndex + marker.length)
          .replace(/^\/+/, '');
      }

      const bucketMarker = `/${this.bucketName}/`;
      const bucketIndex = url.pathname.indexOf(bucketMarker);
      if (bucketIndex >= 0) {
        return url.pathname
          .slice(bucketIndex + bucketMarker.length)
          .replace(/^\/+/, '');
      }
    } catch {
      return trimmed.replace(/^\/+/, '');
    }

    return trimmed.replace(/^\/+/, '');
  }
}
