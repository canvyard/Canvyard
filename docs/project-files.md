# Project files

The Files dialog separates two areas:

- **Agent workspace** (`agent-workspace` in API paths) is a protected, read-only browser view of the existing project working
  directory: context, agent instructions, sessions, scripts and other working files.
  Files can be previewed and downloaded. Context remains editable through Project
  settings. The browser does not move or rename files on disk.
- **Project library** (`library` in API paths) holds user documents and reference materials. Users can create folders,
  upload files (up to 25 MB each), preview, download and delete individual files or
  empty folders. Deletion requires confirmation. Uploads never overwrite files.

The library is stored in `<project directory>/library/` and is created on the first
upload or folder creation. If this folder already exists, its contents are retained
and shown as the library. It is omitted from the Agent workspace view. Both top-level
browser folders are protected against deletion and replacement through the API.
This protection applies to the file browser; agents and external tools still use
the project's existing filesystem permissions and working paths.

Agent workspace is a virtual browser namespace, not a physical directory or a migration
of runtime storage. Hidden files and symbolic links remain inaccessible, including
any real `.agents` directory. Existing files outside `library/` appear in the
protected view regardless of who created them. For linked local projects, this
view shows the linked directory; Canvyard-managed context stored elsewhere remains
available through Project settings.

The library's ordinary filesystem layout is available to agents working in the
project. External sources and semantic or graph-based indexing are future work;
uploading a file does not automatically inject its contents into every prompt.

Optional browser verification with synthetic temporary data:

```sh
npm run build
CANVYARD_CHROMIUM_PATH=/path/to/chromium node --import ./apps/daemon/node_modules/tsx/dist/loader.mjs scripts/verify-project-files-ui.mjs
```
