/**
 * What waits to go to each conversation, beside its words: the files put in, the message answered and the line being
 * rewritten when its window was folded. Kept by the
 * conversation's key (`dm:<id>`, `room:<id>`), never by the field on screen: a file put in for one friend can only
 * leave for that friend, and a bubble opened in Messages finds everything where it was.
 */
export interface WritingDesk<File, Reply, Edit> {
  files: (key: string) => readonly File[]
  add: (key: string, file: File) => void
  /** The files leave with the message: nobody else may send them. */
  take: (key: string) => File[]
  /** One file taken back, or all of them. */
  drop: (key: string, index?: number) => void
  reply: (key: string) => Reply | null
  answer: (key: string, reply: Reply | null) => void
  /** The line that was being rewritten here, put aside until this conversation is on screen again. */
  edit: (key: string) => Edit | null
  rewrite: (key: string, edit: Edit | null) => void
  /** Nothing left for this conversation; for none of them without a key. */
  clear: (key?: string) => void
}

export function writingDesk<File, Reply, Edit>(dropped: (file: File) => void): WritingDesk<File, Reply, Edit> {
  const files = new Map<string, File[]>()
  const replies = new Map<string, Reply>()
  const edits = new Map<string, Edit>()
  const drop = (key: string, index?: number): void => {
    const held = files.get(key) ?? []
    for (const one of index === undefined ? held : held.slice(index, index + 1)) dropped(one)
    const left = index === undefined ? [] : held.filter((_, i) => i !== index)
    if (left.length) files.set(key, left)
    else files.delete(key)
  }
  return {
    files: (key) => files.get(key) ?? [],
    // Nowhere to write, nothing kept: a file without a conversation has no one to go to.
    add: (key, file) => { if (key) files.set(key, [...files.get(key) ?? [], file]) },
    take: (key) => {
      const held = files.get(key) ?? []
      files.delete(key)
      return held
    },
    drop,
    reply: (key) => replies.get(key) ?? null,
    answer: (key, reply) => {
      if (reply && key) replies.set(key, reply)
      else replies.delete(key)
    },
    edit: (key) => edits.get(key) ?? null,
    rewrite: (key, edit) => {
      if (edit && key) edits.set(key, edit)
      else edits.delete(key)
    },
    clear: (key) => {
      for (const one of key === undefined ? [...files.keys()] : [key]) drop(one)
      for (const kept of [replies, edits]) if (key === undefined) kept.clear()
      else kept.delete(key)
    },
  }
}
