/**
 * Project identity. `scripts/rename.ts` (F-130) rewrites these values, so nothing else in the
 * codebase may hard-code the project name, npm scope or env prefix at runtime.
 */
export const PACKAGE_NAME = 'openarch3d';
export const NPM_SCOPE = '@openarch3d';
export const ENV_PREFIX = 'OPENARCH3D_';

/** The newest spec version this library understands. */
export const SPEC_VERSION = '2.0';
