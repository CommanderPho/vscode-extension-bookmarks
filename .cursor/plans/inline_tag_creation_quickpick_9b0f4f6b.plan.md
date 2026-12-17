---
name: Inline tag creation QuickPick
overview: Replace the static "Create new tag list..." sentinel and follow-up InputBox in `promptEditExtensionTags` with a `createQuickPick` that creates and assigns a newly typed tag directly on Enter.
todos:
  - id: refactor-tag-quickpick
    content: Refactor `promptEditExtensionTags` in `src/commands.ts` to use `createQuickPick` with inline dynamic tag creation on Enter and no second prompt
    status: completed
  - id: verify-compile
    content: Run `npm run compile` to verify TypeScript build succeeds
    status: completed
isProject: false
---

# Inline Tag Creation in Extension Tag Picker

## Scope
Only `[src/commands.ts](src/commands.ts)` needs to change. All three entry points (`[src/extension.ts](src/extension.ts)`, `[src/discoverPanel.ts](src/discoverPanel.ts)`, and `promptAddExtension` in `[src/commands.ts](src/commands.ts)`) already call `promptEditExtensionTags`, whose signature remains `(store: BookmarkStore, summary: Partial<ExtensionSummary> & { id: string }) => Promise<void>`. The standalone `promptCreateTag` command (used for "New Tag List" / "New Nested Tag List" tree actions) is already a single `showInputBox` and stays unchanged.

## Changes in `[src/commands.ts](src/commands.ts)`
- Add a small `normalizeTagPathInput(raw: string): string` helper that matches `BookmarkStore.ensureTagPath` in `[src/store.ts](src/store.ts)` (`raw.split('/').map((s) => s.trim()).filter(Boolean).join(' / ')`). This aligns slash-separated input like `git-helpers/diff` with `store.getTagPath` (`git-helpers / diff`) for case-insensitive duplicate checks and ignores empty/slash-only input.
- Replace `vscode.window.showQuickPick` in `promptEditExtensionTags` with `vscode.window.createQuickPick<TagPickItem>()` configured with `canSelectMany = true`, `title`, and a placeholder (`Check/uncheck tag lists, or type a new name (use "/" to nest) and press Enter`).
- Remove the `CREATE_SENTINEL` item and the follow-up `promptCreateTag` call.
- Maintain `selectedIds: Set<string>` initialized from `current?.tagIds`:
  - Sync existing tag checkboxes in `onDidChangeSelection` (ignoring the dynamic create row).
  - In `onDidChangeValue`, compute `normalized = normalizeTagPathInput(value)`. When `normalized` is non-empty and not in `existingPaths` (lowercased `opt.path` set), append a single dynamic item `{ label: '$(plus) Create "' + normalized + '"', description: 'Press Enter to create & assign', createPath: normalized, alwaysShow: true }`. Only update `quickPick.items` when `createPath` changes, and immediately restore `quickPick.selectedItems` from the stable `tagItems` array (guarded by a `syncingSelection` flag) because `createQuickPick` ignores `picked` and resets `selectedItems` when `items` is reassigned.
- Handle acceptance in `onDidAccept` without requiring the user to check the create row, while avoiding accidental tag creation when the user is only filtering to check an existing tag:
  - Set `createRequested = true` when `currentCreateItem` exists and either it is active (`quickPick.activeItems.includes(currentCreateItem)` — which happens automatically when no existing tag matches the filter, or when the user arrows down to it), it is checked (`quickPick.selectedItems.includes(currentCreateItem)`), or `quickPick.activeItems.length === 0`.
  - If `createRequested`, call `store.ensureTagPath(currentCreateItem.createPath, null)` directly with the typed text and include the returned `node.id` alongside `selectedIds`.
  - Call `store.setExtensionTags(summary, idsToSave)` and hide the picker.
- Dispose the picker and its listeners in `onDidHide`, and resolve the returned `Promise<void>` immediately on cancel or in `finally` after the async store update completes on accept.

```mermaid
flowchart TD
  accept[User presses Enter] --> hasCreate{Dynamic create row shown?}
  hasCreate -->|No| saveOnly[Save selectedIds]
  hasCreate -->|Yes| isTarget{Create row active, checked, or no active items?}
  isTarget -->|No| saveOnly
  isTarget -->|Yes| createTag[ensureTagPath typed text]
  createTag --> appendId[Add new tag ID to selectedIds]
  appendId --> saveOnly
```

## Verification
- Run `npm run compile` (`tsc -p ./`) to verify TypeScript compilation under `strict: true` against `@types/vscode` `^1.85.0`.
- Manually test in the Extension Host:
  - Type a brand-new tag (e.g. `my-new-tag`) and press Enter without checking anything: tag is created and assigned alongside previously checked tags, with no second prompt.
  - Type a nested path (e.g. `git-helpers/new-sub`) and press Enter: nested tag is created and assigned.
  - Type a partial prefix matching an existing tag (e.g. `git` for `git-helpers`), check `git-helpers`, and press Enter: assigns `git-helpers` without creating a stray `git` tag.
  - Type a partial prefix matching an existing tag (e.g. `git`), arrow down to `Create "git"`, and press Enter (without checking): creates and assigns `git`.
  - Type an existing tag (different case or `git-helpers/diff` without spaces): no create row appears.
  - Press Escape: no tag is created and existing assignments are unchanged.