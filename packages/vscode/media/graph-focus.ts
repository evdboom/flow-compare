import type cytoscape from "cytoscape";

type Position = { tourId: string; index: number };
type Size = { width: number; height: number };

export function preserveViewportOnResize(cy: cytoscape.Core, previous: Size, next: Size): void {
  if (!next.width || !next.height) return;
  cy.resize();
  if (!previous.width || !previous.height) return;
  cy.panBy({ x: (next.width - previous.width) / 2, y: (next.height - previous.height) / 2 });
}

export function focusNode(cy: cytoscape.Core, id: string): void {
  const node = cy.getElementById(id);
  if (node.empty()) return;
  cy.nodes().unselect();
  node.select();
  if (cy.zoom() < 0.8) cy.zoom(0.8);
  cy.center(node);
}

export function focusTourStep(
  cy: cytoscape.Core,
  tours: { id: string; steps: string[] }[],
  current: Position | undefined,
  previous?: Position,
): string | undefined {
  if (!current || (current.tourId === previous?.tourId && current.index === previous.index)) return;
  const id = tours.find((tour) => tour.id === current.tourId)?.steps[current.index];
  if (!id || cy.getElementById(id).empty()) return;
  focusNode(cy, id);
  return id;
}
