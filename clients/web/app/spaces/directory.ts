/** Public server directory entry returned by `/api/places`. */
export interface PublicPlace {
  slug: string
  name: string
  address: string
  icon?: string
  banner?: string
  about?: string
  online: number
  voice?: number
  members: number
  rooms?: number
  tags?: string[]
  region?: string
}
