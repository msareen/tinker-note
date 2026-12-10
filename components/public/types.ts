/** Data the server hands to the public (server-rendered) pages. */

export interface BlogEntryView {
  page_path: string
  title: string
  published_date: string
}

export interface DiscoverCard {
  blogSlug: string
  displayName: string
  postCount: number
}

export interface DiscoverFeedEntry {
  blogSlug: string
  displayName: string
  pagePath: string
  title: string
  publishedDate: string
}

export type PublicPageProps =
  | { page: 'discover'; signedIn: boolean; cards: DiscoverCard[]; feed: DiscoverFeedEntry[] }
  | {
      page: 'blog'
      signedIn: boolean
      blogSlug: string
      blogTitle: string
      entries: BlogEntryView[]
      pageNumber: number
      totalPages: number
    }
  | {
      page: 'post'
      signedIn: boolean
      blogSlug: string
      blogTitle: string
      title: string
      publishedDate: string
      html: string
    }
  | { page: 'share'; title: string; html: string }
