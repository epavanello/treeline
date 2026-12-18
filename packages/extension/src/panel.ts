import * as path from 'node:path';
import * as vscode from 'vscode';
import type { HostApi, HostEvent, RpcRequest, RpcResponse } from '@treeline/shared';
import { DEFAULT_VIEW, type Action, type Settings, type ViewSettings } from '@treeline/shared';
import { openFolder, resumeClaudeSession } from './actions';
import { openDiff, revisionUri } from './diff';
import { activeTheme, grammarsFor } from './theme';
import type { BranchDetailsCache } from './branchDetails';
import type { Summaries } from './claude';
import type { Git } from './git';
import type { Pulls } from './pulls';
import type { Repos } from './repos';
import type { ClaudeSessions } from './sessions';

export interface Services {
  git: Git;
  repos: Repos;
  pulls: Pulls;
  branchDetails: BranchDetailsCache;
  summaries: Summaries;
  claudeSessions: ClaudeSessions;
  log: vscode.LogOutputChannel;
  /** Runs an action, showing it as busy, then reloads the graph. */
  run: (repo: string, action: Action) => Promise<void>;
  commitMessage: (repo: string) => Promise<void>;
  settings: () => Promise<Settings>;
}

/** Every live graph webview: the editor tab and the Panel view. Events go to all of them. */
const surfaces = new Set<vscode.Webview>();

/** The Git Graph webview panel in an editor tab. */
export class GraphPanel {
  private static current: vscode.WebviewPanel | undefined;

  static show(ctx: vscode.ExtensionContext, services: Services) {
    if (GraphPanel.current) return GraphPanel.current.reveal();
    const panel = vscode.window.createWebviewPanel(
      'treeline.graph',
      'Git Graph',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'dist', 'webview')]
      }
    );
    GraphPanel.current = panel;
    panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'resources', 'icon.svg');
    const connection = connect(ctx, panel.webview, 'editor', services);
    panel.onDidDispose(() => {
      GraphPanel.current = undefined;
      connection.dispose();
    });
    // Its editor group stays the graph's: files and diffs opened from it go to the group beside
    if (vscode.workspace.getConfiguration('treeline').get('lockEditorGroup', true))
      void vscode.commands.executeCommand('workbench.action.lockEditorGroup');
  }

  static post(event: HostEvent) {
    for (const webview of surfaces) void webview.postMessage(event);
  }
}

/** The same graph in the bottom Panel, next to Terminal and Output. */
export class GraphView implements vscode.WebviewViewProvider {
  static readonly id = 'treeline.graphView';

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly services: Services
  ) {}

  resolveWebviewView(view: vscode.WebviewView) {
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', 'webview')]
    };
    const connection = connect(this.ctx, view.webview, 'panel', this.services);
    view.onDidDispose(() => connection.dispose());
  }
}

/** Sets up a webview with the bundle and the RPC; its events stop when the result is disposed. */
function connect(
  ctx: vscode.ExtensionContext,
  webview: vscode.Webview,
  surface: 'editor' | 'panel',
  {
    git,
    repos,
    pulls,
    branchDetails,
    summaries,
    claudeSessions,
    log,
    run,
    commitMessage,
    settings
  }: Services
) {
  webview.html = html(webview, ctx.extensionUri, surface);

  /** Logs what took a second or more. */
  const timed = async <T>(what: string, work: Promise<T>) => {
    const started = Date.now();
    const result = await work;
    const ms = Date.now() - started;
    if (ms >= 1000) log.info(`${what}: ${ms} ms`);
    return result;
  };
  const api: HostApi = {
    getRepos: () => repos.list(),
    getGraph: (q) => timed(`graph of ${path.basename(q.repo)}`, git.getGraph(q)),
    getDetails: (repo, commit) => git.getDetails(repo, commit),
    locate: (q, hash) => git.locate(q, hash),
    search: (q, text) => git.search(q, text),
    compare: (repo, from, to) => git.compare(repo, from, to),
    getWorktreeDetails: (path, base) => git.worktreeDetails(path, base),
    getBranchDetails: (repo, refs, base) => branchDetails.get(repo, refs, base),
    log: async (message) => log.info(message),
    getPullRequests: (repo, fresh) =>
      timed(`pull requests of ${path.basename(repo)}`, pulls.get(repo, fresh)),
    connectGitHub: (repo) => pulls.get(repo, true, true),
    branchRange: (repo, ref, base) => git.branchRange(repo, ref, base),
    pullRange: (repo, remote, pr) =>
      timed(`pull request #${pr.number}`, git.pullRange(repo, remote, pr)),
    openUrl: async (url) => {
      // Only web pages: the URL comes from the webview
      if (/^https:\/\//.test(url)) await vscode.env.openExternal(vscode.Uri.parse(url));
    },
    getClaudeSessions: (folders) => timed('Claude sessions', claudeSessions.list(folders)),
    resumeClaudeSession,
    run,
    openDiff: async (target) => void (await openDiff(git, target)),
    generateCommitMessage: commitMessage,
    summarize: (repo, rev, cachedOnly) =>
      timed(
        `summary of ${rev?.slice(0, 8) ?? path.basename(repo)}`,
        summaries.get(repo, rev, cachedOnly)
      ),
    openFile: async (repo, file, hash) => {
      const uri = hash ? revisionUri(repo, file, hash) : vscode.Uri.file(path.join(repo, file));
      await vscode.commands.executeCommand('vscode.open', uri, { preview: true });
    },
    openSettings: async () =>
      void (await vscode.commands.executeCommand('workbench.action.openSettings2', {
        query: `@ext:${ctx.extension.id}`
      })),
    openScm: async () => void (await vscode.commands.executeCommand('workbench.view.scm')),
    openFolder: async (folder) => void (await openFolder(folder)),
    openTerminal: async (folder) =>
      vscode.window.createTerminal({ cwd: folder, name: path.basename(folder) }).show(),
    copy: async (text) => vscode.env.clipboard.writeText(text),
    getView: async () => {
      // Saved settings may predate newer fields: fill them in from the defaults
      const saved =
        ctx.globalState.get<Partial<ViewSettings> & { fileTree?: boolean }>('view') ?? {};
      return {
        ...DEFAULT_VIEW,
        // Before `files`, a folder tree was `fileTree: true`
        files: saved.fileTree ? 'tree' : DEFAULT_VIEW.files,
        ...saved,
        columns: { ...DEFAULT_VIEW.columns, ...saved.columns },
        widths: { ...DEFAULT_VIEW.widths, ...saved.widths }
      };
    },
    branchStack: (repo, branch, base) => git.stack(repo, branch, base),
    // Arguments come as JSON: a `paths` left out arrives as null
    getPatch: (repo, from, to, paths) =>
      timed('patch', git.patch(repo, from, to, undefined, paths ?? [])),
    getCodeTheme: () => activeTheme(),
    getGrammars: (file) => grammarsFor(file),
    setView: async (view) => void (await ctx.globalState.update('view', view)),
    getSettings: settings,
    getRepoView: async (repo) => {
      const key = await git.commonDir(repo);
      return (
        (key && ctx.globalState.get<Record<string, Record<string, unknown>>>('repoViews')?.[key]) ||
        null
      );
    },
    setRepoView: async (repo, view) => {
      const key = await git.commonDir(repo);
      if (!key) return;
      const all = ctx.globalState.get<Record<string, Record<string, unknown>>>('repoViews') ?? {};
      await ctx.globalState.update('repoViews', { ...all, [key]: view });
    }
  };

  surfaces.add(webview);
  const listener = webview.onDidReceiveMessage(async ({ id, method, args }: RpcRequest) => {
    const reply: RpcResponse = { id };
    try {
      reply.result = await (api[method] as (...a: unknown[]) => Promise<unknown>)(...args);
    } catch (e) {
      reply.error = (e as Error).message;
      log.warn(`${method} failed: ${reply.error}`);
    }
    void webview.postMessage(reply);
  });
  return new vscode.Disposable(() => {
    surfaces.delete(webview);
    listener.dispose();
  });
}

function html(webview: vscode.Webview, extensionUri: vscode.Uri, surface: string) {
  const asset = (f: string) =>
    webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview', f));
  const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join(
    ''
  );
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}' ${webview.cspSource};" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${asset('index.css')}" />
</head>
<body data-surface="${surface}">
  <div id="app"></div>
  <script type="module" nonce="${nonce}" src="${asset('index.js')}"></script>
</body>
</html>`;
}
