import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { ExtensionRecord, ExtensionSummary, StoreData, TagNode, TagOption, normalizeExtId } from './types';

const STORAGE_KEY = 'extensionBookmarks.store.v1';

const DEFAULT_TAG_NAMES = ['to-eval', 'git-helpers', 'eval-bad'];

function createDefaultStore(): StoreData {
  const now = new Date().toISOString();
  const tags: Record<string, TagNode> = {};
  for (const name of DEFAULT_TAG_NAMES) {
    const id = `tag_${name}`;
    tags[id] = { id, name, parentId: null, createdAt: now };
  }
  return { schemaVersion: 1, tags, extensions: {} };
}

export class BookmarkStore implements vscode.Disposable {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  public readonly onDidChange = this._onDidChange.event;
  private data: StoreData;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.context.globalState.setKeysForSync([STORAGE_KEY]);
    const saved = this.context.globalState.get<StoreData>(STORAGE_KEY);
    if (saved && saved.schemaVersion === 1 && saved.tags && saved.extensions) {
      this.data = this.sanitize(saved);
    } else {
      this.data = createDefaultStore();
      void this.persist(false);
    }
  }

  public dispose(): void {
    this._onDidChange.dispose();
  }

  private sanitize(raw: StoreData): StoreData {
    const tags: Record<string, TagNode> = {};
    for (const [id, tag] of Object.entries(raw.tags)) {
      if (tag && typeof tag.name === 'string' && tag.name.trim()) {
        tags[id] = {
          id,
          name: tag.name.trim(),
          parentId: typeof tag.parentId === 'string' && tag.parentId !== id ? tag.parentId : null,
          createdAt: typeof tag.createdAt === 'string' ? tag.createdAt : new Date().toISOString(),
        };
      }
    }
    for (const tag of Object.values(tags)) {
      if (tag.parentId && !tags[tag.parentId]) {
        tag.parentId = null;
      }
    }
    const extensions: Record<string, ExtensionRecord> = {};
    for (const [rawId, rec] of Object.entries(raw.extensions)) {
      const id = normalizeExtId(rec?.id || rawId);
      if (!id) {
        continue;
      }
      const tagIds = Array.isArray(rec.tagIds) ? Array.from(new Set(rec.tagIds.filter((t) => Boolean(tags[t])))) : [];
      extensions[id] = {
        id,
        displayName: rec.displayName || id,
        publisher: rec.publisher || id.split('.')[0] || '',
        shortDescription: rec.shortDescription || '',
        iconUrl: rec.iconUrl,
        version: rec.version,
        source: rec.source || 'marketplace',
        bookmarked: Boolean(rec.bookmarked),
        tagIds,
        note: typeof rec.note === 'string' ? rec.note : '',
        updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString(),
      };
    }
    return { schemaVersion: 1, tags, extensions };
  }

  private async persist(emit = true): Promise<void> {
    await this.context.globalState.update(STORAGE_KEY, this.data);
    if (emit) {
      this._onDidChange.fire();
    }
  }

  public getSnapshot(): StoreData {
    return JSON.parse(JSON.stringify(this.data)) as StoreData;
  }

  public getTag(tagId: string): TagNode | undefined {
    return this.data.tags[tagId];
  }

  public getChildTags(parentId: string | null): TagNode[] {
    return Object.values(this.data.tags)
      .filter((t) => t.parentId === parentId)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  public getTagPath(tagId: string): string {
    const parts: string[] = [];
    const seen = new Set<string>();
    let current: TagNode | undefined = this.data.tags[tagId];
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      parts.unshift(current.name);
      current = current.parentId ? this.data.tags[current.parentId] : undefined;
    }
    return parts.join(' / ');
  }

  public getAllTagOptions(): TagOption[] {
    const result: TagOption[] = [];
    const visit = (parentId: string | null, depth: number) => {
      for (const tag of this.getChildTags(parentId)) {
        result.push({
          id: tag.id,
          name: tag.name,
          parentId: tag.parentId,
          path: this.getTagPath(tag.id),
          depth,
        });
        visit(tag.id, depth + 1);
      }
    };
    visit(null, 0);
    return result;
  }

  public getDescendantTagIds(tagId: string): Set<string> {
    const ids = new Set<string>();
    const stack = [tagId];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const child of this.getChildTags(current)) {
        if (!ids.has(child.id)) {
          ids.add(child.id);
          stack.push(child.id);
        }
      }
    }
    return ids;
  }

  public async createTag(name: string, parentId: string | null = null): Promise<TagNode> {
    const clean = name.trim();
    if (!clean) {
      throw new Error('Tag name cannot be empty.');
    }
    const existing = this.getChildTags(parentId).find((t) => t.name.toLowerCase() === clean.toLowerCase());
    if (existing) {
      return existing;
    }
    const id = `tag_${crypto.randomUUID().slice(0, 8)}`;
    const node: TagNode = {
      id,
      name: clean,
      parentId: parentId && this.data.tags[parentId] ? parentId : null,
      createdAt: new Date().toISOString(),
    };
    this.data.tags[id] = node;
    await this.persist();
    return node;
  }

  /** Creates/resolves a slash-separated nested path such as "git-helpers/diff". */
  public async ensureTagPath(rawPath: string, baseParentId: string | null = null): Promise<TagNode> {
    const segments = rawPath.split('/').map((s) => s.trim()).filter(Boolean);
    if (segments.length === 0) {
      throw new Error('Tag path cannot be empty.');
    }
    let parentId = baseParentId;
    let last!: TagNode;
    for (const seg of segments) {
      last = await this.createTag(seg, parentId);
      parentId = last.id;
    }
    return last;
  }

  public async renameTag(tagId: string, newName: string): Promise<void> {
    const tag = this.data.tags[tagId];
    const clean = newName.trim();
    if (!tag || !clean) {
      return;
    }
    tag.name = clean;
    await this.persist();
  }

  public async moveTag(tagId: string, newParentId: string | null): Promise<void> {
    const tag = this.data.tags[tagId];
    if (!tag) {
      return;
    }
    if (newParentId === tagId) {
      return;
    }
    if (newParentId && this.getDescendantTagIds(tagId).has(newParentId)) {
      throw new Error('Cannot move a tag list into one of its own descendants.');
    }
    tag.parentId = newParentId && this.data.tags[newParentId] ? newParentId : null;
    await this.persist();
  }

  public async deleteTag(tagId: string, deleteChildren: boolean): Promise<void> {
    const tag = this.data.tags[tagId];
    if (!tag) {
      return;
    }
    const toRemove = new Set<string>([tagId]);
    if (deleteChildren) {
      for (const childId of this.getDescendantTagIds(tagId)) {
        toRemove.add(childId);
      }
    } else {
      for (const child of this.getChildTags(tagId)) {
        child.parentId = tag.parentId;
      }
    }
    for (const id of toRemove) {
      delete this.data.tags[id];
    }
    for (const rec of Object.values(this.data.extensions)) {
      rec.tagIds = rec.tagIds.filter((id) => !toRemove.has(id));
    }
    this.pruneEmptyRecords();
    await this.persist();
  }

  public getExtension(rawId: string): ExtensionRecord | undefined {
    return this.data.extensions[normalizeExtId(rawId)];
  }

  public getAllExtensions(): ExtensionRecord[] {
    return Object.values(this.data.extensions).sort((a, b) =>
      a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' })
    );
  }

  public getBookmarkedExtensions(): ExtensionRecord[] {
    return this.getAllExtensions().filter((r) => r.bookmarked);
  }

  public getExtensionsInTag(tagId: string, includeDescendants = false): ExtensionRecord[] {
    const allowed = includeDescendants ? new Set([tagId, ...this.getDescendantTagIds(tagId)]) : new Set([tagId]);
    return this.getAllExtensions().filter((r) => r.tagIds.some((id) => allowed.has(id)));
  }

  public countExtensionsInTag(tagId: string): number {
    return this.getExtensionsInTag(tagId, true).length;
  }

  private ensureRecord(summary: Partial<ExtensionSummary> & { id: string }): ExtensionRecord {
    const id = normalizeExtId(summary.id);
    const existing = this.data.extensions[id];
    if (existing) {
      if (summary.displayName) { existing.displayName = summary.displayName; }
      if (summary.publisher) { existing.publisher = summary.publisher; }
      if (summary.shortDescription !== undefined && summary.shortDescription !== '') { existing.shortDescription = summary.shortDescription; }
      if (summary.iconUrl) { existing.iconUrl = summary.iconUrl; }
      if (summary.version) { existing.version = summary.version; }
      if (summary.source && existing.source === 'local') { existing.source = summary.source; }
      return existing;
    }
    const created: ExtensionRecord = {
      id,
      displayName: summary.displayName || id,
      publisher: summary.publisher || id.split('.')[0] || '',
      shortDescription: summary.shortDescription || '',
      iconUrl: summary.iconUrl,
      version: summary.version,
      source: summary.source || 'marketplace',
      bookmarked: false,
      tagIds: [],
      note: '',
      updatedAt: new Date().toISOString(),
    };
    this.data.extensions[id] = created;
    return created;
  }

  private pruneEmptyRecords(): void {
    for (const [id, rec] of Object.entries(this.data.extensions)) {
      if (!rec.bookmarked && rec.tagIds.length === 0 && !rec.note.trim()) {
        delete this.data.extensions[id];
      }
    }
  }

  public async toggleBookmark(summary: Partial<ExtensionSummary> & { id: string }): Promise<boolean> {
    const rec = this.ensureRecord(summary);
    rec.bookmarked = !rec.bookmarked;
    rec.updatedAt = new Date().toISOString();
    const state = rec.bookmarked;
    this.pruneEmptyRecords();
    await this.persist();
    return state;
  }

  public async setExtensionTags(summary: Partial<ExtensionSummary> & { id: string }, tagIds: string[]): Promise<void> {
    const rec = this.ensureRecord(summary);
    rec.tagIds = Array.from(new Set(tagIds.filter((t) => Boolean(this.data.tags[t]))));
    rec.updatedAt = new Date().toISOString();
    this.pruneEmptyRecords();
    await this.persist();
  }

  public async addTagToExtension(summary: Partial<ExtensionSummary> & { id: string }, tagId: string): Promise<void> {
    if (!this.data.tags[tagId]) {
      return;
    }
    const rec = this.ensureRecord(summary);
    if (!rec.tagIds.includes(tagId)) {
      rec.tagIds.push(tagId);
      rec.updatedAt = new Date().toISOString();
      await this.persist();
    }
  }

  public async removeTagFromExtension(rawId: string, tagId: string): Promise<void> {
    const rec = this.getExtension(rawId);
    if (!rec) {
      return;
    }
    rec.tagIds = rec.tagIds.filter((id) => id !== tagId);
    rec.updatedAt = new Date().toISOString();
    this.pruneEmptyRecords();
    await this.persist();
  }

  public async setExtensionNote(summary: Partial<ExtensionSummary> & { id: string }, note: string): Promise<void> {
    const rec = this.ensureRecord(summary);
    rec.note = note;
    rec.updatedAt = new Date().toISOString();
    this.pruneEmptyRecords();
    await this.persist();
  }

  public async importData(incoming: StoreData, mode: 'merge' | 'replace'): Promise<void> {
    const cleaned = this.sanitize(incoming);
    if (mode === 'replace') {
      this.data = cleaned;
      await this.persist();
      return;
    }
    for (const [id, tag] of Object.entries(cleaned.tags)) {
      if (!this.data.tags[id]) {
        this.data.tags[id] = tag;
      }
    }
    for (const [id, rec] of Object.entries(cleaned.extensions)) {
      const existing = this.data.extensions[id];
      if (!existing) {
        this.data.extensions[id] = rec;
      } else {
        existing.bookmarked = existing.bookmarked || rec.bookmarked;
        existing.tagIds = Array.from(new Set([...existing.tagIds, ...rec.tagIds]));
        if (!existing.note.trim() && rec.note.trim()) {
          existing.note = rec.note;
        }
        existing.updatedAt = new Date().toISOString();
      }
    }
    this.data = this.sanitize(this.data);
    await this.persist();
  }
}
