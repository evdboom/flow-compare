export type DiffPlacement = "auto" | "split" | "overGraph";

/** Where a diff opens: the focused group, an existing non-graph group, the graph's group, or a new split. */
export function chooseDiffGroup(options: {
  mode: DiffPlacement;
  activeHasGraph: boolean;
  hasOtherGroup: boolean;
  graphWidth: number | undefined;
  splitMinWidth: number;
}): "active" | "other" | "graph" | "beside" {
  const { mode, activeHasGraph, hasOtherGroup, graphWidth, splitMinWidth } = options;
  if (!activeHasGraph) return "active";
  if (mode === "overGraph") return "graph";
  if (hasOtherGroup) return "other";
  if (mode === "split") return "beside";
  // Without a measurement, prefer keeping the graph visible.
  return graphWidth === undefined || graphWidth >= splitMinWidth ? "beside" : "graph";
}
