/** What an icon is: its name, section, words in both languages, tags and path. */

export type CategoryId =
  | 'voice'
  | 'video'
  | 'chat'
  | 'people'
  | 'nav'
  | 'settings'
  | 'actions'

export interface IconMeta {
  name: string
  category: CategoryId
  fr: string
  en: string
  tags: string[]
  d: string
  evenOdd?: boolean
}
