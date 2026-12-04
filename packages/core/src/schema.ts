import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9_.-]+$/, "use letters, digits, '_', '.' or '-'");
const sha = z.string().regex(/^[0-9a-f]{40}$/, "must be a full 40-character commit SHA");

/** Repository-relative path with forward slashes; absolute paths and '..' are rejected. */
const repoPath = z
  .string()
  .min(1)
  .refine(
    (p) => !p.startsWith("/") && !/^[A-Za-z]:/.test(p) && !p.includes("\\") && !p.split("/").includes(".."),
    "must be a repository-relative path with forward slashes and without '..'",
  );

export const edgeKinds = [
  "calls",
  "uses",
  "tests",
  "maps-to",
  "migrates",
  "configures",
  "contract",
  "documents",
] as const;

export const repoSchema = z
  .object({
    id,
    /** Local clone path, absolute or relative to the flow file. */
    path: z.string().min(1),
    base: z.string().min(1),
    head: z.string().min(1),
    /** Merge base of base and head at the time the flow was written. */
    baseSha: sha,
    headSha: sha,
  })
  .strict();

export const nodeSchema = z
  .object({
    id,
    repo: id,
    file: repoPath,
    /** Hunk ids from `collect`. Omit to cover the whole file. */
    hunks: z.array(z.string().min(1)).min(1).optional(),
    label: z.string().min(1).optional(),
    classification: z.enum(["core", "supporting", "context"]).optional(),
    remark: z.string().min(1),
  })
  .strict();

export const edgeSchema = z
  .object({
    from: id,
    to: id,
    kind: z.enum(edgeKinds),
    remark: z.string().min(1),
  })
  .strict();

export const tourSchema = z
  .object({
    id,
    title: z.string().min(1),
    description: z.string().min(1).optional(),
    steps: z.array(id).min(1),
  })
  .strict();

export const ignoredSchema = z
  .object({
    repo: id,
    file: repoPath,
    hunks: z.array(z.string().min(1)).min(1).optional(),
    reason: z.string().min(1),
  })
  .strict();

export const flowSchema = z
  .object({
    version: z.literal(1),
    title: z.string().min(1),
    description: z.string().min(1).optional(),
    /** `draft` follows the diff (one node per file, from `collect`); `curated` has been refined into the code flow. */
    status: z.enum(["draft", "curated"]),
    repos: z.array(repoSchema).min(1),
    nodes: z.array(nodeSchema),
    edges: z.array(edgeSchema).default([]),
    tours: z.array(tourSchema).default([]),
    ignored: z.array(ignoredSchema).default([]),
  })
  .strict();

export type FlowDocument = z.infer<typeof flowSchema>;
export type FlowRepo = z.infer<typeof repoSchema>;
export type FlowNode = z.infer<typeof nodeSchema>;
export type NodeClassification = NonNullable<FlowNode["classification"]>;
export type FlowEdge = z.infer<typeof edgeSchema>;
export type FlowTour = z.infer<typeof tourSchema>;
export type EdgeKind = (typeof edgeKinds)[number];
