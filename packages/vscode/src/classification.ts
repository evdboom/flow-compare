import type { FlowNode, NodeClassification } from "@flow-compare/core";

export const classificationLabels: Record<NodeClassification, string> = {
  core: "Core",
  supporting: "Support",
  context: "Context",
};

/** Prefixes Core node names with a star; other nodes keep their name. */
export const markCore = (node: Pick<FlowNode, "classification">, name: string): string => (node.classification === "core" ? `★ ${name}` : name);
