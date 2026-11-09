// Packages Pascal's source imports that ship no types.
declare module 'blob-stream';
declare module 'pdfkit';
declare module 'howler' {
  export class Howl {
    constructor(options: Record<string, unknown>);
    [method: string]: any;
  }
  export const Howler: Record<string, any>;
}
