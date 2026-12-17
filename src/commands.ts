import * as vscode from 'vscode';
import { BookmarkStore } from './store';
import { fetchExtensionDetails, getDefaultRegistryMode, getInstalledExtensionsMap } from './registryClient';
import { ExtensionSummary, StoreData, normalizeExtId } from './types';

export async function promptCreateTag(store: BookmarkStore, parentId: string | null = null): Promise<string | undefined> {
  const parentPath = parentId ? store.getTagPath(parentId) : '';
  const input = await vscode.window.showInputBox({
    title: parentId ? `New Nested Tag List under "${parentPath}"` : 'New Tag List',
    prompt: 'Enter a list name, or use "/" to create nested lists (e.g. git-helpers/diff).',
    placeHolder: parentId ? 'sub-list' : 'to-eval',
    validateInput: (value) => (value.trim() ? undefined : 'Name cannot be empty.'),
  });
  if (!input) {
    return undefined;
  }
  const node = await store.ensureTagPath(input, parentId);
  return node.id;
}

export async function promptRenameTag(store: BookmarkStore, tagId: string): Promise<void> {
  const tag = store.getTag(tagId);
  if (!tag) {
    return;
  }
  const input = await vscode.window.showInputBox({
    title: 'Rename Tag List',
    value: tag.name,
    prompt: `Rename "${store.getTagPath(tagId)}"`,
    validateInput: (value) => (value.trim() ? undefined : 'Name cannot be empty.'),
  });
  if (input && input.trim() !== tag.name) {
    await store.renameTag(tagId, input);
  }
}

export async function promptMoveTag(store: BookmarkStore, tagId: string): Promise<void> {
  const tag = store.getTag(tagId);
  if (!tag) {
    return;
  }
  const excluded = store.getDescendantTagIds(tagId);
  excluded.add(tagId);

  const items: Array<vscode.QuickPickItem & { targetParentId: string | null }> = [
    { label: '$(root-folder) (Top Level / Root)', targetParentId: null, description: tag.parentId === null ? 'current' : undefined },
    ...store.getAllTagOptions()
      .filter((opt) => !excluded.has(opt.id))
      .map((opt) => ({
        label: `$(tag) ${opt.path}`,
        targetParentId: opt.id,
        description: tag.parentId === opt.id ? 'current' : undefined,
      })),
  ];

  const picked = await vscode.window.showQuickPick(items, {
    title: `Move "${store.getTagPath(tagId)}" to...`,
    placeHolder: 'Select new parent list',
  });
  if (!picked) {
    return;
  }
  try {
    await store.moveTag(tagId, picked.targetParentId);
  } catch (err) {
    vscode.window.showWarningMessage(err instanceof Error ? err.message : String(err));
  }
}

export async function promptDeleteTag(store: BookmarkStore, tagId: string): Promise<void> {
  const tag = store.getTag(tagId);
  if (!tag) {
    return;
  }
  const path = store.getTagPath(tagId);
  const children = store.getChildTags(tagId);
  if (children.length > 0) {
    const choice = await vscode.window.showWarningMessage(
      `Delete tag list "${path}"? It has ${children.length} nested sub-list(s). Extensions will remain saved if bookmarked, noted, or in other lists.`,
      { modal: true },
      'Delete List & Sub-Lists',
      'Delete Only This List (Keep Sub-Lists)'
    );
    if (choice === 'Delete List & Sub-Lists') {
      await store.deleteTag(tagId, true);
    } else if (choice === 'Delete Only This List (Keep Sub-Lists)') {
      await store.deleteTag(tagId, false);
    }
    return;
  }

  const choice = await vscode.window.showWarningMessage(
    `Delete tag list "${path}"? Extensions will remain saved if bookmarked, noted, or in other lists.`,
    { modal: true },
    'Delete'
  );
  if (choice === 'Delete') {
    await store.deleteTag(tagId, false);
  }
}

interface TagPickItem extends vscode.QuickPickItem {
  tagId?: string;
  createPath?: string;
}

function normalizeTagPathInput(raw: string): string {
  return raw.split('/').map((s) => s.trim()).filter(Boolean).join(' / ');
}

export async function promptEditExtensionTags(store: BookmarkStore, summary: Partial<ExtensionSummary> & { id: string }): Promise<void> {
  const current = store.getExtension(summary.id);
  const selectedIds = new Set(current?.tagIds || []);
  const options = store.getAllTagOptions();
  const existingPaths = new Set(options.map((opt) => opt.path.toLowerCase()));

  const tagItems: TagPickItem[] = options.map((opt) => ({
    label: opt.path,
    tagId: opt.id,
    description: selectedIds.has(opt.id) ? 'assigned' : undefined,
  }));

  const quickPick = vscode.window.createQuickPick<TagPickItem>();
  quickPick.canSelectMany = true;
  quickPick.title = `Tags for ${summary.displayName || summary.id}`;
  quickPick.placeholder = 'Check/uncheck tag lists, or type a new name (use "/" to nest) and press Enter';
  quickPick.items = tagItems;
  quickPick.selectedItems = tagItems.filter((item) => item.tagId && selectedIds.has(item.tagId));

  let currentCreateItem: TagPickItem | undefined;
  let syncingSelection = false;
  let accepted = false;

  await new Promise<void>((resolve, reject) => {
    const disposables: vscode.Disposable[] = [quickPick];

    disposables.push(
      quickPick.onDidChangeSelection((items) => {
        if (syncingSelection) {
          return;
        }
        selectedIds.clear();
        for (const item of items) {
          if (item.tagId) {
            selectedIds.add(item.tagId);
          }
        }
      })
    );

    disposables.push(
      quickPick.onDidChangeValue((value) => {
        const normalized = normalizeTagPathInput(value);
        const nextCreatePath = normalized && !existingPaths.has(normalized.toLowerCase()) ? normalized : undefined;
        if (nextCreatePath === currentCreateItem?.createPath) {
          return;
        }
        currentCreateItem = nextCreatePath
          ? {
              label: `$(plus) Create "${nextCreatePath}"`,
              description: 'Press Enter to create & assign',
              createPath: nextCreatePath,
              alwaysShow: true,
            }
          : undefined;

        syncingSelection = true;
        try {
          quickPick.items = currentCreateItem ? [...tagItems, currentCreateItem] : tagItems;
          quickPick.selectedItems = tagItems.filter((item) => item.tagId && selectedIds.has(item.tagId));
        } finally {
          syncingSelection = false;
        }
      })
    );

    disposables.push(
      quickPick.onDidAccept(async () => {
        if (accepted) {
          return;
        }
        accepted = true;

        const createRequested = Boolean(
          currentCreateItem &&
          (
            quickPick.activeItems.includes(currentCreateItem) ||
            quickPick.selectedItems.includes(currentCreateItem) ||
            quickPick.activeItems.length === 0
          )
        );
        const createPath = createRequested ? currentCreateItem?.createPath : undefined;
        const idsToSave = Array.from(selectedIds);

        quickPick.hide();

        try {
          if (createPath) {
            const node = await store.ensureTagPath(createPath, null);
            idsToSave.push(node.id);
          }
          await store.setExtensionTags(summary, idsToSave);
          resolve();
        } catch (err) {
          reject(err);
        }
      })
    );

    disposables.push(
      quickPick.onDidHide(() => {
        for (const d of disposables) {
          d.dispose();
        }
        if (!accepted) {
          resolve();
        }
      })
    );

    quickPick.show();
  });
}

export async function promptEditExtensionNote(store: BookmarkStore, summary: Partial<ExtensionSummary> & { id: string }): Promise<void> {
  const current = store.getExtension(summary.id);
  const input = await vscode.window.showInputBox({
    title: `Note for ${summary.displayName || summary.id}`,
    prompt: 'Add a short note (leave blank to clear). For multi-line notes, open the extension details panel.',
    value: current?.note || '',
    placeHolder: 'Why you bookmarked or evaluated this extension...',
  });
  if (input === undefined) {
    return;
  }
  await store.setExtensionNote(summary, input);
}

export async function promptAddExtension(store: BookmarkStore, targetTagId: string | null = null): Promise<void> {
  const installed = Array.from(getInstalledExtensionsMap().values())
    .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }));

  const MANUAL_SENTINEL = '__manual_id__';
  const items: Array<vscode.QuickPickItem & { extId: string; summary?: ExtensionSummary }> = [
    {
      label: '$(edit) Enter extension ID manually (e.g. eamodio.gitlens)...',
      extId: MANUAL_SENTINEL,
      alwaysShow: true,
    },
    ...installed.map((ext) => ({
      label: ext.displayName,
      description: ext.id,
      detail: ext.shortDescription,
      extId: ext.id,
      summary: ext,
    })),
  ];

  const picked = await vscode.window.showQuickPick(items, {
    title: targetTagId ? `Add Extension to "${store.getTagPath(targetTagId)}"` : 'Add Extension to Bookmarks / Tag Lists',
    placeHolder: 'Pick an installed extension or enter a publisher.name ID',
  });
  if (!picked) {
    return;
  }

  let summary: (Partial<ExtensionSummary> & { id: string }) | undefined = picked.summary;
  if (picked.extId === MANUAL_SENTINEL) {
    const rawId = await vscode.window.showInputBox({
      title: 'Add Extension by ID',
      prompt: 'Enter the extension identifier (publisher.name)',
      placeHolder: 'eamodio.gitlens',
      validateInput: (val) => (/^[^.\s]+\.[^.\s]+/.test(val.trim()) ? undefined : 'Expected format: publisher.extension-name'),
    });
    if (!rawId) {
      return;
    }
    const id = normalizeExtId(rawId);
    const fetched = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Looking up ${id}...` },
      () => fetchExtensionDetails(id, getDefaultRegistryMode())
    );
    summary = fetched || { id };
  }

  if (!summary) {
    return;
  }

  if (targetTagId) {
    await store.addTagToExtension(summary, targetTagId);
    vscode.window.showInformationMessage(`Added ${summary.displayName || summary.id} to "${store.getTagPath(targetTagId)}".`);
  } else {
    const action = await vscode.window.showQuickPick(
      ['Bookmark Only', 'Choose Tag Lists...'],
      { title: `Save ${summary.displayName || summary.id}` }
    );
    if (action === 'Bookmark Only') {
      const existing = store.getExtension(summary.id);
      if (!existing?.bookmarked) {
        await store.toggleBookmark(summary);
      }
    } else if (action === 'Choose Tag Lists...') {
      await promptEditExtensionTags(store, summary);
    }
  }
}

export async function exportStoreData(store: BookmarkStore): Promise<void> {
  const uri = await vscode.window.showSaveDialog({
    title: 'Export Extension Bookmarks & Tags',
    defaultUri: vscode.Uri.file('vscode-extension-bookmarks.json'),
    filters: { JSON: ['json'] },
  });
  if (!uri) {
    return;
  }
  const content = JSON.stringify(store.getSnapshot(), null, 2);
  await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
  vscode.window.showInformationMessage(`Exported bookmarks & tags to ${uri.fsPath}`);
}

export async function importStoreData(store: BookmarkStore): Promise<void> {
  const uris = await vscode.window.showOpenDialog({
    title: 'Import Extension Bookmarks & Tags',
    canSelectMany: false,
    filters: { JSON: ['json'] },
  });
  if (!uris || uris.length === 0) {
    return;
  }
  const bytes = await vscode.workspace.fs.readFile(uris[0]);
  let parsed: StoreData;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString('utf8')) as StoreData;
  } catch {
    vscode.window.showErrorMessage('Selected file is not valid JSON.');
    return;
  }
  if (!parsed || parsed.schemaVersion !== 1 || !parsed.tags || !parsed.extensions) {
    vscode.window.showErrorMessage('Selected JSON does not match the Extension Bookmarks schema.');
    return;
  }
  const mode = await vscode.window.showQuickPick(
    [
      { label: 'Merge with existing', mode: 'merge' as const },
      { label: 'Replace all existing', mode: 'replace' as const },
    ],
    { title: 'Import Mode' }
  );
  if (!mode) {
    return;
  }
  await store.importData(parsed, mode.mode);
  vscode.window.showInformationMessage(`Imported bookmarks & tags (${mode.mode}).`);
}
