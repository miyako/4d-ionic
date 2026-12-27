import { FourDProtocolError } from '../errors';
import { isObject } from '../protocol';
import type { RestClient } from '../client/rest';
import type { TransferProgress } from '../transport/types';

/** Assign to a picture or blob attribute, then save the entity. */
export class UploadRef {
  constructor(readonly ID: string) {}
  toJSON(): { ID: string } { return { ID: this.ID }; }
}

export interface MediaContent { bytes: Uint8Array; contentType: string }
export interface TransferOptions { signal?: AbortSignal; onProgress?: (p: TransferProgress) => void; timeoutMs?: number }
export type UploadData = Uint8Array | ArrayBuffer | Blob;

/** Lazy picture or blob. Bytes are fetched through the authenticated transport, never by `<img src>`. */
export class MediaResource {
  readonly contentType?: string;
  readonly width?: number;
  readonly height?: number;
  readonly kind: 'image' | 'blob';

  constructor(private readonly rest: RestClient, readonly uri: string, info: Record<string, unknown> = {}) {
    this.kind = info['image'] === true ? 'image' : 'blob';
    if (typeof info['mediatype'] === 'string') this.contentType = info['mediatype'];
    if (typeof info['width'] === 'number') this.width = info['width'];
    if (typeof info['height'] === 'number') this.height = info['height'];
  }

  /** @param options.format picture conversion, e.g. `image/jpeg`; the default keeps the stored format. */
  async load(options: TransferOptions & { format?: string } = {}): Promise<MediaContent | null> {
    let url = this.rest.uri.resolve(this.uri);
    if (options.format) {
      const parsed = new URL(url);
      parsed.searchParams.set('$imageformat', options.format);
      url = parsed.toString().replace(/%24/g, '$');
    }
    const response = await this.rest.request<Uint8Array>(url, { ...options, responseType: 'binary' });
    const contentType = response.headers['content-type'];
    // For a null picture 4D answers 200 with a small JSON body and no content type.
    if (!contentType) return null;
    return { bytes: response.body, contentType };
  }

  /** Keeps signed-in content out of accidental JSON dumps. */
  toJSON(): Record<string, unknown> { return { kind: this.kind, contentType: this.contentType }; }
}

export class MediaClient {
  constructor(private readonly rest: RestClient) {}

  uploadPicture(data: UploadData, options: TransferOptions & { contentType?: string } = {}): Promise<UploadRef> {
    return this.upload(data, { $rawPict: true }, options);
  }

  uploadBlob(data: UploadData, options: TransferOptions & { contentType?: string } = {}): Promise<UploadRef> {
    return this.upload(data, { $binary: true }, options);
  }

  private async upload(data: UploadData, query: Record<string, boolean>, options: TransferOptions & { contentType?: string }): Promise<UploadRef> {
    const blob = typeof Blob !== 'undefined' && data instanceof Blob;
    const body = blob ? new Uint8Array(await data.arrayBuffer()) : data instanceof ArrayBuffer ? new Uint8Array(data) : data;
    const type = options.contentType ?? ((blob && data.type) || 'application/octet-stream');
    const answer = await this.rest.json(this.rest.uri.upload(query), {
      method: 'POST', body, headers: { 'Content-Type': type }, signal: options.signal, onProgress: options.onProgress, timeoutMs: options.timeoutMs,
    });
    const id = isObject(answer) ? answer['ID'] : undefined;
    if (typeof id !== 'string') throw new FourDProtocolError('The upload returned no ID', { response: answer });
    return new UploadRef(id);
  }
}
