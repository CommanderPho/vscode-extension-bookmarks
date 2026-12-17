import * as vscode from 'vscode';
import { ExtensionSummary, RegistryQueryMode, SearchResult, SortMode, normalizeExtId } from './types';

const MARKETPLACE_QUERY_URL = 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery';
const OPENVSX_API_BASE = 'https://open-vsx.org/api';

// IncludeFiles (2) | IncludeCategoryAndTags (4) | IncludeVersionProperties (16) | IncludeAssetUri (128) | IncludeStatistics (256) | IncludeLatestVersionOnly (512)
const MARKETPLACE_FLAGS = 2 | 4 | 16 | 128 | 256 | 512;

export function getDefaultRegistryMode(): RegistryQueryMode {
  const configured = vscode.workspace.getConfiguration('extensionBookmarks').get<string>('defaultRegistry', 'auto');
  if (configured === 'marketplace' || configured === 'openvsx' || configured === 'both') {
    return configured;
  }
  const appName = vscode.env.appName.toLowerCase();
  if (appName.includes('cursor') || appName.includes('vscodium') || appName.includes('windsurf')) {
    return 'openvsx';
  }
  return 'marketplace';
}

export function getPageSize(): number {
  return vscode.workspace.getConfiguration('extensionBookmarks').get<number>('pageSize', 24);
}

export function getInstalledExtensionsMap(): Map<string, ExtensionSummary> {
  const map = new Map<string, ExtensionSummary>();
  for (const ext of vscode.extensions.all) {
    if (ext.packageJSON?.isBuiltin) {
      continue;
    }
    const id = normalizeExtId(ext.id);
    const pkg = ext.packageJSON || {};
    map.set(id, {
      id,
      displayName: pkg.displayName || pkg.name || ext.id,
      publisher: pkg.publisher || ext.id.split('.')[0] || '',
      shortDescription: pkg.description || '',
      version: pkg.version,
      source: 'local',
      categories: Array.isArray(pkg.categories) ? pkg.categories : undefined,
      repositoryUrl: typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url,
      homepageUrl: pkg.homepage,
      license: pkg.license,
    });
  }
  return map;
}

export function isExtensionInstalled(rawId: string): boolean {
  const target = normalizeExtId(rawId);
  return vscode.extensions.all.some((ext) => !ext.packageJSON?.isBuiltin && normalizeExtId(ext.id) === target);
}

function mapMarketplaceSort(sort: SortMode, hasQuery: boolean): number {
  switch (sort) {
    case 'installs': return 4;
    case 'rating': return 12;
    case 'updated': return 1;
    case 'published': return 10;
    case 'relevance':
    default:
      return hasQuery ? 0 : 4;
  }
}

function mapOpenVsxSort(sort: SortMode, hasQuery: boolean): string {
  switch (sort) {
    case 'installs': return 'downloadCount';
    case 'rating': return 'averageRating';
    case 'updated':
    case 'published': return 'timestamp';
    case 'relevance':
    default:
      return hasQuery ? 'relevance' : 'downloadCount';
  }
}

interface MpRawExtension {
  publisher?: { publisherName?: string; displayName?: string };
  extensionName?: string;
  displayName?: string;
  shortDescription?: string;
  lastUpdated?: string;
  publishedDate?: string;
  categories?: string[];
  tags?: string[];
  versions?: Array<{
    version?: string;
    files?: Array<{ assetType?: string; source?: string }>;
    properties?: Array<{ key?: string; value?: string }>;
  }>;
  statistics?: Array<{ statisticName?: string; value?: number }>;
}

function parseMarketplaceExtension(raw: MpRawExtension): ExtensionSummary | null {
  const pubName = raw.publisher?.publisherName;
  const extName = raw.extensionName;
  if (!pubName || !extName) {
    return null;
  }
  const latest = raw.versions?.[0];
  const files = latest?.files || [];
  const props = latest?.properties || [];
  const stats = raw.statistics || [];

  const getFile = (type: string) => files.find((f) => f.assetType === type)?.source;
  const getProp = (key: string) => props.find((p) => p.key === key)?.value;
  const getStat = (name: string) => stats.find((s) => s.statisticName === name)?.value;

  return {
    id: normalizeExtId(`${pubName}.${extName}`),
    displayName: raw.displayName || extName,
    publisher: raw.publisher?.displayName || pubName,
    shortDescription: raw.shortDescription || '',
    iconUrl: getFile('Microsoft.VisualStudio.Services.Icons.Default') || getFile('Microsoft.VisualStudio.Services.Icons.Small'),
    readmeUrl: getFile('Microsoft.VisualStudio.Services.Content.Details'),
    version: latest?.version,
    source: 'marketplace',
    installCount: getStat('install'),
    rating: getStat('averagerating') ?? getStat('weightedRating'),
    ratingCount: getStat('ratingcount'),
    lastUpdated: raw.lastUpdated,
    publishedDate: raw.publishedDate,
    repositoryUrl: getProp('Microsoft.VisualStudio.Services.Links.Source') || getProp('Microsoft.VisualStudio.Services.Links.GitHub'),
    homepageUrl: getProp('Microsoft.VisualStudio.Services.Links.Learn') || getProp('Microsoft.VisualStudio.Services.Links.Getstarted'),
    license: getProp('Microsoft.VisualStudio.Code.License'),
    categories: raw.categories,
    marketplaceTags: raw.tags,
  };
}

interface OvxRawExtension {
  namespace?: string;
  name?: string;
  displayName?: string;
  description?: string;
  version?: string;
  downloadCount?: number;
  averageRating?: number;
  reviewCount?: number;
  timestamp?: string;
  license?: string;
  repository?: string;
  homepage?: string;
  categories?: string[];
  tags?: string[];
  files?: { icon?: string; readme?: string };
}

function parseOpenVsxExtension(raw: OvxRawExtension): ExtensionSummary | null {
  if (!raw.namespace || !raw.name) {
    return null;
  }
  return {
    id: normalizeExtId(`${raw.namespace}.${raw.name}`),
    displayName: raw.displayName || raw.name,
    publisher: raw.namespace,
    shortDescription: raw.description || '',
    iconUrl: raw.files?.icon,
    readmeUrl: raw.files?.readme,
    version: raw.version,
    source: 'openvsx',
    installCount: raw.downloadCount,
    rating: raw.averageRating,
    ratingCount: raw.reviewCount,
    lastUpdated: raw.timestamp,
    repositoryUrl: raw.repository,
    homepageUrl: raw.homepage,
    license: raw.license,
    categories: raw.categories,
    marketplaceTags: raw.tags,
  };
}

async function queryMarketplace(query: string, page: number, pageSize: number, sort: SortMode): Promise<ExtensionSummary[]> {
  const criteria: Array<{ filterType: number; value: string }> = [
    { filterType: 8, value: 'Microsoft.VisualStudio.Code' },
    { filterType: 12, value: '4096' },
  ];
  const trimmed = query.trim();
  if (trimmed) {
    criteria.push({ filterType: 10, value: trimmed });
  }
  const body = {
    filters: [{
      criteria,
      pageNumber: page,
      pageSize,
      sortBy: mapMarketplaceSort(sort, Boolean(trimmed)),
      sortOrder: 0,
    }],
    assetTypes: [],
    flags: MARKETPLACE_FLAGS,
  };
  const res = await fetch(MARKETPLACE_QUERY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json;api-version=3.0-preview.1',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`VS Code Marketplace returned HTTP ${res.status}`);
  }
  const json = (await res.json()) as { results?: Array<{ extensions?: MpRawExtension[] }> };
  const rawList = json.results?.[0]?.extensions || [];
  return rawList.map(parseMarketplaceExtension).filter((x): x is ExtensionSummary => x !== null);
}

async function lookupMarketplace(id: string): Promise<ExtensionSummary | null> {
  const body = {
    filters: [{
      criteria: [{ filterType: 7, value: id }],
      pageNumber: 1,
      pageSize: 1,
    }],
    assetTypes: [],
    flags: MARKETPLACE_FLAGS,
  };
  const res = await fetch(MARKETPLACE_QUERY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json;api-version=3.0-preview.1',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    return null;
  }
  const json = (await res.json()) as { results?: Array<{ extensions?: MpRawExtension[] }> };
  const raw = json.results?.[0]?.extensions?.[0];
  return raw ? parseMarketplaceExtension(raw) : null;
}

async function queryOpenVsx(query: string, page: number, pageSize: number, sort: SortMode): Promise<ExtensionSummary[]> {
  const trimmed = query.trim();
  const offset = (page - 1) * pageSize;
  const params = new URLSearchParams({
    size: String(pageSize),
    offset: String(offset),
    sortBy: mapOpenVsxSort(sort, Boolean(trimmed)),
    sortOrder: 'desc',
  });
  if (trimmed) {
    params.set('query', trimmed);
  }
  const res = await fetch(`${OPENVSX_API_BASE}/-/search?${params.toString()}`, {
    headers: { 'Accept': 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Open VSX returned HTTP ${res.status}`);
  }
  const json = (await res.json()) as { extensions?: OvxRawExtension[] };
  return (json.extensions || []).map(parseOpenVsxExtension).filter((x): x is ExtensionSummary => x !== null);
}

async function lookupOpenVsx(id: string): Promise<ExtensionSummary | null> {
  const parts = id.split('.');
  if (parts.length < 2) {
    return null;
  }
  const [namespace, ...rest] = parts;
  const name = rest.join('.');
  const res = await fetch(`${OPENVSX_API_BASE}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`, {
    headers: { 'Accept': 'application/json' },
  });
  if (!res.ok) {
    return null;
  }
  const json = (await res.json()) as OvxRawExtension;
  return parseOpenVsxExtension(json);
}

export async function searchRegistries(query: string, mode: RegistryQueryMode, page: number, sort: SortMode): Promise<SearchResult> {
  const pageSize = getPageSize();
  const errors: string[] = [];
  const items: ExtensionSummary[] = [];
  const seen = new Set<string>();

  const pushUnique = (list: ExtensionSummary[]) => {
    for (const item of list) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
  };

  if (mode === 'marketplace') {
    try {
      const mp = await queryMarketplace(query, page, pageSize, sort);
      pushUnique(mp);
      return { items, hasMore: mp.length >= pageSize, errors };
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
      return { items, hasMore: false, errors };
    }
  }

  if (mode === 'openvsx') {
    try {
      const ovx = await queryOpenVsx(query, page, pageSize, sort);
      pushUnique(ovx);
      return { items, hasMore: ovx.length >= pageSize, errors };
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
      return { items, hasMore: false, errors };
    }
  }

  const [mpRes, ovxRes] = await Promise.allSettled([
    queryMarketplace(query, page, pageSize, sort),
    queryOpenVsx(query, page, pageSize, sort),
  ]);
  let hasMore = false;
  if (mpRes.status === 'fulfilled') {
    pushUnique(mpRes.value);
    if (mpRes.value.length >= pageSize) { hasMore = true; }
  } else {
    errors.push(mpRes.reason instanceof Error ? mpRes.reason.message : String(mpRes.reason));
  }
  if (ovxRes.status === 'fulfilled') {
    pushUnique(ovxRes.value);
    if (ovxRes.value.length >= pageSize) { hasMore = true; }
  } else {
    errors.push(ovxRes.reason instanceof Error ? ovxRes.reason.message : String(ovxRes.reason));
  }
  return { items, hasMore, errors };
}

export async function fetchExtensionDetails(rawId: string, preferredMode: RegistryQueryMode): Promise<ExtensionSummary | null> {
  const id = normalizeExtId(rawId);
  const order: Array<'marketplace' | 'openvsx'> =
    preferredMode === 'openvsx' ? ['openvsx', 'marketplace'] : ['marketplace', 'openvsx'];

  for (const source of order) {
    try {
      const found = source === 'marketplace' ? await lookupMarketplace(id) : await lookupOpenVsx(id);
      if (found) {
        return found;
      }
    } catch {
      // Try next registry
    }
  }
  return getInstalledExtensionsMap().get(id) || null;
}

export async function fetchReadmeText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch README (HTTP ${res.status})`);
  }
  return res.text();
}
