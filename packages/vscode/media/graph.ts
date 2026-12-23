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
let localSelection = false;
let hovered: cytoscape.SingularElementArgument | undefined;
let pendingReview: Extract<GraphMessage, { type: "toggleReview" }> | undefined;
const interactive = "node[label], edge";
const graphHelp = $("details").textContent;

const cy = cytoscape({
  container: $("graph"),
  autounselectify: true,
  boxSelectionEnabled: false,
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
    { selector: ".selected, .hovered", style: { opacity: 1 } },
    { selector: "node.selected", style: { "border-color": css("--vscode-focusBorder"), "border-style": "solid", "border-width": 3 } },
    { selector: ":parent", style: { label: "data(id)", "text-valign": "top", "background-opacity": 0.04, "border-style": "dashed", color: css("--vscode-descriptionForeground") } },
    {
      selector: "edge",
      style: {
        label: "data(kind)",
        "font-size": "9px",
        color: css("--vscode-descriptionForeground"),
        "text-background-color": css("--vscode-editor-background"),
        "text-background-opacity": 1,
        "text-events": "yes",
        width: 1.5,
        "curve-style": "bezier",
        "target-arrow-shape": "triangle",
        "line-color": css("--vscode-descriptionForeground"),
        "target-arrow-color": css("--vscode-descriptionForeground"),
      },
    },
    { selector: "edge.tests, edge.documents", style: { "line-style": "dashed" } },
    { selector: "edge.selected", style: { width: 3, "line-color": css("--vscode-focusBorder"), "target-arrow-color": css("--vscode-focusBorder") } },
    { selector: ".hovered", style: { "overlay-color": css("--vscode-focusBorder"), "overlay-opacity": 0.2, "overlay-padding": 5 } },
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
  const previousSelection = cy.nodes(".selected").first().id();
  // Edge selections and deselection stay local until the extension requests a different graph position.
  const positionChanged = state?.current?.tourId !== next.current?.tourId || state?.current?.index !== next.current?.index;
  if (!sameGraph || next.focusSelection || next.selectedNode !== state?.selectedNode || positionChanged) localSelection = false;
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
    hovered = undefined;
    cy.elements().remove();
    if (next.multiRepo) cy.add([...new Set(next.nodes.map((n) => n.repo))].map((repo) => ({ data: { id: `repo:${repo}` } })));
    cy.add(next.nodes.map((n) => ({ data: { id: n.id, label: n.label, parent: next.multiRepo ? `repo:${n.repo}` : undefined } })));
    cy.add(
      next.edges
        .filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to)
        .map((e, i) => ({ data: { id: `edge:${i}`, source: e.from, target: e.to, kind: e.kind, remark: e.remark }, classes: e.kind })),
    );
  }
  decorate();
  if (!sameGraph) layout();
  if (!localSelection) {
    const focused = next.selectedNode !== previousSelection || !sameGraph ? focusTourStep(cy, next.tours, next.current, previous) : undefined;
    const selected = next.selectedNode ?? focused;
    if (selected && !focused && (selected !== previousSelection || !sameGraph || next.focusSelection)) focusNode(cy, selected);
    selectElement(cy.getElementById(selected ?? previousSelection ?? ""));
  }
  showDetails();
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
  });
}

function selectElement(element?: cytoscape.SingularElementArgument | cytoscape.CollectionReturnValue): void {
  cy.elements(".selected").removeClass("selected");
  element?.addClass("selected");
}

function showDetails(): void {
  const selected = cy.elements(".selected");
  const element = selected.nonempty() ? selected.first() : hovered;
  if (!element) {
    $("details").textContent = graphHelp;
  } else if (element.isNode()) {
    showNode(element.id());
  } else {
    const { source, target, kind, remark } = element.data() as { source: string; target: string; kind: string; remark: string };
    $("details").textContent = `${source} → ${target} (${kind})\n\n${remark}`;
  }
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

function interactiveTarget(target: cytoscape.SingularElementArgument | cytoscape.Core): cytoscape.SingularElementArgument | undefined {
  return "is" in target && target.is(interactive) ? target : undefined;
}

function hoverElement(element: cytoscape.SingularElementArgument | undefined): void {
  if (hovered === element) return;
  hovered?.removeClass("hovered");
  hovered = element;
  hovered?.addClass("hovered");
  if (cy.elements(".selected").empty()) showDetails();
}

cy.on("tap", (event) => {
  const element = interactiveTarget(event.target);
  selectElement(element);
  localSelection = !element?.isNode();
  if (!element && hovered) hoverElement(undefined);
  else showDetails();
  if (element?.isNode()) vscodeApi.postMessage({ type: "select", id: element.id(), tourId: selectedTour || undefined });
});
cy.on("dbltap", "node[label]", (event) => {
  vscodeApi.postMessage({ type: "open", id: event.target.id(), tourId: selectedTour || undefined });
});
cy.on("cxttapstart", (event) => {
  const node = interactiveTarget(event.target);
  pendingReview = state && node?.isNode()
    ? { type: "toggleReview", id: node.id(), tourId: selectedTour || undefined, flowRevision: state.flowRevision }
    : undefined;
});
cy.on("cxttap", "node[label]", (event) => {
  const review = pendingReview;
  pendingReview = undefined;
  if (review && review.id === event.target.id()) vscodeApi.postMessage(review);
});
cy.on("mousemove", (event) => hoverElement(interactiveTarget(event.target)));
cy.on("mouseout", (event) => {
  if (event.target === cy) hoverElement(undefined);
});
$("tour").addEventListener("change", (event) => {
  selectedTour = (event.target as HTMLSelectElement).value;
  decorate();
  showDetails();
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
