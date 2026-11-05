/**
 * Project identity. `scripts/rename.ts` (F-130) rewrites these values, so nothing else in the
 * codebase may hard-code the project name, npm scope or env prefix at runtime.
 */
export const PACKAGE_NAME = 'project';
export const NPM_SCOPE = '@project';
export const ENV_PREFIX = 'PROJECT_';

/** The newest spec version this library understands. */
export const SPEC_VERSION = '1.0';
