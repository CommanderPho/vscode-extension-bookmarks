export type RegistrySource = 'marketplace' | 'openvsx' | 'local';

export type RegistryQueryMode = 'marketplace' | 'openvsx' | 'both';

export type SortMode = 'relevance' | 'installs' | 'rating' | 'updated' | 'published';

export interface TagNode {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: string;
}

export interface ExtensionSummary {
  id: string;
  displayName: string;
  publisher: string;
  shortDescription: string;
  iconUrl?: string;
  version?: string;
  source: RegistrySource;
  installCount?: number;
  rating?: number;
  ratingCount?: number;
  lastUpdated?: string;
  publishedDate?: string;
  readmeUrl?: string;
  repositoryUrl?: string;
  homepageUrl?: string;
  license?: string;
  categories?: string[];
  marketplaceTags?: string[];
}

export interface ExtensionRecord {
  id: string;
  displayName: string;
  publisher: string;
  shortDescription: string;
  iconUrl?: string;
  version?: string;
  source: RegistrySource;
  bookmarked: boolean;
  tagIds: string[];
  note: string;
  updatedAt: string;
}

export interface StoreData {
  schemaVersion: 1;
  tags: Record<string, TagNode>;
  extensions: Record<string, ExtensionRecord>;
}

export interface TagOption {
  id: string;
  name: string;
  parentId: string | null;
  path: string;
  depth: number;
}

export interface SearchResult {
  items: ExtensionSummary[];
  hasMore: boolean;
  errors: string[];
}

export function normalizeExtId(id: string): string {
  return id.trim().toLowerCase();
}
