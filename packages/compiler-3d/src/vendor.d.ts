declare module 'draco3dgltf' {
  export function createEncoderModule(options?: unknown): Promise<unknown>;
  export function createDecoderModule(options?: unknown): Promise<unknown>;
  const draco3d: { createEncoderModule: typeof createEncoderModule; createDecoderModule: typeof createDecoderModule };
  export default draco3d;
}

declare module 'gltf-validator' {
  export function validateBytes(
    data: Uint8Array,
    options?: Record<string, unknown>,
  ): Promise<{ issues: { numErrors: number; numWarnings: number; messages: { code: string; message: string; severity: number; pointer?: string }[] } }>;
}
