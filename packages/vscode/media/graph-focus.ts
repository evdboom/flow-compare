import type cytoscape from "cytoscape";

type Position = { tourId: string; index: number };

export function focusNode(cy: cytoscape.Core, id: string): void {
  const node = cy.getElementById(id);
  if (node.empty()) return;
  if (cy.zoom() < 0.8) cy.zoom(0.8);
  cy.center(node);
}

export function focusTourStep(
  cy: cytoscape.Core,
  tours: { id: string; steps: string[] }[],
  current: Position | undefined,
  previous?: Position,
): void {
  if (!current || (current.tourId === previous?.tourId && current.index === previous.index)) return;
  const id = tours.find((tour) => tour.id === current.tourId)?.steps[current.index];
  if (!id) return;
  focusNode(cy, id);
}
