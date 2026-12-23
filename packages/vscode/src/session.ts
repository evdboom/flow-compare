import { basename, dirname } from "node:path";
import * as vscode from "vscode";
import { changedSince, checkFlow, repoDirectory, workingTopLevel, type ChangedFile, type CheckedFlow, type FlowNode, type Hunk } from "@flow-compare/core";

export interface StepPosition {
  tourId: string;
  index: number;
}

export type ReviewState = "Not reviewed" | "Reviewed here" | "Reviewed elsewhere";

interface ReviewRecord {
  fingerprint: string;
  tourId?: string;
  title: string;
}

/** The loaded flow, the reviewer's position in a tour and persisted review state. */
export class FlowSession implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<"selection" | void>();
  readonly onDidChange = this.changed.event;
  private watcher: vscode.FileSystemWatcher | undefined;
  private repoWatchers: vscode.Disposable[] = [];
  private watchGeneration = 0;
  private readonly windowFocus: vscode.Disposable;
  private localTimer: ReturnType<typeof setTimeout> | undefined;
  private localRequest = 0;
  /** Per repo id: node files whose working-tree state differs from the pinned head commit. */
  private localChanges = new Map<string, Set<string>>();
  private revision = 0;
  flow: CheckedFlow | undefined;
  position: StepPosition | undefined;
  private selectedNodeId: string | undefined;

  constructor(private readonly state: vscode.Memento) {
    // Catches edits and git operations made outside VS Code that a file watcher may not report.
    this.windowFocus = vscode.window.onDidChangeWindowState((window) => {
      if (window.focused) this.scheduleLocalChanges();
    });
  }

  get flowRevision(): number {
    return this.revision;
  }

  async load(file: string): Promise<void> {
    this.flow = await checkFlow(file);
    this.revision++;
    this.selectedNodeId = undefined;
    const tour = this.flow.doc.tours.find((t) => t.id === this.position?.tourId) ?? this.flow.doc.tours[0];
    this.position = tour ? { tourId: tour.id, index: Math.min(this.position?.tourId === tour.id ? this.position.index : 0, tour.steps.length - 1) } : undefined;
    this.watch(this.flow.file);
    this.localChanges = new Map();
    await vscode.commands.executeCommand("setContext", "flowCompare.loaded", true);
    this.changed.fire();
    await this.watchRepos();
    await this.refreshLocalChanges();
  }

  async reload(): Promise<void> {
    if (this.flow) await this.load(this.flow.file);
  }

  /** Changed file and the hunks a node covers; undefined when the node refers to something not in the diff. */
  change(repoId: string, path: string, hunkIds: string[] | undefined): { repoDir: string; baseSha: string; headSha: string; file: ChangedFile; hunks: Hunk[] } | undefined {
    const flow = this.flow;
    const repo = flow?.doc.repos.find((r) => r.id === repoId);
    const file = flow?.changes.get(repoId)?.find((f) => f.path === path);
    if (!flow || !repo || !file) return undefined;
    const hunks = hunkIds ? file.hunks.filter((h) => hunkIds.includes(h.id)) : file.hunks;
    return { repoDir: repoDirectory(flow.file, repo), baseSha: repo.baseSha, headSha: repo.headSha, file, hunks };
  }

  /** Local clone of a repo in the loaded flow. */
  repoDir(repoId: string): string | undefined {
    const repo = this.flow?.doc.repos.find((r) => r.id === repoId);
    return repo && repoDirectory(this.flow!.file, repo);
  }

  /** True when the node's file in the local clone differs from the flow's head commit. */
  hasLocalChanges(node: FlowNode): boolean {
    return this.localChanges.get(node.repo)?.has(node.file) ?? false;
  }

  /**
   * Compares node files in each local clone with the pinned head commit. Notifies listeners only when the
   * result changes. A repo whose clone or head commit cannot be read reports no local changes.
   */
  async refreshLocalChanges(): Promise<void> {
    clearTimeout(this.localTimer);
    const request = ++this.localRequest;
    const flow = this.flow;
    if (!flow) return;
    const next = new Map<string, Set<string>>();
    await Promise.all(flow.doc.repos.map(async (repo) => {
      const files = [...new Set(flow.doc.nodes.filter((n) => n.repo === repo.id).map((n) => n.file))];
      try {
        next.set(repo.id, await changedSince(repoDirectory(flow.file, repo), repo.headSha, files));
      } catch {
        // Missing clones and unfetched commits are reported by validation and when opening a diff.
      }
    }));
    // A newer refresh or another flow supersedes this result.
    if (request !== this.localRequest || flow !== this.flow) return;
    const key = (changes: Map<string, Set<string>>) => JSON.stringify([...changes].map(([repo, files]) => [repo, [...files].sort()]).sort());
    if (key(next) === key(this.localChanges)) return;
    this.localChanges = next;
    this.changed.fire();
  }

  /** Only repos of the loaded flow may be read through the diff content provider. */
  isKnownRepoDir(dir: string): boolean {
    return !!this.flow?.doc.repos.some((r) => repoDirectory(this.flow!.file, r) === dir);
  }

  node(id: string): FlowNode | undefined {
    return this.flow?.doc.nodes.find((n) => n.id === id);
  }

  currentNode(): FlowNode | undefined {
    if (this.selectedNodeId) return this.node(this.selectedNodeId);
    const tour = this.flow?.doc.tours.find((t) => t.id === this.position?.tourId);
    return tour && this.position ? this.node(tour.steps[this.position.index]) : undefined;
  }

  setPosition(position: StepPosition | undefined, nodeId?: string): void {
    this.position = position;
    this.selectedNodeId = nodeId;
    this.changed.fire("selection");
  }

  /** Moves within the current tour; returns the new node or undefined at either end. */
  move(delta: number): FlowNode | undefined {
    const tour = this.flow?.doc.tours.find((t) => t.id === this.position?.tourId);
    if (!tour || !this.position) return undefined;
    const index = this.position.index + delta;
    if (index < 0 || index >= tour.steps.length) return undefined;
    this.setPosition({ tourId: tour.id, index });
    return this.currentNode();
  }

  reviewState(node: FlowNode, tourId?: string): ReviewState {
    const fingerprint = this.fingerprint(node);
    if (fingerprint === undefined) return "Not reviewed";
    const records = this.reviews().filter((r) => r.fingerprint === fingerprint);
    if (records.some((r) => r.tourId === tourId)) return "Reviewed here";
    return records.length > 0 || this.previouslyViewed(node) ? "Reviewed elsewhere" : "Not reviewed";
  }

  reviewedIn(node: FlowNode): string[] {
    const fingerprint = this.fingerprint(node);
    if (fingerprint === undefined) return [];
    const titles = this.reviews().filter((r) => r.fingerprint === fingerprint).map((r) =>
      this.flow?.doc.tours.find((t) => t.id === r.tourId)?.title ?? r.title,
    );
    if (this.previouslyViewed(node)) titles.push("Earlier review (tour not recorded)");
    return [...new Set(titles)];
  }

  toggleReviewed(node: FlowNode, tourId?: string): Promise<void> {
    return this.setReviewed(node, this.reviewState(node, tourId) !== "Reviewed here", tourId);
  }

  async setReviewed(node: FlowNode, reviewed: boolean, tourId?: string): Promise<void> {
    const tour = this.flow?.doc.tours.find((t) => t.id === tourId);
    if (tourId !== undefined && !tour?.steps.includes(node.id)) throw new Error("The node is not part of this tour.");
    const fingerprint = this.fingerprint(node);
    if (fingerprint === undefined) {
      throw new Error("The node's changes are missing at the pinned commits. Validate the flow before reviewing.");
    }
    const others = this.reviews().filter((r) => r.fingerprint !== fingerprint || r.tourId !== tourId);
    const record: ReviewRecord = { fingerprint, tourId, title: tour?.title ?? "Outside tours" };
    await this.state.update(this.stateKey(), reviewed ? [...others, record] : others);
    this.changed.fire();
  }

  /** Match the same changed content across nodes, without sharing different hunk selections. */
  private fingerprint(node: FlowNode): string | undefined {
    const change = this.change(node.repo, node.file, node.hunks);
    if (!change || node.hunks?.some((id) => !change.hunks.some((h) => h.id === id))) return undefined;
    const content = `${change.file.status}:${change.file.oldPath ?? ""}|${change.hunks.map((h) => h.id).sort().join(",")}`;
    return `${node.repo}|${node.file}|${content}`;
  }

  private previouslyViewed(node: FlowNode): boolean {
    const change = this.change(node.repo, node.file, node.hunks);
    const content = change ? change.hunks.map((h) => h.id).join(",") || `${change.file.status}:${change.file.oldPath ?? ""}` : "missing";
    // Old checkmarks have no tour attribution; preserve them as "elsewhere".
    return this.state.get<string[]>(`flowCompare.viewed:${this.flow?.file ?? ""}`, [])
      .some((f) => f.endsWith(`|${node.repo}|${node.file}|${content}`));
  }

  private reviews(): ReviewRecord[] {
    return this.state.get<ReviewRecord[]>(this.stateKey(), []);
  }

  private stateKey(): string {
    return `flowCompare.reviewed:${this.flow?.file ?? ""}`;
  }

  private watch(file: string): void {
    this.watcher?.dispose();
    this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dirname(file)), basename(file)));
    const reload = () => this.reload().catch((e: unknown) => vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e)));
    this.watcher.onDidChange(reload);
    this.watcher.onDidCreate(reload);
  }

  /**
   * Saves, branch switches, commits and staging all touch files in the clone, including `.git/index`. Node paths are
   * relative to the git top level, which can be above the configured clone path, so the top level is watched.
   */
  private async watchRepos(): Promise<void> {
    const generation = ++this.watchGeneration;
    this.repoWatchers.forEach((w) => w.dispose());
    this.repoWatchers = [];
    const flow = this.flow!;
    // A clone that is not a git repository has no local changes to report.
    const roots = await Promise.all(flow.doc.repos.map((repo) => workingTopLevel(repoDirectory(flow.file, repo)).catch(() => undefined)));
    // A newer load or dispose owns the watchers now.
    if (generation !== this.watchGeneration) return;
    this.repoWatchers = [...new Set(roots.filter((root) => root !== undefined))].map((root) => {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), "**"));
      const schedule = () => this.scheduleLocalChanges();
      watcher.onDidChange(schedule);
      watcher.onDidCreate(schedule);
      watcher.onDidDelete(schedule);
      return watcher;
    });
  }

  /** Coalesces bursts of file events, such as a checkout or a build, into one git call per repo. */
  private scheduleLocalChanges(): void {
    clearTimeout(this.localTimer);
    this.localTimer = setTimeout(() => void this.refreshLocalChanges(), 300);
  }

  dispose(): void {
    clearTimeout(this.localTimer);
    this.localRequest++;
    this.watchGeneration++;
    this.watcher?.dispose();
    this.repoWatchers.forEach((w) => w.dispose());
    this.windowFocus.dispose();
    this.changed.dispose();
  }
}
