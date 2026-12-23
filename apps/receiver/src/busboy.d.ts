declare module 'busboy' {
  import type { IncomingHttpHeaders } from 'node:http';
  import type { Readable, Writable } from 'node:stream';

  export interface BusboyLimits {
    readonly fieldNameSize?: number;
    readonly fieldSize?: number;
    readonly fields?: number;
    readonly fileSize?: number;
    readonly files?: number;
    readonly parts?: number;
    readonly headerPairs?: number;
  }

  export interface BusboyConfig {
    readonly headers: IncomingHttpHeaders;
    readonly highWaterMark?: number;
    readonly fileHwm?: number;
    readonly defCharset?: string;
    readonly defParamCharset?: string;
    readonly preservePath?: boolean;
    readonly limits?: BusboyLimits;
  }

  export interface FileInfo {
    readonly filename?: string | undefined;
    readonly encoding: string;
    readonly mimeType: string;
  }

  export interface FieldInfo {
    readonly nameTruncated: boolean;
    readonly valueTruncated: boolean;
    readonly encoding: string;
    readonly mimeType: string;
  }

  export interface Busboy extends Writable {
    on(event: 'file', listener: (name: string, stream: Readable, info: FileInfo) => void): this;
    on(event: 'field', listener: (name: string, value: string, info: FieldInfo) => void): this;
    on(event: 'partsLimit' | 'filesLimit' | 'fieldsLimit' | 'close', listener: () => void): this;
    on(event: 'error', listener: (error: unknown) => void): this;
    on(event: string, listener: (...args: unknown[]) => void): this;
  }

  export default function busboy(config: BusboyConfig): Busboy;
}
