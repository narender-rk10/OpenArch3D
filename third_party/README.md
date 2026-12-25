# Third-party backends

Code we run beside the studio but do not own. Each folder is a clone, kept out of git (see `.gitignore`).

## new-era-ai

3D New Era AI, a Rust home editor with a REST API and an MCP server. MIT or Apache-2.0.

    git clone https://github.com/3dneweraai/3d-new-era-ai.git third_party/new-era-ai

Our changes to it go on a branch of that clone (`ours`), so they can be rebased on a new release.
The studio no longer uses it (F-249), and the clone was deleted on 2026-12-23. Our changes are kept as
`.data/new-era-ai-our-changes.patch`, made on release 3.12.1.
