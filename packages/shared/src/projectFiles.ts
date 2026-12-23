export interface ProjectFileEntry {
  name: string
  path: string
  directory: boolean
  size: number
  readOnly: boolean
}

export interface ProjectFilesResponse {
  path: string
  entries: ProjectFileEntry[]
  readOnly: boolean
}

export const PROJECT_FILE_UPLOAD_LIMIT = 25 * 1024 * 1024
