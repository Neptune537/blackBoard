import type {
  Project,
  TicketComment,
  TicketPriority,
  TicketStatus,
  WorkItem,
} from '../types/blackboard';

export const TICKET_STATUS_ORDER: TicketStatus[] = [
  'triage',
  'in_progress',
  'in_review',
  'blocked',
  'done',
];

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  triage: 'Triage',
  in_progress: 'In Progress',
  in_review: 'In Review',
  blocked: 'Blocked',
  done: 'Done',
};

export const TICKET_PRIORITY_LABELS: Record<TicketPriority, string> = {
  p0: 'P0 · Critical',
  p1: 'P1 · High',
  p2: 'P2 · Normal',
  p3: 'P3 · Low',
};

export const TICKET_KIND_LABELS: Record<WorkItem['kind'], string> = {
  bug: 'Bug',
  feature: 'Feature',
  task: 'Task',
  agent_run: 'Agent Run',
};

/**
 * Normalizes a short uppercase project key (e.g. "robo-2" -> "ROBO2").
 */
export function normalizeProjectKey(raw: string): string {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  return cleaned.length >= 2 ? cleaned : 'PROJ';
}

/**
 * Computes the next sequential issue number and key for a project (e.g. "ROBO-104").
 */
export function nextTicketKeyForProject(
  project: Project,
  existingTickets: WorkItem[],
): { number: number; key: string } {
  const maxNum = existingTickets
    .filter((t) => t.projectId === project.id)
    .reduce((max, t) => Math.max(max, t.number), 100);
  const nextNumber = maxNum + 1;
  return { number: nextNumber, key: `${project.key}-${nextNumber}` };
}

export interface TicketFilterCriteria {
  projectId: string; // 'all' or specific project id
  status: 'all' | TicketStatus;
  priority: 'all' | TicketPriority;
  query: string;
}

const PRIORITY_RANK: Record<TicketPriority, number> = {
  p0: 0,
  p1: 1,
  p2: 2,
  p3: 3,
};

/**
 * Filters and sorts tickets by priority then recency.
 */
export function filterTickets(
  tickets: WorkItem[],
  criteria: TicketFilterCriteria,
): WorkItem[] {
  const q = criteria.query.trim().toLowerCase();
  return tickets
    .filter((ticket) => {
      if (criteria.projectId !== 'all' && ticket.projectId !== criteria.projectId) {
        return false;
      }
      if (criteria.status !== 'all' && ticket.status !== criteria.status) {
        return false;
      }
      if (criteria.priority !== 'all' && ticket.priority !== criteria.priority) {
        return false;
      }
      if (q) {
        const haystack = [
          ticket.key,
          ticket.title,
          ticket.description,
          ticket.assignee,
          ticket.branchOrPr ?? '',
          ...ticket.labels,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (a.status === 'done' && b.status !== 'done') return 1;
      if (b.status === 'done' && a.status !== 'done') return -1;
      const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (pDiff !== 0) return pDiff;
      return b.updatedAt - a.updatedAt;
    });
}

/**
 * Upserts a ticket cleanly while keeping newest updates intact.
 */
export function upsertTicket(tickets: WorkItem[], incoming: WorkItem): WorkItem[] {
  const idx = tickets.findIndex((t) => t.id === incoming.id);
  if (idx === -1) {
    return [incoming, ...tickets];
  }
  const copy = [...tickets];
  copy[idx] = incoming;
  return copy;
}

/**
 * Appends a comment to a specific ticket idempotently and updates its timestamp.
 */
export function appendTicketComment(
  tickets: WorkItem[],
  ticketId: string,
  comment: TicketComment,
): WorkItem[] {
  return tickets.map((ticket) => {
    if (ticket.id !== ticketId) return ticket;
    if (ticket.comments.some((c) => c.id === comment.id)) return ticket;
    return {
      ...ticket,
      comments: [...ticket.comments, comment],
      updatedAt: Math.max(ticket.updatedAt, comment.createdAt),
    };
  });
}

/**
 * Computes open, blocked, and total ticket counts per project.
 */
export function computeProjectCounts(
  projects: Project[],
  tickets: WorkItem[],
): Record<string, { total: number; open: number; blocked: number }> {
  const counts: Record<string, { total: number; open: number; blocked: number }> = {};
  for (const p of projects) {
    counts[p.id] = { total: 0, open: 0, blocked: 0 };
  }
  for (const t of tickets) {
    if (!counts[t.projectId]) {
      counts[t.projectId] = { total: 0, open: 0, blocked: 0 };
    }
    counts[t.projectId].total += 1;
    if (t.status !== 'done') counts[t.projectId].open += 1;
    if (t.status === 'blocked') counts[t.projectId].blocked += 1;
  }
  return counts;
}
