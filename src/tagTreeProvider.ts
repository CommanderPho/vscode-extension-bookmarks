import * as vscode from 'vscode';
import { BookmarkStore } from './store';
import { isExtensionInstalled } from './registryClient';
import { ExtensionRecord, TagNode } from './types';

export type TagTreeElement =
  | { kind: 'bookmarkedRoot' }
  | { kind: 'allSavedRoot' }
  | { kind: 'tag'; tag: TagNode }
  | { kind: 'extension'; record: ExtensionRecord; parentTagId: string | null; bucket: string };

const MIME_TYPE = 'application/vnd.code.tree.extensionBookmarksTagLists';

export class TagTreeProvider implements vscode.TreeDataProvider<TagTreeElement>, vscode.TreeDragAndDropController<TagTreeElement>, vscode.Disposable {
  public readonly dropMimeTypes = [MIME_TYPE];
  public readonly dragMimeTypes = [MIME_TYPE];

  private readonly _onDidChangeTreeData = new vscode.EventEmitter<TagTreeElement | undefined | void>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly store: BookmarkStore) {
    this.disposables.push(
      this.store.onDidChange(() => this.refresh()),
      vscode.extensions.onDidChange(() => this.refresh()),
      this._onDidChangeTreeData,
    );
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: TagTreeElement): vscode.TreeItem {
    if (element.kind === 'bookmarkedRoot') {
      const count = this.store.getBookmarkedExtensions().length;
      const item = new vscode.TreeItem('Bookmarked', count > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
      item.id = 'virtual:bookmarked';
      item.description = String(count);
      item.iconPath = new vscode.ThemeIcon('star-full');
      item.contextValue = 'virtualRoot';
      return item;
    }

    if (element.kind === 'allSavedRoot') {
      const count = this.store.getAllExtensions().length;
      const item = new vscode.TreeItem('All Saved', vscode.TreeItemCollapsibleState.Collapsed);
      item.id = 'virtual:allSaved';
      item.description = String(count);
      item.iconPath = new vscode.ThemeIcon('library');
      item.contextValue = 'virtualRoot';
      return item;
    }

    if (element.kind === 'tag') {
      const childTags = this.store.getChildTags(element.tag.id);
      const totalCount = this.store.countExtensionsInTag(element.tag.id);
      const hasChildren = childTags.length > 0 || totalCount > 0;
      const item = new vscode.TreeItem(
        element.tag.name,
        hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
      );
      item.id = `tag:${element.tag.id}`;
      item.description = totalCount > 0 ? String(totalCount) : '0';
      item.iconPath = new vscode.ThemeIcon(childTags.length > 0 ? 'folder-library' : 'tag');
      item.contextValue = 'tag';
      item.tooltip = new vscode.MarkdownString(`**${this.store.getTagPath(element.tag.id)}**\n\n${totalCount} extension(s)`);
      return item;
    }

    const rec = element.record;
    const installed = isExtensionInstalled(rec.id);
    const item = new vscode.TreeItem(rec.displayName || rec.id, vscode.TreeItemCollapsibleState.None);
    item.id = `ext:${element.bucket}:${rec.id}`;

    const descParts: string[] = [];
    if (rec.bookmarked && element.parentTagId !== null) {
      descParts.push('★');
    }
    if (installed) {
      descParts.push('installed');
    }
    if (rec.note.trim()) {
      const snippet = rec.note.trim().replace(/\s+/g, ' ').slice(0, 42);
      descParts.push(`“${snippet}${rec.note.trim().length > 42 ? '…' : ''}”`);
    }
    item.description = descParts.join(' · ');
    item.iconPath = new vscode.ThemeIcon(installed ? 'extensions' : 'cloud-download');
    item.contextValue = `extension.${installed ? 'installed' : 'uninstalled'}.${element.parentTagId ? 'inTag' : 'virtual'}`;

    const tip = new vscode.MarkdownString();
    tip.appendMarkdown(`**${rec.displayName}** (\`${rec.id}\`)\n\n`);
    tip.appendMarkdown(installed ? 'Status: **Installed**\n\n' : 'Status: *Not installed*\n\n');
    if (rec.shortDescription) {
      tip.appendMarkdown(`${rec.shortDescription}\n\n`);
    }
    if (rec.tagIds.length > 0) {
      const paths = rec.tagIds.map((id) => `\`${this.store.getTagPath(id)}\``).join(', ');
      tip.appendMarkdown(`Tags: ${paths}\n\n`);
    }
    if (rec.note.trim()) {
      tip.appendMarkdown(`**Note:** ${rec.note.trim()}`);
    }
    item.tooltip = tip;

    item.command = {
      command: 'extensionBookmarks.openExtensionDetail',
      title: 'Open Extension Details',
      arguments: [element],
    };
    return item;
  }

  public getChildren(element?: TagTreeElement): TagTreeElement[] {
    if (!element) {
      const roots: TagTreeElement[] = [
        { kind: 'bookmarkedRoot' },
        ...this.store.getChildTags(null).map((tag): TagTreeElement => ({ kind: 'tag', tag })),
        { kind: 'allSavedRoot' },
      ];
      return roots;
    }

    if (element.kind === 'bookmarkedRoot') {
      return this.store.getBookmarkedExtensions().map((record) => ({
        kind: 'extension',
        record,
        parentTagId: null,
        bucket: 'bookmarked',
      }));
    }

    if (element.kind === 'allSavedRoot') {
      return this.store.getAllExtensions().map((record) => ({
        kind: 'extension',
        record,
        parentTagId: null,
        bucket: 'allSaved',
      }));
    }

    if (element.kind === 'tag') {
      const childTags = this.store.getChildTags(element.tag.id).map((tag): TagTreeElement => ({ kind: 'tag', tag }));
      const directExts = this.store.getExtensionsInTag(element.tag.id, false).map((record): TagTreeElement => ({
        kind: 'extension',
        record,
        parentTagId: element.tag.id,
        bucket: `tag:${element.tag.id}`,
      }));
      return [...childTags, ...directExts];
    }

    return [];
  }

  public handleDrag(source: readonly TagTreeElement[], dataTransfer: vscode.DataTransfer): void {
    const first = source[0];
    if (!first || first.kind === 'bookmarkedRoot' || first.kind === 'allSavedRoot') {
      return;
    }
    dataTransfer.set(MIME_TYPE, new vscode.DataTransferItem(JSON.stringify(first)));
  }

  public async handleDrop(target: TagTreeElement | undefined, dataTransfer: vscode.DataTransfer): Promise<void> {
    const transferItem = dataTransfer.get(MIME_TYPE);
    if (!transferItem) {
      return;
    }
    let dragged: TagTreeElement;
    try {
      dragged = JSON.parse(await transferItem.asString()) as TagTreeElement;
    } catch {
      return;
    }

    if (dragged.kind === 'tag') {
      const newParentId = target?.kind === 'tag' ? target.tag.id : null;
      if (target && target.kind !== 'tag') {
        return;
      }
      try {
        await this.store.moveTag(dragged.tag.id, newParentId);
      } catch (err) {
        vscode.window.showWarningMessage(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (dragged.kind === 'extension' && target?.kind === 'tag') {
      await this.store.addTagToExtension(dragged.record, target.tag.id);
      if (dragged.parentTagId && dragged.parentTagId !== target.tag.id) {
        await this.store.removeTagFromExtension(dragged.record.id, dragged.parentTagId);
      }
    }
  }
}
