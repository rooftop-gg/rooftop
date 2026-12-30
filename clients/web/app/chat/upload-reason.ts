/** What to tell someone whose file did not go: their file, or us. */
import { UPLOAD_MAX } from '../../../../shared/protocol'
import { isUnchecked, type Refusal } from '../../runtime/upload'
import { t } from '../../words'

/** The words for a refusal, from the server's code, else its status. `picture`: what failed before any answer is the picture's reading. */
export function uploadErrorReason(error: unknown, picture = false): string {
  if (isUnchecked(error)) return t.scanUnavailable
  const { status, code, max } = (error ?? {}) as Partial<Refusal>
  if (code === 'bad_picture') return t.badPicture
  if (code === 'file_empty') return t.fileEmpty
  if (code === 'malware') return t.fileMalware
  if (code === 'active_content') return t.fileActive
  if (code === 'archive_threat') return t.fileLocked
  if (status === 422) return t.fileBlocked
  if (status === 429) return t.tooFastFiles
  if (status === 413) return t.fileTooBig(Math.max(1, Math.round((max ?? UPLOAD_MAX) / 1048576)))
  if (status === 415) return t.badFile
  if (status === 401) return t.cantReach
  if (picture && !status) return t.badPicture
  return t.fileUploadFailed
}
