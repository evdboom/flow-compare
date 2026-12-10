import cytoscape from "cytoscape";
import dagre from "cytoscape-dagre";
import type { GraphMessage, GraphState } from "../src/graph";
import { focusNode, focusTourStep, preserveViewportOnResize } from "./graph-focus";
import { classificationLabels, markCore } from "../src/classification";

declare function acquireVsCodeApi(): { postMessage(message: GraphMessage): void };

cytoscape.use(dagre);
const vscodeApi = acquireVsCodeApi();
const css = (name: string) => getComputedStyle(document.body).getPropertyValue(name).trim() || "#888";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let state: GraphState | undefined;
let direction: "LR" | "TB" = "LR";
let selectedTour = "";
let followedTour: string | undefined;
let detailedNode: string | undefined;
let deselected = false;
const placeholder = "Click a node to select it. Double-click to open its diff. Click empty space to deselect and hover an edge to read its remark.";

const cy = cytoscape({
  container: $("graph"),
  wheelSensitivity: 0.3,
  style: [
    {
      selector: "node[label]",
      style: {
        label: "data(label)",
        "text-valign": "center",
        "text-wrap": "wrap",
        "text-max-width": "160px",
        shape: "round-rectangle",
        width: "label",
        height: "label",
        padding: "10px",
        "font-size": "11px",
        color: css("--vscode-editor-foreground"),
        "background-color": css("--vscode-editorWidget-background"),
        "border-width": 1,
        "border-color": css("--vscode-panel-border"),
      },
    },
    { selector: "node.reviewedHere", style: { "border-color": css("--vscode-testing-iconPassed"), "border-width": 2 } },
    { selector: "node.reviewedElsewhere", style: { "border-color": css("--vscode-descriptionForeground"), "border-style": "dashed", "border-width": 2 } },
    { selector: "node.dim, edge.dim", style: { opacity: 0.25 } },
    { selector: "node:selected", style: { "border-color": css("--vscode-focusBorder"), "border-style": "solid", "border-width": 3 } },
    { selector: ":parent", style: { label: "data(id)", "text-valign": "top", "background-opacity": 0.04, "border-style": "dashed", color: css("--vscode-descriptionForeground") } },
    {
      selector: "edge",
      style: {
        label: "data(kind)",
        "font-size": "9px",
        color: css("--vscode-descriptionForeground"),
        "text-background-color": css("--vscode-editor-background"),
        "text-background-opacity": 1,
        width: 1.5,
        "curve-style": "bezier",
        "target-arrow-shape": "triangle",
        "line-color": css("--vscode-descriptionForeground"),
        "target-arrow-color": css("--vscode-descriptionForeground"),
      },
    },
    { selector: "edge.tests, edge.documents", style: { "line-style": "dashed" } },
  ],
});

const container = $("graph");
let graphSize = { width: container.clientWidth, height: container.clientHeight };
new ResizeObserver(([entry]) => {
  const next = { width: entry.contentRect.width, height: entry.contentRect.height };
  if (!next.width || !next.height) return;
  preserveViewportOnResize(cy, graphSize, next);
  graphSize = next;
}).observe(container);

function render(next: GraphState): void {
  const shape = (s: GraphState) => JSON.stringify([s.nodes.map((n) => n.id), s.edges]);
  const sameGraph = state && shape(state) === shape(next);
  const previousNode = state?.tours.find((tour) => tour.id === state?.current?.tourId)?.steps[state?.current?.index ?? -1];
  const currentNode = next.tours.find((tour) => tour.id === next.current?.tourId)?.steps[next.current?.index ?? -1];
  const previous = sameGraph && previousNode === currentNode ? state?.current : undefined;
  // A canvas click clears the selection until the extension selects another node or asks to focus one.
  const positionChanged = state?.current?.tourId !== next.current?.tourId || state?.current?.index !== next.current?.index;
  if (deselected && (!sameGraph || next.focusSelection || next.selectedNode !== state?.selectedNode || positionChanged)) deselected = false;
  state = next;
  $("title").textContent = next.title;

  // Follow the extension's tour until the reviewer picks another one here.
  if (next.current && next.current.tourId !== followedTour) {
    followedTour = next.current.tourId;
    selectedTour = next.current.tourId;
  }
  const select = $<HTMLSelectElement>("tour");
  select.replaceChildren(new Option("All nodes", ""), ...next.tours.map((t) => new Option(t.title, t.id)));
  if (!next.tours.some((t) => t.id === selectedTour)) selectedTour = "";
  select.value = selectedTour;

  if (!sameGraph) {
    const ids = new Set(next.nodes.map((n) => n.id));
    cy.elements().remove();
    if (next.multiRepo) cy.add([...new Set(next.nodes.map((n) => n.repo))].map((repo) => ({ data: { id: `repo:${repo}` } })));
    cy.add(next.nodes.map((n) => ({ data: { id: n.id, label: n.label, parent: next.multiRepo ? `repo:${n.repo}` : undefined } })));
    cy.add(
      next.edges
        .filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to)
        .map((e, i) => ({ data: { id: `e${i}`, source: e.from, target: e.to, kind: e.kind, remark: e.remark }, classes: e.kind })),
    );
  }
  decorate();
  if (!sameGraph) layout();
  if (deselected) return;
  const focused = next.selectedNode !== detailedNode || !sameGraph ? focusTourStep(cy, next.tours, next.current, previous) : undefined;
  const selected = next.selectedNode ?? focused;
  if (selected) {
    if (!focused && (selected !== detailedNode || !sameGraph || next.focusSelection)) focusNode(cy, selected);
    detailedNode = selected;
    showNode(selected);
  } else if (detailedNode && !next.nodes.some((node) => node.id === detailedNode)) {
    detailedNode = undefined;
    $("details").textContent = placeholder;
  }
}

function layout(): void {
  cy.layout({ name: "dagre", rankDir: direction, nodeSep: 30, rankSep: 70, fit: true, padding: 20 } as cytoscape.LayoutOptions).run();
}

/** Tour steps get their order number; nodes outside the selected tour are dimmed. */
function decorate(): void {
  if (!state) return;
  const tour = state.tours.find((t) => t.id === selectedTour);
  cy.batch(() => {
    for (const n of state!.nodes) {
      const element = cy.getElementById(n.id);
      const order = tour ? tour.steps.flatMap((s, i) => (s === n.id ? [i + 1] : [])) : [];
      const review = n.reviewStates[selectedTour];
      const marker = review === "Reviewed here" ? "✓" : review === "Reviewed elsewhere" ? "↶" : "○";
      element.data("label", `${marker} ${order.length > 0 ? `${order.join(", ")}. ` : ""}${markCore(n, n.label)}`);
      element.toggleClass("reviewedHere", review === "Reviewed here");
      element.toggleClass("reviewedElsewhere", review === "Reviewed elsewhere");
      element.toggleClass("dim", !!tour && order.length === 0);
    }
    cy.edges().forEach((e) => {
      e.toggleClass("dim", !!tour && !(tour.steps.includes(e.source().id()) && tour.steps.includes(e.target().id())));
    });
    if (detailedNode) showNode(detailedNode);
  });
}

function showNode(id: string): void {
  const node = state?.nodes.find((n) => n.id === id);
  if (!node || !state) return;
  const details = $("details");
  details.replaceChildren();
  const add = (tag: string, text: string, className?: string) => {
    const el = document.createElement(tag);
    el.textContent = text;
    if (className) el.className = className;
    details.appendChild(el);
    return el;
  };
  add("h2", node.label);
  add("div", node.file, "file");
  if (node.classification) add("p", `Classification: ${classificationLabels[node.classification]}`);
  add("p", `${node.reviewStates[selectedTour]}${node.reviewedIn.length > 0 ? `\nReviewed in: ${node.reviewedIn.join(", ")}` : ""}`);
  add("p", node.remark);
  for (const e of state.edges.filter((e) => e.from === id)) {
    const el = add("div", "", "edge");
    el.append(`→ ${e.to} `, Object.assign(document.createElement("span"), { className: "kind", textContent: e.kind }), `\n${e.remark}`);
  }
  for (const e of state.edges.filter((e) => e.to === id)) {
    const el = add("div", "", "edge");
    el.append(`← ${e.from} `, Object.assign(document.createElement("span"), { className: "kind", textContent: e.kind }), `\n${e.remark}`);
  }
}

cy.on("tap", "node[label]", (event) => {
  const id = event.target.id() as string;
  cy.nodes().unselect();
  event.target.select();
  detailedNode = id;
  deselected = false;
  showNode(id);
  vscodeApi.postMessage({ type: "select", id, tourId: selectedTour || undefined });
});
cy.on("tap", (event) => {
  if (event.target !== cy) return;
  cy.nodes().unselect();
  detailedNode = undefined;
  deselected = true;
  $("details").textContent = placeholder;
});
cy.on("dbltap", "node[label]", (event) => {
  vscodeApi.postMessage({ type: "open", id: event.target.id(), tourId: selectedTour || undefined });
});
cy.on("mouseover", "edge", (event) => {
  if (detailedNode) return;
  const data = event.target.data() as { source: string; target: string; kind: string; remark: string };
  $("details").textContent = `${data.source} → ${data.target} (${data.kind})\n\n${data.remark}`;
});
$("tour").addEventListener("change", (event) => {
  selectedTour = (event.target as HTMLSelectElement).value;
  decorate();
});
$("layout").addEventListener("click", () => {
  direction = direction === "LR" ? "TB" : "LR";
  layout();
});
window.addEventListener("message", (event: MessageEvent<GraphState>) => render(event.data));
const reportWidth = () => {
  if (window.innerWidth > 0) vscodeApi.postMessage({ type: "width", width: window.innerWidth });
};
window.addEventListener("resize", reportWidth);
reportWidth();
vscodeApi.postMessage({ type: "ready" });
