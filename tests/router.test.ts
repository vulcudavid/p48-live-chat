import { describe, expect, it } from "vitest";
import {
  estimateWaitTimeSeconds,
  inferDepartmentFromContext,
  isPriorityPage,
  routeConversation,
  sortQueueEntries,
  type AgentRoutingState,
  type QueueEntry,
} from "../src/chat/router.js";

describe("Pure routing function, priority FIFO queue & wait time estimation (REQ-T04, REQ-W03, REQ-W04)", () => {
  const baseAgents: AgentRoutingState[] = [
    {
      userId: "agent-1",
      presenceStatus: "online",
      activeConversationsCount: 1,
      maxConcurrentChats: 3,
      skills: ["Echipamente de rezervat"],
    },
    {
      userId: "agent-2",
      presenceStatus: "online",
      activeConversationsCount: 0,
      maxConcurrentChats: 3,
      skills: ["Consumabile", "Obiecte generale"],
    },
    {
      userId: "agent-3",
      presenceStatus: "pauză",
      activeConversationsCount: 0,
      maxConcurrentChats: 3,
      skills: ["Consumabile"],
    },
  ];

  it("infers department from explicit category, pageUrl, or initialMessage keywords", () => {
    expect(inferDepartmentFromContext({ category: "Consumabile" })).toBe("Consumabile");
    expect(inferDepartmentFromContext({ pageUrl: "https://app.vercel.app/rezervari/masini" })).toBe(
      "Echipamente de rezervat"
    );
    expect(inferDepartmentFromContext({ initialMessage: "S-a ars un bec pe hol" })).toBe("Consumabile");
    expect(inferDepartmentFromContext({ initialMessage: "Ușa de la baie nu se închide" })).toBe(
      "Obiecte generale"
    );
    expect(inferDepartmentFromContext({ initialMessage: "Bună ziua" })).toBeNull();
  });

  it("detects priority pages such as checkout, plata, or urgente", () => {
    expect(isPriorityPage("https://shop.example.com/checkout")).toBe(true);
    expect(isPriorityPage("https://app.example.com/plata/taxa")).toBe(true);
    expect(isPriorityPage("https://app.example.com/urgente")).toBe(true);
    expect(isPriorityPage("https://app.example.com/faq")).toBe(false);
    expect(isPriorityPage(null)).toBe(false);
  });

  it("routes to skill-matched online agent with lowest load, ignoring pauză/ocupat/full agents", () => {
    const decision = routeConversation({
      agents: baseAgents,
      queue: [],
      request: {
        conversationId: "conv-new",
        category: "Echipamente de rezervat",
        priority: "normală",
        pageUrl: "https://app-camin-rehearsal.vercel.app/",
        isReturningVisitor: false,
        createdAtMs: 1000,
      },
      waitHistorySeconds: [60, 90],
    });

    expect(decision.queued).toBe(false);
    expect(decision.assignedAgentId).toBe("agent-1");
    expect(decision.department).toBe("Echipamente de rezervat");
    expect(decision.queuePosition).toBe(0);
  });

  it("picks least-loaded eligible agent when multiple agents match or on general fallback", () => {
    const agents: AgentRoutingState[] = [
      {
        userId: "a-busy",
        presenceStatus: "online",
        activeConversationsCount: 2,
        maxConcurrentChats: 3,
        skills: [],
      },
      {
        userId: "a-free",
        presenceStatus: "online",
        activeConversationsCount: 1,
        maxConcurrentChats: 4,
        skills: [],
      },
    ];

    const decision = routeConversation({
      agents,
      queue: [],
      request: {
        conversationId: "conv-2",
        category: "Consumabile",
        priority: "normală",
        pageUrl: null,
        isReturningVisitor: false,
        createdAtMs: 2000,
      },
      waitHistorySeconds: [],
    });

    expect(decision.queued).toBe(false);
    expect(decision.assignedAgentId).toBe("a-free");
  });

  it("falls back to smart FIFO priority queue when all online agents are full or offline", () => {
    const fullAgents: AgentRoutingState[] = [
      {
        userId: "agent-1",
        presenceStatus: "online",
        activeConversationsCount: 3,
        maxConcurrentChats: 3,
        skills: ["Consumabile"],
      },
      {
        userId: "agent-2",
        presenceStatus: "ocupat",
        activeConversationsCount: 0,
        maxConcurrentChats: 3,
        skills: ["Consumabile"],
      },
    ];

    const existingQueue: QueueEntry[] = [
      {
        conversationId: "q-normal-old",
        priority: "normală",
        pageUrl: "https://app.example.com/home",
        isReturningVisitor: false,
        createdAtMs: 1000,
      },
      {
        conversationId: "q-normal-new",
        priority: "normală",
        pageUrl: "https://app.example.com/home",
        isReturningVisitor: false,
        createdAtMs: 2000,
      },
    ];

    // Returning visitor on normal priority jumps ahead of non-returning normal entries
    const decision = routeConversation({
      agents: fullAgents,
      queue: existingQueue,
      request: {
        conversationId: "q-returning",
        category: "Consumabile",
        priority: "normală",
        pageUrl: "https://app.example.com/home",
        isReturningVisitor: true,
        createdAtMs: 3000,
      },
      waitHistorySeconds: [60, 120, 180],
    });

    expect(decision.queued).toBe(true);
    expect(decision.assignedAgentId).toBeNull();
    expect(decision.queuePosition).toBe(1);
    expect(decision.estimatedWaitSeconds).toBeGreaterThan(0);
  });

  it("orders queue FIFO within same tier and boosts returning visitors and checkout pages (REQ-W03)", () => {
    const entries: QueueEntry[] = [
      {
        conversationId: "low-1",
        priority: "scăzută",
        pageUrl: "https://app.example.com/",
        isReturningVisitor: false,
        createdAtMs: 100,
      },
      {
        conversationId: "norm-2",
        priority: "normală",
        pageUrl: "https://app.example.com/",
        isReturningVisitor: false,
        createdAtMs: 300,
      },
      {
        conversationId: "norm-1",
        priority: "normală",
        pageUrl: "https://app.example.com/",
        isReturningVisitor: false,
        createdAtMs: 200,
      },
      {
        conversationId: "checkout-1",
        priority: "normală",
        pageUrl: "https://app.example.com/checkout",
        isReturningVisitor: false,
        createdAtMs: 400,
      },
      {
        conversationId: "returning-1",
        priority: "normală",
        pageUrl: "https://app.example.com/",
        isReturningVisitor: true,
        createdAtMs: 500,
      },
      {
        conversationId: "urgent-1",
        priority: "urgentă",
        pageUrl: "https://app.example.com/",
        isReturningVisitor: false,
        createdAtMs: 600,
      },
    ];

    const sorted = sortQueueEntries(entries);
    expect(sorted.map((e) => e.conversationId)).toEqual([
      "urgent-1",
      "returning-1",
      "checkout-1",
      "norm-1",
      "norm-2",
      "low-1",
    ]);
  });

  it("estimates wait time from historical samples weighted toward recent observations (REQ-W04)", () => {
    // Empty history -> fallback 120s * queuePosition
    expect(estimateWaitTimeSeconds([], 1)).toBe(120);
    expect(estimateWaitTimeSeconds([], 2)).toBe(240);

    // Weighted toward recent samples (last element has highest weight)
    const est1 = estimateWaitTimeSeconds([300, 60, 60], 1);
    expect(est1).toBeGreaterThanOrEqual(60);
    expect(est1).toBeLessThan(180);

    const est2 = estimateWaitTimeSeconds([60, 60, 60], 3);
    expect(est2).toBe(180);
  });

  it("does not mutate input arrays (pure function guarantee)", () => {
    const agentsCopy = structuredClone(baseAgents);
    const queue: QueueEntry[] = [
      {
        conversationId: "q1",
        priority: "normală",
        pageUrl: null,
        isReturningVisitor: false,
        createdAtMs: 100,
      },
    ];
    const queueCopy = structuredClone(queue);

    routeConversation({
      agents: baseAgents,
      queue,
      request: {
        conversationId: "c-pure",
        category: null,
        priority: "normală",
        pageUrl: null,
        isReturningVisitor: false,
        createdAtMs: 200,
      },
      waitHistorySeconds: [45, 90],
    });

    expect(baseAgents).toEqual(agentsCopy);
    expect(queue).toEqual(queueCopy);
  });
});
