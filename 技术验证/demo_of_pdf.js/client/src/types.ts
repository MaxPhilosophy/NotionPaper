export interface NormalizedRect {
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type BlockType =
  | "title"
  | "meta"
  | "heading"
  | "paragraph"
  | "figure"
  | "table"
  | "equation"
  | "footnote"
  | "reference";

export interface Block {
  id: string;
  type: BlockType;
  rects: NormalizedRect[];
  text: string;
  page: number;
  translation?: string;
  insight?: string;
  enricTitle?: string;
  level?: number;
  number?: string;
  chapterId?: string;
  equationNumber?: number;
  refNumber?: number;
  label?: string;
  caption?: string;
  imageRects?: [number, number, number, number][];
  mineruLocator?: string;
  parseTier?: string;
  hasVisualAsset?: boolean;
}

export interface Chapter {
  id: string;
  title: string;
  level: number;
  number?: string | null;
  parentId: string | null;
  children: string[];
  startPage: number;
  endPage: number;
  anchorBlockId: string | null;
  headingBlockId?: string | null;
  blockIds: string[];
}

export interface WikiEntity {
  id: string;
  term: string;
  kind: WikiKind;
  blockId: string;
  rects: NormalizedRect[];
  summary: string;
  refTarget?: string;
  refLabel?: string;
}

export type WikiKind = "concept" | "method" | "metric" | "dataset" | "tool" | "figure" | "table" | "citation";

export interface PageMeta {
  page: number;
  widthPt: number;
  heightPt: number;
}

export interface ManifestMeta {
  titleZh?: string;
  subtitleZh?: string;
  authors?: string;
  venue?: string;
  year?: number;
  summary?: string;
  parser?: string;
}

export interface Manifest {
  docId: string;
  title: string;
  meta: ManifestMeta;
  pdfUrl: string;
  pageMeta: PageMeta[];
  frontBlockIds: string[];
  chapters: Chapter[];
  blocks: Record<string, Block>;
  blockOrder: string[];
  wikiEntities: WikiEntity[];
}

export type HighlightColor = "amber" | "mint" | "rose" | "sky" | "violet";

export const HIGHLIGHT_COLORS: { id: HighlightColor; label: string }[] = [
  { id: "amber", label: "琥珀黄" },
  { id: "mint", label: "薄荷绿" },
  { id: "rose", label: "蔷薇粉" },
  { id: "sky", label: "天空蓝" },
  { id: "violet", label: "暮山紫" },
];

export interface Annotation {
  id: string;
  docId: string;
  page: number;
  rects: NormalizedRect[];
  color: HighlightColor;
  text: string;
  note: string;
  blockId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PendingSelection {
  page: number;
  rects: NormalizedRect[];
  text: string;
  anchor: DOMRect;
}

export interface ScrollTarget {
  page: number;
  /** 0..1，页面内纵向位置 */
  y: number;
  offset?: number;
  behavior?: ScrollBehavior;
  ts: number;
}

export interface AgentSample {
  blockId: string;
  field: "insight" | "agentExtra";
  content: string;
}

export interface AgentFill {
  blockId: string;
  field: "translation" | "insight" | "agentExtra";
  rawField: string;
  content: string;
  source: "sample" | "api" | "manual";
  ts: number;
}

export interface AgentContract {
  version: string;
  parser: string;
  zeroDisplacement: {
    statement: string;
    guarantees: string[];
    geometryHash: string;
  };
  orchestrator: {
    name: string;
    responsibilities: string[];
    mustNot: string[];
  };
  subAgents: {
    id: string;
    name: string;
    output: string;
    slot: string;
    mode: string;
  }[];
  mcpTools: {
    name: string;
    input: string;
    output: string;
    usedBy: string[];
    writesGeometry: boolean | string;
  }[];
  contentSlots: {
    slot: string;
    format: string;
    owner: string;
    container: string;
    geometryMutable: boolean | string;
    filled?: number;
    total?: number;
  }[];
  fillEndpoint: string;
  samples: Record<string, Partial<Record<"insight" | "agentExtra", string>>>;
}
