import * as vscode from 'vscode';
import { BookmarkStore } from './store';
import { TagTreeElement, TagTreeProvider } from './tagTreeProvider';
import { DiscoverPanel, DiscoverViewProvider } from './discoverPanel';
import {
  exportStoreData,
  importStoreData,
  promptAddExtension,
  promptCreateTag,
  promptDeleteTag,
  promptEditExtensionNote,
  promptEditExtensionTags,
  promptMoveTag,
  promptRenameTag,
} from './commands';

export function activate(context: vscode.ExtensionContext): void {
  const store = new BookmarkStore(context);
  const treeProvider = new TagTreeProvider(store);

  const treeView = vscode.window.createTreeView('extensionBookmarks.tagLists', {
    treeDataProvider: treeProvider,
    dragAndDropController: treeProvider,
    showCollapseAll: true,
  });

  const reg = (id: string, fn: (...args: any[]) => any) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, fn));

  reg('extensionBookmarks.openDiscover', () => {
    DiscoverPanel.createOrShow(store);
  });

  reg('extensionBookmarks.createRootTag', async () => {
    await promptCreateTag(store, null);
  });

  reg('extensionBookmarks.createChildTag', async (el?: TagTreeElement) => {
    const parentId = el?.kind === 'tag' ? el.tag.id : null;
    await promptCreateTag(store, parentId);
  });

  reg('extensionBookmarks.renameTag', async (el?: TagTreeElement) => {
    if (el?.kind === 'tag') {
      await promptRenameTag(store, el.tag.id);
    }
  });

  reg('extensionBookmarks.moveTag', async (el?: TagTreeElement) => {
    if (el?.kind === 'tag') {
      await promptMoveTag(store, el.tag.id);
    }
  });

  reg('extensionBookmarks.deleteTag', async (el?: TagTreeElement) => {
    if (el?.kind === 'tag') {
      await promptDeleteTag(store, el.tag.id);
    }
  });

  reg('extensionBookmarks.addExtension', async (el?: TagTreeElement) => {
    const targetTagId = el?.kind === 'tag' ? el.tag.id : null;
    await promptAddExtension(store, targetTagId);
  });

  reg('extensionBookmarks.openExtensionDetail', (el?: TagTreeElement) => {
    if (el?.kind === 'extension') {
      DiscoverPanel.createOrShow(store, el.record);
    } else {
      DiscoverPanel.createOrShow(store);
    }
  });

  reg('extensionBookmarks.openNativeMarketplace', async (el?: TagTreeElement) => {
    if (el?.kind === 'extension') {
      await vscode.commands.executeCommand('extension.open', el.record.id);
    }
  });

  reg('extensionBookmarks.editExtensionTags', async (el?: TagTreeElement) => {
    if (el?.kind === 'extension') {
      await promptEditExtensionTags(store, el.record);
    }
  });

  reg('extensionBookmarks.editExtensionNote', async (el?: TagTreeElement) => {
    if (el?.kind === 'extension') {
      await promptEditExtensionNote(store, el.record);
    }
  });

  reg('extensionBookmarks.toggleBookmark', async (el?: TagTreeElement) => {
    if (el?.kind === 'extension') {
      await store.toggleBookmark(el.record);
    }
  });

  reg('extensionBookmarks.removeExtensionFromTag', async (el?: TagTreeElement) => {
    if (el?.kind === 'extension' && el.parentTagId) {
      await store.removeTagFromExtension(el.record.id, el.parentTagId);
    }
  });

  reg('extensionBookmarks.installExtension', async (el?: TagTreeElement) => {
    if (el?.kind === 'extension') {
      await vscode.commands.executeCommand('workbench.extensions.installExtension', el.record.id);
    }
  });

  reg('extensionBookmarks.uninstallExtension', async (el?: TagTreeElement) => {
    if (el?.kind === 'extension') {
      await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', el.record.id);
    }
  });

  reg('extensionBookmarks.refresh', () => {
    treeProvider.refresh();
  });

  reg('extensionBookmarks.exportData', async () => {
    await exportStoreData(store);
  });

  reg('extensionBookmarks.importData', async () => {
    await importStoreData(store);
  });

  const discoverViewProvider = new DiscoverViewProvider(store);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      DiscoverViewProvider.viewType,
      discoverViewProvider,
      { webviewOptions: { retainContextWhenHidden: true } }
    )
  );

  context.subscriptions.push(store, treeProvider, treeView);
}

export function deactivate(): void {
  DiscoverPanel.currentPanel?.dispose();
}
