import { basename, dirname } from "node:path";
import * as vscode from "vscode";
import { checkFlow, repoDirectory, type ChangedFile, type CheckedFlow, type FlowNode, type Hunk } from "@flow-compare/core";

export interface StepPosition {
  tourId: string;
  index: number;
}

/** The loaded flow, the reviewer's position in a tour and the persisted "viewed" state. */
export class FlowSession implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private watcher: vscode.FileSystemWatcher | undefined;
  flow: CheckedFlow | undefined;
  position: StepPosition | undefined;

  constructor(private readonly state: vscode.Memento) {}

  async load(file: string): Promise<void> {
    this.flow = await checkFlow(file);
    const tour = this.flow.doc.tours.find((t) => t.id === this.position?.tourId) ?? this.flow.doc.tours[0];
    this.position = tour ? { tourId: tour.id, index: Math.min(this.position?.tourId === tour.id ? this.position.index : 0, tour.steps.length - 1) } : undefined;
    this.watch(this.flow.file);
    await vscode.commands.executeCommand("setContext", "flowCompare.loaded", true);
    this.changed.fire();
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

  /** Only repos of the loaded flow may be read through the diff content provider. */
  isKnownRepoDir(dir: string): boolean {
    return !!this.flow?.doc.repos.some((r) => repoDirectory(this.flow!.file, r) === dir);
  }

  node(id: string): FlowNode | undefined {
    return this.flow?.doc.nodes.find((n) => n.id === id);
  }

  currentNode(): FlowNode | undefined {
    const tour = this.flow?.doc.tours.find((t) => t.id === this.position?.tourId);
    return tour && this.position ? this.node(tour.steps[this.position.index]) : undefined;
  }

  setPosition(position: StepPosition): void {
    this.position = position;
    this.changed.fire();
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

  isViewed(node: FlowNode): boolean {
    return this.viewed().includes(this.fingerprint(node));
  }

  async setViewed(node: FlowNode, viewed: boolean): Promise<void> {
    const fingerprint = this.fingerprint(node);
    const others = this.viewed().filter((f) => f !== fingerprint);
    await this.state.update(this.stateKey(), viewed ? [...others, fingerprint] : others);
    this.changed.fire();
  }

  /** Hunk ids change with their content, so a node becomes unviewed again when its code changes. */
  private fingerprint(node: FlowNode): string {
    const change = this.change(node.repo, node.file, node.hunks);
    const content = change ? change.hunks.map((h) => h.id).join(",") || `${change.file.status}:${change.file.oldPath ?? ""}` : "missing";
    return `${node.id}|${node.repo}|${node.file}|${content}`;
  }

  private viewed(): string[] {
    return this.state.get<string[]>(this.stateKey(), []);
  }

  private stateKey(): string {
    return `flowCompare.viewed:${this.flow?.file ?? ""}`;
  }

  private watch(file: string): void {
    this.watcher?.dispose();
    this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dirname(file)), basename(file)));
    const reload = () => this.reload().catch((e: unknown) => vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e)));
    this.watcher.onDidChange(reload);
    this.watcher.onDidCreate(reload);
  }

  dispose(): void {
    this.watcher?.dispose();
    this.changed.dispose();
  }
}
