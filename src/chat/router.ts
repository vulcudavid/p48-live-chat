export type RoutingPriority = "urgentă" | "normală" | "scăzută";
export type RoutingPresence = "online" | "ocupat" | "pauză";

export interface AgentRoutingState {
  readonly userId: string;
  readonly presenceStatus: RoutingPresence;
  readonly activeConversationsCount: number;
  readonly maxConcurrentChats: number;
  readonly skills: readonly string[];
}

export interface QueueEntry {
  readonly conversationId: string;
  readonly priority: RoutingPriority;
  readonly pageUrl: string | null;
  readonly isReturningVisitor: boolean;
  readonly createdAtMs: number;
}

export interface RoutingRequest {
  readonly conversationId: string;
  readonly category?: string | null;
  readonly priority: RoutingPriority;
  readonly pageUrl?: string | null;
  readonly initialMessage?: string | null;
  readonly isReturningVisitor: boolean;
  readonly createdAtMs: number;
}

export interface RoutingDecision {
  readonly assignedAgentId: string | null;
  readonly queued: boolean;
  readonly queuePosition: number;
  readonly estimatedWaitSeconds: number;
  readonly department: string | null;
}

const PRIORITY_PAGE_PATTERNS = ["/checkout", "/plata", "/payment", "/urgente", "/urgent"];

const DEPARTMENT_KEYWORDS: ReadonlyArray<{ department: string; keywords: readonly string[] }> = [
  {
    department: "Echipamente de rezervat",
    keywords: ["echipament", "masin", "mașin", "spalat", "spălat", "uscat", "uscator", "rezerv"],
  },
  {
    department: "Consumabile",
    keywords: ["consumabil", "bec", "detergent", "sapun", "săpun", "hartie", "hârtie"],
  },
  {
    department: "Obiecte generale",
    keywords: ["obiect", "usa", "ușă", "geam", "toalet", "baie", "robinet", "pat", "scaun"],
  },
];

export function inferDepartmentFromContext(ctx: {
  category?: string | null;
  pageUrl?: string | null;
  initialMessage?: string | null;
}): string | null {
  const explicit = ctx.category?.trim();
  if (explicit) {
    return explicit;
  }

  const haystack = `${ctx.pageUrl ?? ""} ${ctx.initialMessage ?? ""}`.toLowerCase();
  if (!haystack.trim()) {
    return null;
  }

  for (const rule of DEPARTMENT_KEYWORDS) {
    if (rule.keywords.some((kw) => haystack.includes(kw))) {
      return rule.department;
    }
  }

  return null;
}

export function isPriorityPage(pageUrl: string | null | undefined): boolean {
  if (!pageUrl) {
    return false;
  }
  const lower = pageUrl.toLowerCase();
  return PRIORITY_PAGE_PATTERNS.some((pattern) => lower.includes(pattern));
}

function priorityScore(entry: QueueEntry): number {
  const base =
    entry.priority === "urgentă" ? 300 : entry.priority === "normală" ? 200 : 100;
  const returningBoost = entry.isReturningVisitor ? 50 : 0;
  const pageBoost = isPriorityPage(entry.pageUrl) ? 40 : 0;
  return base + returningBoost + pageBoost;
}

export function sortQueueEntries(entries: readonly QueueEntry[]): QueueEntry[] {
  return [...entries].sort((a, b) => {
    const scoreDiff = priorityScore(b) - priorityScore(a);
    if (scoreDiff !== 0) {
      return scoreDiff;
    }
    const timeDiff = a.createdAtMs - b.createdAtMs;
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return a.conversationId.localeCompare(b.conversationId);
  });
}

export function estimateWaitTimeSeconds(
  waitHistorySeconds: readonly number[],
  queuePosition: number
): number {
  const pos = Math.max(1, Math.floor(queuePosition));
  const validSamples = waitHistorySeconds.filter((s) => Number.isFinite(s) && s > 0);

  if (validSamples.length === 0) {
    return 120 * pos;
  }

  // Linearly increasing weights toward the most recent samples
  let weightedSum = 0;
  let totalWeight = 0;
  for (let i = 0; i < validSamples.length; i++) {
    const weight = i + 1;
    weightedSum += validSamples[i]! * weight;
    totalWeight += weight;
  }

  const baseWait = Math.max(30, Math.round(weightedSum / totalWeight));
  return baseWait * pos;
}

function selectLeastLoadedAgent(candidates: readonly AgentRoutingState[]): AgentRoutingState | null {
  if (candidates.length === 0) {
    return null;
  }
  const sorted = [...candidates].sort((a, b) => {
    const ratioA = a.activeConversationsCount / Math.max(1, a.maxConcurrentChats);
    const ratioB = b.activeConversationsCount / Math.max(1, b.maxConcurrentChats);
    if (ratioA !== ratioB) {
      return ratioA - ratioB;
    }
    if (a.activeConversationsCount !== b.activeConversationsCount) {
      return a.activeConversationsCount - b.activeConversationsCount;
    }
    return a.userId.localeCompare(b.userId);
  });
  return sorted[0] ?? null;
}

export function routeConversation(input: {
  agents: readonly AgentRoutingState[];
  queue: readonly QueueEntry[];
  request: RoutingRequest;
  waitHistorySeconds: readonly number[];
}): RoutingDecision {
  const department = inferDepartmentFromContext({
    category: input.request.category,
    pageUrl: input.request.pageUrl,
    initialMessage: input.request.initialMessage,
  });

  const eligible = input.agents.filter(
    (a) => a.presenceStatus === "online" && a.activeConversationsCount < a.maxConcurrentChats
  );

  let chosen: AgentRoutingState | null = null;
  if (eligible.length > 0) {
    if (department) {
      const deptLower = department.toLowerCase();
      const skillMatched = eligible.filter((a) =>
        a.skills.some((s) => s.toLowerCase() === deptLower)
      );
      chosen = selectLeastLoadedAgent(skillMatched) ?? selectLeastLoadedAgent(eligible);
    } else {
      chosen = selectLeastLoadedAgent(eligible);
    }
  }

  if (chosen) {
    return {
      assignedAgentId: chosen.userId,
      queued: false,
      queuePosition: 0,
      estimatedWaitSeconds: 0,
      department,
    };
  }

  const newEntry: QueueEntry = {
    conversationId: input.request.conversationId,
    priority: input.request.priority,
    pageUrl: input.request.pageUrl ?? null,
    isReturningVisitor: input.request.isReturningVisitor,
    createdAtMs: input.request.createdAtMs,
  };

  const withoutDuplicate = input.queue.filter(
    (q) => q.conversationId !== input.request.conversationId
  );
  const orderedQueue = sortQueueEntries([...withoutDuplicate, newEntry]);
  const queuePosition =
    orderedQueue.findIndex((q) => q.conversationId === input.request.conversationId) + 1;

  return {
    assignedAgentId: null,
    queued: true,
    queuePosition,
    estimatedWaitSeconds: estimateWaitTimeSeconds(input.waitHistorySeconds, queuePosition),
    department,
  };
}
