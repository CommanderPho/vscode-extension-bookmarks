import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { BookmarkStore } from './store';
import { promptEditExtensionNote, promptEditExtensionTags } from './commands';
import {
  fetchExtensionDetails,
  fetchReadmeText,
  getDefaultRegistryMode,
  getInstalledExtensionsMap,
  isExtensionInstalled,
  searchRegistries,
} from './registryClient';
import { ExtensionSummary, RegistryQueryMode, SortMode, normalizeExtId } from './types';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderBasicMarkdown(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inCode = false;
  let inList = false;

  const formatInline = (raw: string): string => {
    let s = escapeHtml(raw);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, '<img src="$2" alt="$1" class="md-img" />');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    return s;
  };

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (inList) { out.push('</ul>'); inList = false; }
      if (inCode) {
        out.push('</code></pre>');
        inCode = false;
      } else {
        out.push('<pre><code>');
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      out.push(escapeHtml(line) + '\n');
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      if (inList) { out.push('</ul>'); inList = false; }
      const level = heading[1].length;
      out.push(`<h${level}>${formatInline(heading[2])}</h${level}>`);
      continue;
    }
    const listMatch = line.match(/^\s*[-*+]\s+(.*)$/);
    if (listMatch) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${formatInline(listMatch[1])}</li>`);
      continue;
    }
    if (inList && line.trim() === '') {
      out.push('</ul>');
      inList = false;
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      out.push('<hr />');
      continue;
    }
    if (line.trim() === '') {
      out.push('<div class="md-gap"></div>');
      continue;
    }
    out.push(`<p>${formatInline(line)}</p>`);
  }
  if (inList) { out.push('</ul>'); }
  if (inCode) { out.push('</code></pre>'); }
  return out.join('\n');
}

type DiscoverMode = 'panel' | 'sidebar';

interface DiscoverMessageHooks {
  nextSearchSeq: () => number;
  getSearchSeq: () => number;
  onReady?: () => Promise<void> | void;
  onOpenDetail: (extension: ExtensionSummary) => Promise<void> | void;
}

function postDiscoverState(webview: vscode.Webview, store: BookmarkStore): void {
  const installedIds = Array.from(getInstalledExtensionsMap().keys());
  void webview.postMessage({
    type: 'state',
    defaultRegistry: getDefaultRegistryMode(),
    tags: store.getAllTagOptions(),
    records: store.getSnapshot().extensions,
    installedIds,
  });
}

async function handleDiscoverMessage(
  webview: vscode.Webview,
  store: BookmarkStore,
  msg: any,
  hooks: DiscoverMessageHooks
): Promise<void> {
  if (!msg || typeof msg.type !== 'string') {
    return;
  }
  switch (msg.type) {
    case 'ready': {
      postDiscoverState(webview, store);
      await hooks.onReady?.();
      break;
    }
    case 'search': {
      const seq = hooks.nextSearchSeq();
      const query = String(msg.query || '');
      const registry = (msg.registry as RegistryQueryMode) || getDefaultRegistryMode();
      const page = Number(msg.page || 1);
      const sort = (msg.sort as SortMode) || 'relevance';
      const scope = String(msg.scope || 'registry');

      if (scope === 'installed') {
        const q = query.trim().toLowerCase();
        const items = Array.from(getInstalledExtensionsMap().values())
          .filter((ext) => !q || ext.id.includes(q) || ext.displayName.toLowerCase().includes(q) || ext.shortDescription.toLowerCase().includes(q))
          .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }));
        void webview.postMessage({ type: 'searchResults', page: 1, items, hasMore: false, errors: [] });
        return;
      }

      if (scope === 'saved' || scope === 'bookmarked' || scope.startsWith('tag:')) {
        const q = query.trim().toLowerCase();
        let records = store.getAllExtensions();
        if (scope === 'bookmarked') {
          records = records.filter((r) => r.bookmarked);
        } else if (scope.startsWith('tag:')) {
          const tagId = scope.slice(4);
          records = store.getExtensionsInTag(tagId, true);
        }
        const items: ExtensionSummary[] = records
          .filter((r) =>
            !q ||
            r.id.includes(q) ||
            r.displayName.toLowerCase().includes(q) ||
            r.shortDescription.toLowerCase().includes(q) ||
            r.note.toLowerCase().includes(q)
          )
          .map((r) => ({ ...r }));
        void webview.postMessage({ type: 'searchResults', page: 1, items, hasMore: false, errors: [] });
        return;
      }

      const result = await searchRegistries(query, registry, page, sort);
      if (seq !== hooks.getSearchSeq()) {
        return;
      }
      void webview.postMessage({
        type: 'searchResults',
        page,
        items: result.items,
        hasMore: result.hasMore,
        errors: result.errors,
      });
      break;
    }
    case 'openDetail': {
      await hooks.onOpenDetail(msg.extension as ExtensionSummary);
      break;
    }
    case 'toggleBookmark': {
      await store.toggleBookmark(msg.extension as ExtensionSummary);
      break;
    }
    case 'editTags': {
      await promptEditExtensionTags(store, msg.extension as ExtensionSummary);
      break;
    }
    case 'removeTag': {
      await store.removeTagFromExtension(String(msg.extensionId), String(msg.tagId));
      break;
    }
    case 'editNotePrompt': {
      await promptEditExtensionNote(store, msg.extension as ExtensionSummary);
      break;
    }
    case 'saveNote': {
      await store.setExtensionNote(msg.extension as ExtensionSummary, String(msg.note || ''));
      void webview.postMessage({ type: 'noteSaved', extensionId: normalizeExtId(msg.extension.id) });
      break;
    }
    case 'install': {
      const id = String(msg.extensionId);
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Installing ${id}...` },
        async () => {
          await vscode.commands.executeCommand('workbench.extensions.installExtension', id);
        }
      );
      postDiscoverState(webview, store);
      break;
    }
    case 'uninstall': {
      const id = String(msg.extensionId);
      if (!isExtensionInstalled(id)) {
        postDiscoverState(webview, store);
        return;
      }
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Uninstalling ${id}...` },
        async () => {
          await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', id);
        }
      );
      postDiscoverState(webview, store);
      break;
    }
    case 'openNative': {
      await vscode.commands.executeCommand('extension.open', String(msg.extensionId));
      break;
    }
    case 'copyId': {
      await vscode.env.clipboard.writeText(String(msg.extensionId));
      vscode.window.showInformationMessage(`Copied ${msg.extensionId}`);
      break;
    }
    case 'openExternal': {
      const url = String(msg.url || '');
      if (/^https?:\/\//i.test(url)) {
        await vscode.env.openExternal(vscode.Uri.parse(url));
      }
      break;
    }
  }
}

export class DiscoverViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'extensionBookmarks.discoverView';

  constructor(private readonly store: BookmarkStore) {}

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = getDiscoverHtml('sidebar');

    let searchSeq = 0;
    const disposables: vscode.Disposable[] = [
      this.store.onDidChange(() => postDiscoverState(webviewView.webview, this.store)),
      vscode.extensions.onDidChange(() => postDiscoverState(webviewView.webview, this.store)),
      webviewView.webview.onDidReceiveMessage((msg) =>
        void handleDiscoverMessage(webviewView.webview, this.store, msg, {
          nextSearchSeq: () => ++searchSeq,
          getSearchSeq: () => searchSeq,
          onOpenDetail: (ext) => {
            DiscoverPanel.createOrShow(this.store, ext);
          },
        })
      ),
    ];

    webviewView.onDidDispose(() => {
      for (const d of disposables) {
        d.dispose();
      }
    });
  }
}

export class DiscoverPanel {
  public static currentPanel: DiscoverPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private searchSeq = 0;

  public static createOrShow(store: BookmarkStore, initialDetail?: ExtensionSummary | string): DiscoverPanel {
    const column = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.viewColumn : vscode.ViewColumn.One;
    if (DiscoverPanel.currentPanel) {
      DiscoverPanel.currentPanel.panel.reveal(column);
      if (initialDetail) {
        void DiscoverPanel.currentPanel.openDetail(initialDetail);
      }
      return DiscoverPanel.currentPanel;
    }
    const panel = vscode.window.createWebviewPanel(
      'extensionBookmarks.discover',
      'Discover & Bookmark Extensions',
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      }
    );
    DiscoverPanel.currentPanel = new DiscoverPanel(panel, store, initialDetail);
    return DiscoverPanel.currentPanel;
  }

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly store: BookmarkStore,
    private pendingDetail?: ExtensionSummary | string
  ) {
    this.panel = panel;
    this.panel.webview.html = getDiscoverHtml('panel');

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.store.onDidChange(() => postDiscoverState(this.panel.webview, this.store), null, this.disposables);
    vscode.extensions.onDidChange(() => postDiscoverState(this.panel.webview, this.store), null, this.disposables);

    this.panel.webview.onDidReceiveMessage(
      (msg) =>
        void handleDiscoverMessage(this.panel.webview, this.store, msg, {
          nextSearchSeq: () => ++this.searchSeq,
          getSearchSeq: () => this.searchSeq,
          onReady: async () => {
            if (this.pendingDetail) {
              const target = this.pendingDetail;
              this.pendingDetail = undefined;
              await this.openDetail(target);
            }
          },
          onOpenDetail: (ext) => this.openDetail(ext),
        }),
      null,
      this.disposables
    );
  }

  public dispose(): void {
    DiscoverPanel.currentPanel = undefined;
    this.panel.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  public async openDetail(target: ExtensionSummary | string): Promise<void> {
    const id = typeof target === 'string' ? normalizeExtId(target) : normalizeExtId(target.id);
    const seed: ExtensionSummary = typeof target === 'string'
      ? (this.store.getExtension(id) || getInstalledExtensionsMap().get(id) || {
          id,
          displayName: id,
          publisher: id.split('.')[0] || '',
          shortDescription: '',
          source: 'marketplace',
        })
      : target;

    void this.panel.webview.postMessage({ type: 'detailLoading', extension: seed });

    const preferred = seed.source === 'openvsx' ? 'openvsx' : getDefaultRegistryMode();
    const fetched = await fetchExtensionDetails(id, preferred);
    const full = fetched || seed;

    let readmeHtml = '<p class="muted">No README available for this extension.</p>';
    if (full.readmeUrl) {
      try {
        const md = await fetchReadmeText(full.readmeUrl);
        readmeHtml = renderBasicMarkdown(md);
      } catch (err) {
        readmeHtml = `<p class="muted">Could not load README: ${escapeHtml(err instanceof Error ? err.message : String(err))}</p>`;
      }
    }

    void this.panel.webview.postMessage({
      type: 'detailLoaded',
      extension: full,
      readmeHtml,
    });
  }
}

function getDiscoverHtml(mode: DiscoverMode): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Discover & Bookmark Extensions</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
  }
  .toolbar {
    position: sticky;
    top: 0;
    z-index: 10;
    background: var(--vscode-sideBar-background);
    border-bottom: 1px solid var(--vscode-panel-border);
    padding: 12px 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .search-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
  }
  input[type="text"], select, textarea {
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 3px;
    padding: 6px 8px;
    font-family: inherit;
    font-size: inherit;
  }
  input[type="text"]:focus, select:focus, textarea:focus {
    outline: 1px solid var(--vscode-focusBorder);
  }
  #searchInput { flex: 1; min-width: 220px; }
  button {
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    border: 1px solid transparent;
    border-radius: 3px;
    padding: 5px 10px;
    cursor: pointer;
    font-family: inherit;
    font-size: 12px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.primary {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }
  button.primary:hover { background: var(--vscode-button-hoverBackground); }
  button.danger {
    background: transparent;
    color: var(--vscode-errorForeground);
    border-color: var(--vscode-errorForeground);
  }
  button.active-star {
    background: var(--vscode-inputValidation-warningBackground, rgba(255, 200, 0, 0.18));
    border-color: var(--vscode-inputValidation-warningBorder, #cca700);
  }
  .scope-row {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    align-items: center;
  }
  .tag-filter-wrap {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
  }
  .tag-filter-wrap select {
    padding: 3px 8px;
    font-size: 12px;
    min-width: 0;
  }
  .tag-filter-wrap select.active {
    outline: 1px solid var(--vscode-focusBorder);
  }
  .tag-filter-clear {
    padding: 2px 5px;
    background: transparent;
    border: 1px solid transparent;
    color: var(--vscode-descriptionForeground);
    font-size: 14px;
    line-height: 1;
    flex-shrink: 0;
  }
  .tag-filter-clear:hover {
    color: var(--vscode-errorForeground);
    background: var(--vscode-toolbar-hoverBackground, var(--vscode-button-secondaryHoverBackground));
  }
  .pill {
    padding: 3px 10px;
    border-radius: 12px;
    font-size: 12px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    opacity: 0.72;
  }
  .pill.active {
    opacity: 1;
    outline: 1px solid var(--vscode-focusBorder);
  }
  .container { padding: 16px; max-width: 1120px; margin: 0 auto; }
  .banner {
    background: var(--vscode-inputValidation-warningBackground);
    border: 1px solid var(--vscode-inputValidation-warningBorder);
    padding: 8px 12px;
    border-radius: 3px;
    margin-bottom: 12px;
    font-size: 12px;
  }
  .grid {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .card {
    display: flex;
    gap: 12px;
    padding: 12px 14px;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 4px;
    background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
  }
  .card:hover { border-color: var(--vscode-focusBorder); }
  .icon {
    width: 48px;
    height: 48px;
    border-radius: 6px;
    object-fit: contain;
    flex-shrink: 0;
    background: var(--vscode-editor-background);
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 700;
    font-size: 18px;
    color: var(--vscode-descriptionForeground);
  }
  .card-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
  .card-head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
  }
  .title-link {
    font-size: 14px;
    font-weight: 600;
    color: var(--vscode-textLink-foreground);
    cursor: pointer;
    text-decoration: none;
  }
  .title-link:hover { text-decoration: underline; }
  .meta { font-size: 12px; color: var(--vscode-descriptionForeground); display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .badge {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 3px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
  }
  .badge.installed {
    background: var(--vscode-testing-iconPassed, #2ea043);
    color: #fff;
  }
  .desc { font-size: 12.5px; color: var(--vscode-foreground); opacity: 0.92; }
  .note-preview {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    border-left: 2px solid var(--vscode-textLink-foreground);
    padding-left: 8px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .actions-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 2px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11.5px;
    padding: 2px 7px;
    border-radius: 10px;
    background: var(--vscode-textBlockQuote-background);
    border: 1px solid var(--vscode-panel-border);
  }
  .chip button {
    padding: 0 2px;
    background: transparent;
    font-size: 12px;
    line-height: 1;
    color: var(--vscode-descriptionForeground);
  }
  .chip button:hover { color: var(--vscode-errorForeground); background: transparent; }
  .muted { color: var(--vscode-descriptionForeground); }
  .center { text-align: center; padding: 24px; }
  .detail-header {
    display: flex;
    gap: 16px;
    align-items: flex-start;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .detail-header .icon { width: 72px; height: 72px; font-size: 26px; }
  .detail-title { font-size: 20px; font-weight: 600; margin: 0 0 4px 0; }
  .note-box {
    margin: 14px 0;
    padding: 12px;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 4px;
    background: var(--vscode-sideBar-background);
  }
  .note-box textarea { width: 100%; min-height: 82px; resize: vertical; margin-top: 6px; }
  .note-box-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .readme { margin-top: 16px; line-height: 1.55; }
  .readme h1, .readme h2, .readme h3 { border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 4px; }
  .readme pre {
    background: var(--vscode-textCodeBlock-background);
    padding: 10px;
    border-radius: 4px;
    overflow-x: auto;
  }
  .readme code {
    background: var(--vscode-textCodeBlock-background);
    padding: 1px 4px;
    border-radius: 3px;
    font-family: var(--vscode-editor-font-family);
  }
  .readme pre code { background: transparent; padding: 0; }
  .readme a { color: var(--vscode-textLink-foreground); }
  .readme .md-img { max-width: 100%; height: auto; }
  .readme .md-gap { height: 6px; }
  .hidden { display: none !important; }
  body.sidebar {
    background: var(--vscode-sideBar-background);
  }
  body.sidebar .toolbar {
    padding: 8px;
    gap: 6px;
  }
  body.sidebar .search-row {
    gap: 4px;
  }
  body.sidebar #searchInput {
    flex: 1 1 100%;
    min-width: 0;
  }
  body.sidebar select {
    flex: 1 1 0;
    min-width: 0;
    font-size: 11px;
    padding: 4px 5px;
  }
  body.sidebar button {
    padding: 3px 7px;
    font-size: 11px;
  }
  body.sidebar .scope-row {
    gap: 4px;
  }
  body.sidebar .tag-filter-wrap {
    flex: 1 1 110px;
    min-width: 0;
    max-width: 100%;
  }
  body.sidebar .tag-filter-wrap select {
    flex: 1 1 0;
    padding: 2px 5px;
    font-size: 11px;
  }
  body.sidebar .tag-filter-clear {
    padding: 1px 4px;
    font-size: 13px;
  }
  body.sidebar .pill {
    padding: 2px 7px;
    font-size: 11px;
  }
  body.sidebar .container {
    padding: 8px;
    max-width: none;
  }
  body.sidebar .grid {
    gap: 6px;
  }
  body.sidebar .card {
    padding: 8px;
    gap: 8px;
  }
  body.sidebar .icon {
    width: 32px;
    height: 32px;
    font-size: 14px;
    border-radius: 4px;
  }
  body.sidebar .card-body {
    gap: 4px;
  }
  body.sidebar .card-head {
    gap: 5px;
  }
  body.sidebar .title-link {
    font-size: 12.5px;
    word-break: break-word;
  }
  body.sidebar .meta {
    font-size: 11px;
    gap: 5px;
  }
  body.sidebar .badge {
    font-size: 10px;
    padding: 1px 4px;
  }
  body.sidebar .desc {
    font-size: 11.5px;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  body.sidebar .actions-row {
    gap: 4px;
  }
  body.sidebar .chip {
    font-size: 10.5px;
    padding: 1px 5px;
  }
</style>
</head>
<body class="${mode}">
  <div id="searchView">
    <div class="toolbar">
      <div class="search-row">
        <input id="searchInput" type="text" placeholder="Search extensions (name, keyword, or publisher.name)..." />
        <select id="registrySelect" title="Registry">
          <option value="openvsx">Open VSX</option>
          <option value="marketplace">VS Code Marketplace</option>
          <option value="both">Both Registries</option>
        </select>
        <select id="sortSelect" title="Sort">
          <option value="relevance">Sort: Relevance</option>
          <option value="installs">Sort: Installs</option>
          <option value="rating">Sort: Rating</option>
          <option value="updated">Sort: Recently Updated</option>
          <option value="published">Sort: Published Date</option>
        </select>
        <button id="searchBtn" class="primary">Search</button>
      </div>
      <div class="scope-row" id="scopeRow"></div>
    </div>
    <div class="container">
      <div id="errorBanner" class="banner hidden"></div>
      <div id="statusLine" class="muted" style="margin-bottom:10px;font-size:12px;"></div>
      <div id="resultsGrid" class="grid"></div>
      <div id="loadMoreWrap" class="center hidden">
        <button id="loadMoreBtn">Load More</button>
      </div>
    </div>
  </div>

  <div id="detailView" class="hidden">
    <div class="toolbar">
      <div class="search-row">
        <button id="backBtn">&larr; Back to Results</button>
        <span id="detailCrumb" class="muted" style="font-size:12px;"></span>
      </div>
    </div>
    <div class="container" id="detailContent"></div>
  </div>

<script nonce="${nonce}">
(function() {
  const vscode = acquireVsCodeApi();

  let state = {
    defaultRegistry: 'openvsx',
    registryInitialized: false,
    tags: [],
    records: {},
    installedSet: new Set(),
    scope: 'registry',
    page: 1,
    hasMore: false,
    items: [],
    loading: false,
    activeDetail: null,
    activeReadmeHtml: '',
    detailLoading: false,
  };

  const el = {
    searchView: document.getElementById('searchView'),
    detailView: document.getElementById('detailView'),
    searchInput: document.getElementById('searchInput'),
    registrySelect: document.getElementById('registrySelect'),
    sortSelect: document.getElementById('sortSelect'),
    searchBtn: document.getElementById('searchBtn'),
    scopeRow: document.getElementById('scopeRow'),
    errorBanner: document.getElementById('errorBanner'),
    statusLine: document.getElementById('statusLine'),
    resultsGrid: document.getElementById('resultsGrid'),
    loadMoreWrap: document.getElementById('loadMoreWrap'),
    loadMoreBtn: document.getElementById('loadMoreBtn'),
    backBtn: document.getElementById('backBtn'),
    detailCrumb: document.getElementById('detailCrumb'),
    detailContent: document.getElementById('detailContent'),
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtCount(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
  }

  function getTagById(id) {
    return state.tags.find((t) => t.id === id);
  }

  function renderIcon(ext) {
    if (ext.iconUrl) {
      return '<img class="icon" src="' + esc(ext.iconUrl) + '" alt="" />';
    }
    const letter = (ext.displayName || ext.id || '?').trim().charAt(0).toUpperCase();
    return '<div class="icon">' + esc(letter) + '</div>';
  }

  function renderActions(ext, isDetail) {
    const id = ext.id.toLowerCase();
    const rec = state.records[id];
    const installed = state.installedSet.has(id);
    const bookmarked = Boolean(rec && rec.bookmarked);
    const tagIds = (rec && rec.tagIds) ? rec.tagIds : [];
    const hasNote = Boolean(rec && rec.note && rec.note.trim());

    const installBtn = installed
      ? '<button class="danger" data-action="uninstall" data-id="' + esc(id) + '">Uninstall</button>'
      : '<button class="primary" data-action="install" data-id="' + esc(id) + '">Install</button>';

    const bookmarkBtn = '<button class="' + (bookmarked ? 'active-star' : '') + '" data-action="bookmark" data-id="' + esc(id) + '" title="Toggle bookmark">' +
      (bookmarked ? '&#9733; Bookmarked' : '&#9734; Bookmark') + '</button>';

    const tagBtn = '<button data-action="editTags" data-id="' + esc(id) + '">+ Tag</button>';

    const noteBtn = isDetail
      ? ''
      : '<button data-action="editNote" data-id="' + esc(id) + '">' + (hasNote ? 'Edit Note' : '+ Note') + '</button>';

    const chips = tagIds.map((tid) => {
      const tag = getTagById(tid);
      if (!tag) return '';
      return '<span class="chip" title="' + esc(tag.path) + '">' +
        esc(tag.path) +
        '<button data-action="removeTag" data-id="' + esc(id) + '" data-tag="' + esc(tid) + '" title="Remove tag">&times;</button>' +
        '</span>';
    }).join('');

    return '<div class="actions-row">' + installBtn + bookmarkBtn + tagBtn + noteBtn + chips + '</div>';
  }

  function renderScopes() {
    const base = [
      { key: 'registry', label: 'Discover' },
      { key: 'saved', label: 'All Saved (' + Object.keys(state.records).length + ')' },
      { key: 'bookmarked', label: '&#9733; Bookmarked (' + Object.values(state.records).filter((r) => r.bookmarked).length + ')' },
      { key: 'installed', label: 'Installed (' + state.installedSet.size + ')' },
    ];
    let html = base.map((s) =>
      '<button class="pill ' + (state.scope === s.key ? 'active' : '') + '" data-scope="' + esc(s.key) + '">' + s.label + '</button>'
    ).join('');

    const selectedTag = state.scope.startsWith('tag:') ? state.scope.slice(4) : '';
    if (state.tags.length > 0 || selectedTag) {
      html += '<span class="tag-filter-wrap">' +
        '<select id="tagFilterSelect" class="' + (selectedTag ? 'active' : '') + '" title="Filter by nested tag list">' +
        '<option value="">Filter by Tag List...</option>' +
        state.tags.map((t) =>
          '<option value="' + esc(t.id) + '" ' + (selectedTag === t.id ? 'selected' : '') + '>' + esc(t.path) + '</option>'
        ).join('') +
        '</select>' +
        (selectedTag
          ? '<button type="button" id="tagFilterClearBtn" class="tag-filter-clear" title="Clear tag filter" aria-label="Clear tag filter">&times;</button>'
          : '') +
        '</span>';
    }
    el.scopeRow.innerHTML = html;

    const tagSelect = document.getElementById('tagFilterSelect');
    if (tagSelect) {
      tagSelect.addEventListener('change', () => {
        state.scope = tagSelect.value ? ('tag:' + tagSelect.value) : 'registry';
        runSearch(1);
      });
    }
    const tagClearBtn = document.getElementById('tagFilterClearBtn');
    if (tagClearBtn) {
      tagClearBtn.addEventListener('click', () => {
        state.scope = 'registry';
        runSearch(1);
      });
    }
  }

  function renderResults() {
    const isRegistry = state.scope === 'registry';
    el.registrySelect.disabled = !isRegistry;
    el.sortSelect.disabled = !isRegistry;

    if (state.loading && state.page === 1) {
      el.statusLine.textContent = 'Searching...';
      el.resultsGrid.innerHTML = '';
      el.loadMoreWrap.classList.add('hidden');
      return;
    }

    el.statusLine.textContent = state.items.length === 0
      ? 'No extensions found.'
      : 'Showing ' + state.items.length + ' extension' + (state.items.length === 1 ? '' : 's') + '.';

    el.resultsGrid.innerHTML = state.items.map((ext) => {
      const id = ext.id.toLowerCase();
      const rec = state.records[id];
      const installed = state.installedSet.has(id);
      const installs = fmtCount(ext.installCount);
      const rating = typeof ext.rating === 'number' && isFinite(ext.rating) ? ('&#9733; ' + ext.rating.toFixed(1)) : '';
      const srcLabel = ext.source === 'marketplace' ? 'Marketplace' : (ext.source === 'openvsx' ? 'Open VSX' : 'Local');
      const noteHtml = (rec && rec.note && rec.note.trim())
        ? '<div class="note-preview" data-action="editNote" data-id="' + esc(id) + '" title="' + esc(rec.note.trim()) + '">Note: ' + esc(rec.note.trim()) + '</div>'
        : '';

      return '<div class="card">' +
        renderIcon(ext) +
        '<div class="card-body">' +
          '<div class="card-head">' +
            '<a class="title-link" data-action="openDetail" data-id="' + esc(id) + '">' + esc(ext.displayName || ext.id) + '</a>' +
            (installed ? '<span class="badge installed">Installed</span>' : '') +
            '<span class="badge">' + esc(srcLabel) + '</span>' +
          '</div>' +
          '<div class="meta">' +
            '<span>' + esc(ext.publisher) + '</span>' +
            '<span>' + esc(id) + '</span>' +
            (ext.version ? '<span>v' + esc(ext.version) + '</span>' : '') +
            (installs ? '<span>&#8595; ' + esc(installs) + '</span>' : '') +
            (rating ? '<span>' + rating + '</span>' : '') +
          '</div>' +
          (ext.shortDescription ? '<div class="desc">' + esc(ext.shortDescription) + '</div>' : '') +
          noteHtml +
          renderActions(ext, false) +
        '</div>' +
      '</div>';
    }).join('');

    el.loadMoreWrap.classList.toggle('hidden', !state.hasMore || state.loading);
  }

  function renderDetail() {
    const ext = state.activeDetail;
    if (!ext) return;
    const id = ext.id.toLowerCase();
    const rec = state.records[id];
    const installed = state.installedSet.has(id);
    const installs = fmtCount(ext.installCount);
    const rating = typeof ext.rating === 'number' && isFinite(ext.rating)
      ? ('&#9733; ' + ext.rating.toFixed(1) + (ext.ratingCount ? ' (' + ext.ratingCount + ')' : ''))
      : '';

    el.detailCrumb.textContent = id;

    const links = [];
    if (ext.repositoryUrl) {
      links.push('<button data-action="openExternal" data-url="' + esc(ext.repositoryUrl) + '">Repository</button>');
    }
    links.push('<button data-action="openNative" data-id="' + esc(id) + '">Open in Native View</button>');
    links.push('<button data-action="copyId" data-id="' + esc(id) + '">Copy ID</button>');

    el.detailContent.innerHTML =
      '<div class="detail-header">' +
        renderIcon(ext) +
        '<div style="flex:1;min-width:0;">' +
          '<div class="detail-title">' + esc(ext.displayName || id) + ' ' +
            (installed ? '<span class="badge installed">Installed</span>' : '') +
          '</div>' +
          '<div class="meta" style="margin-bottom:8px;">' +
            '<span>' + esc(ext.publisher) + '</span>' +
            '<span>' + esc(id) + '</span>' +
            (ext.version ? '<span>v' + esc(ext.version) + '</span>' : '') +
            (installs ? '<span>&#8595; ' + esc(installs) + '</span>' : '') +
            (rating ? '<span>' + rating + '</span>' : '') +
            (ext.license ? '<span>' + esc(ext.license) + '</span>' : '') +
          '</div>' +
          (ext.shortDescription ? '<div class="desc" style="margin-bottom:10px;">' + esc(ext.shortDescription) + '</div>' : '') +
          renderActions(ext, true) +
          '<div class="actions-row" style="margin-top:8px;">' + links.join('') + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="note-box">' +
        '<div class="note-box-head">' +
          '<strong>Personal Notes</strong>' +
          '<div style="display:flex;align-items:center;gap:8px;">' +
            '<span id="noteSavedHint" class="muted" style="font-size:11px;"></span>' +
            '<button id="saveNoteBtn" class="primary">Save Note</button>' +
          '</div>' +
        '</div>' +
        '<textarea id="detailNoteInput" placeholder="Write notes about why you saved, evaluated, or rejected this extension...">' + esc(rec ? rec.note : '') + '</textarea>' +
      '</div>' +
      '<div class="readme">' +
        (state.detailLoading ? '<p class="muted">Loading README...</p>' : state.activeReadmeHtml) +
      '</div>';

    const saveBtn = document.getElementById('saveNoteBtn');
    const textarea = document.getElementById('detailNoteInput');
    if (saveBtn && textarea) {
      saveBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'saveNote', extension: ext, note: textarea.value });
      });
      textarea.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          vscode.postMessage({ type: 'saveNote', extension: ext, note: textarea.value });
        }
      });
    }
  }

  function findExtensionById(id) {
    if (state.activeDetail && state.activeDetail.id.toLowerCase() === id) return state.activeDetail;
    const fromList = state.items.find((x) => x.id.toLowerCase() === id);
    if (fromList) return fromList;
    if (state.records[id]) return state.records[id];
    return { id, displayName: id, publisher: id.split('.')[0] || '', shortDescription: '', source: 'marketplace' };
  }

  function runSearch(page) {
    state.page = page;
    state.loading = true;
    el.errorBanner.classList.add('hidden');
    if (page === 1) state.items = [];
    renderScopes();
    renderResults();
    vscode.postMessage({
      type: 'search',
      query: el.searchInput.value,
      registry: el.registrySelect.value,
      sort: el.sortSelect.value,
      scope: state.scope,
      page,
    });
  }

  function handleActionClick(e) {
    const target = e.target.closest('[data-action], [data-scope]');
    if (!target) return;
    const scope = target.getAttribute('data-scope');
    if (scope) {
      state.scope = scope;
      runSearch(1);
      return;
    }
    const action = target.getAttribute('data-action');
    const id = (target.getAttribute('data-id') || '').toLowerCase();
    const ext = id ? findExtensionById(id) : null;

    if (action === 'openDetail' && ext) {
      vscode.postMessage({ type: 'openDetail', extension: ext });
    } else if (action === 'bookmark' && ext) {
      vscode.postMessage({ type: 'toggleBookmark', extension: ext });
    } else if (action === 'editTags' && ext) {
      vscode.postMessage({ type: 'editTags', extension: ext });
    } else if (action === 'removeTag' && id) {
      vscode.postMessage({ type: 'removeTag', extensionId: id, tagId: target.getAttribute('data-tag') });
    } else if (action === 'editNote' && ext) {
      vscode.postMessage({ type: 'editNotePrompt', extension: ext });
    } else if (action === 'install' && id) {
      target.disabled = true;
      target.textContent = 'Installing...';
      vscode.postMessage({ type: 'install', extensionId: id });
    } else if (action === 'uninstall' && id) {
      target.disabled = true;
      target.textContent = 'Uninstalling...';
      vscode.postMessage({ type: 'uninstall', extensionId: id });
    } else if (action === 'openNative' && id) {
      vscode.postMessage({ type: 'openNative', extensionId: id });
    } else if (action === 'copyId' && id) {
      vscode.postMessage({ type: 'copyId', extensionId: id });
    } else if (action === 'openExternal') {
      vscode.postMessage({ type: 'openExternal', url: target.getAttribute('data-url') });
    }
  }

  document.body.addEventListener('click', handleActionClick);
  el.searchBtn.addEventListener('click', () => runSearch(1));
  el.searchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(1); });
  el.registrySelect.addEventListener('change', () => runSearch(1));
  el.sortSelect.addEventListener('change', () => runSearch(1));
  el.loadMoreBtn.addEventListener('click', () => runSearch(state.page + 1));
  el.backBtn.addEventListener('click', () => {
    state.activeDetail = null;
    el.detailView.classList.add('hidden');
    el.searchView.classList.remove('hidden');
    if (state.items.length === 0 && !state.loading) {
      runSearch(1);
    } else {
      renderResults();
    }
  });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg) return;
    if (msg.type === 'state') {
      state.tags = msg.tags || [];
      state.records = msg.records || {};
      state.installedSet = new Set(msg.installedIds || []);
      if (!state.registryInitialized) {
        state.registryInitialized = true;
        state.defaultRegistry = msg.defaultRegistry || 'openvsx';
        el.registrySelect.value = state.defaultRegistry;
        if (!state.activeDetail && !state.detailLoading) {
          runSearch(1);
        }
      }
      renderScopes();
      if (state.activeDetail) {
        const textarea = document.getElementById('detailNoteInput');
        const focused = textarea && document.activeElement === textarea;
        const draft = focused ? textarea.value : null;
        renderDetail();
        if (focused && draft !== null) {
          const next = document.getElementById('detailNoteInput');
          if (next) { next.value = draft; next.focus(); }
        }
      } else {
        renderResults();
      }
    } else if (msg.type === 'searchResults') {
      state.loading = false;
      state.hasMore = Boolean(msg.hasMore);
      if (msg.page === 1) {
        state.items = msg.items || [];
      } else {
        const seen = new Set(state.items.map((x) => x.id));
        for (const item of (msg.items || [])) {
          if (!seen.has(item.id)) state.items.push(item);
        }
      }
      if (msg.errors && msg.errors.length > 0) {
        el.errorBanner.textContent = msg.errors.join(' | ');
        el.errorBanner.classList.remove('hidden');
      }
      renderResults();
    } else if (msg.type === 'detailLoading') {
      state.activeDetail = msg.extension;
      state.detailLoading = true;
      state.activeReadmeHtml = '';
      el.searchView.classList.add('hidden');
      el.detailView.classList.remove('hidden');
      renderDetail();
    } else if (msg.type === 'detailLoaded') {
      state.activeDetail = msg.extension;
      state.detailLoading = false;
      state.activeReadmeHtml = msg.readmeHtml || '';
      renderDetail();
    } else if (msg.type === 'noteSaved') {
      const hint = document.getElementById('noteSavedHint');
      if (hint) {
        hint.textContent = 'Saved';
        setTimeout(() => { if (hint.textContent === 'Saved') hint.textContent = ''; }, 2000);
      }
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
</script>
</body>
</html>`;
}
