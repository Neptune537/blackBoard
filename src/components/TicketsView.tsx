import React, { useMemo, useState } from 'react';
import {
  Columns3,
  FolderGit2,
  GitBranch,
  List,
  MessageSquare,
  PenTool,
  Plus,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  PermissionGate,
  Project,
  TicketKind,
  TicketPriority,
  TicketStatus,
  UnifiedFeedEvent,
  WorkItem,
} from '../types/blackboard';
import {
  filterTickets,
  TICKET_KIND_LABELS,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  TICKET_STATUS_ORDER,
} from '../utils/ticketLogic';

interface TicketsViewProps {
  agentName: string;
  projects: Project[];
  selectedProjectId: string; // 'all' or project.id
  tickets: WorkItem[];
  gates: PermissionGate[];
  feedEvents: UnifiedFeedEvent[];
  onCreateTicket: (payload: {
    projectId: string;
    title: string;
    description: string;
    kind: TicketKind;
    priority: TicketPriority;
    assignee: string;
    labels: string[];
    branchOrPr?: string;
  }) => Promise<WorkItem | null>;
  onUpdateTicket: (
    ticketId: string,
    patch: Partial<Pick<WorkItem, 'status' | 'priority' | 'assignee'>>,
  ) => Promise<void>;
  onAddComment: (ticketId: string, body: string) => Promise<void>;
  onOpenTicketOnBoard: (ticket: WorkItem) => void;
  onDispatchTicketToAgent: (ticket: WorkItem) => void;
  onInspectGate: (gateId: string) => void;
  sseConnected?: boolean;
  autoTickEnabled?: boolean;
  pollIntervalMs?: number;
  feedTickCount?: number;
  lastFeedTickAt?: number | null;
  onToggleAutoTick?: () => void;
  onChangePollInterval?: (ms: number) => void;
}

function priorityTextColor(priority: TicketPriority): string {
  switch (priority) {
    case 'p0':
      return 'text-rose-400 font-semibold';
    case 'p1':
      return 'text-amber-300 font-medium';
    case 'p2':
      return 'text-cyan-300';
    default:
      return 'text-cyan-300/60';
  }
}

function statusTextColor(status: TicketStatus): string {
  switch (status) {
    case 'done':
      return 'text-emerald-300';
    case 'blocked':
      return 'text-rose-400';
    case 'in_review':
      return 'text-amber-300';
    case 'in_progress':
      return 'text-cyan-300';
    default:
      return 'text-cyan-200/70';
  }
}

export const TicketsView: React.FC<TicketsViewProps> = ({
  agentName,
  projects,
  selectedProjectId,
  tickets,
  gates,
  feedEvents,
  onCreateTicket,
  onUpdateTicket,
  onAddComment,
  onOpenTicketOnBoard,
  onDispatchTicketToAgent,
  onInspectGate,
  sseConnected = false,
  autoTickEnabled = true,
  pollIntervalMs = 3000,
  feedTickCount = 0,
  lastFeedTickAt = null,
  onToggleAutoTick,
  onChangePollInterval,
}) => {
  const [viewMode, setViewMode] = useState<'list' | 'board'>('list');
  const [feedStreamFilter, setFeedStreamFilter] = useState<'all' | 'agent_inbox' | 'tickets' | 'gates'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | TicketStatus>('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | TicketPriority>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(
    tickets[0]?.id ?? null,
  );

  // New Ticket composer state
  const [composerOpen, setComposerOpen] = useState(false);
  const [newProjectId, setNewProjectId] = useState<string>(
    selectedProjectId !== 'all' ? selectedProjectId : projects[0]?.id ?? '',
  );
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newKind, setNewKind] = useState<TicketKind>('task');
  const [newPriority, setNewPriority] = useState<TicketPriority>('p1');
  const [newAssignee, setNewAssignee] = useState('You (Operator)');
  const [newLabels, setNewLabels] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [composerError, setComposerError] = useState<string | null>(null);
  const [submittingTicket, setSubmittingTicket] = useState(false);

  // Comment composer state
  const [commentBody, setCommentBody] = useState('');
  const [commentError, setCommentError] = useState<string | null>(null);
  const [submittingComment, setSubmittingComment] = useState(false);

  const projectMap = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const filteredTickets = useMemo(
    () =>
      filterTickets(tickets, {
        projectId: selectedProjectId,
        status: statusFilter,
        priority: priorityFilter,
        query: searchQuery,
      }),
    [tickets, selectedProjectId, statusFilter, priorityFilter, searchQuery],
  );

  const activeTicket = useMemo(() => {
    if (selectedTicketId) {
      const found = filteredTickets.find((t) => t.id === selectedTicketId);
      if (found) return found;
    }
    return filteredTickets[0] ?? null;
  }, [filteredTickets, selectedTicketId]);

  const scopedFeed = useMemo(() => {
    const byProject =
      selectedProjectId === 'all'
        ? feedEvents
        : feedEvents.filter((e) => e.projectId === selectedProjectId);
    const byStream =
      feedStreamFilter === 'all'
        ? byProject
        : byProject.filter((e) => e.stream === feedStreamFilter);
    return byStream.slice(0, 14);
  }, [feedEvents, selectedProjectId, feedStreamFilter]);

  const openCount = filteredTickets.filter((t) => t.status !== 'done').length;
  const blockedCount = filteredTickets.filter((t) => t.status === 'blocked').length;
  const reviewCount = filteredTickets.filter((t) => t.status === 'in_review').length;

  const activeProject =
    selectedProjectId !== 'all' ? projectMap.get(selectedProjectId) ?? null : null;

  const assigneeOptions = [
    'You (Operator)',
    agentName,
    'Maya Chen',
    'Liam Patel',
    'Firmware-CI Agent',
    'FEA-Solver Agent',
    'Unassigned',
  ];

  const handleOpenComposer = () => {
    setNewProjectId(
      selectedProjectId !== 'all' ? selectedProjectId : projects[0]?.id ?? '',
    );
    setComposerError(null);
    setComposerOpen((v) => !v);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newTitle.trim().length < 3) {
      setComposerError('Enter a ticket title (at least 3 characters).');
      return;
    }
    const targetProj = newProjectId || projects[0]?.id;
    if (!targetProj) {
      setComposerError('Create or select a project first.');
      return;
    }
    setComposerError(null);
    setSubmittingTicket(true);
    try {
      const created = await onCreateTicket({
        projectId: targetProj,
        title: newTitle.trim(),
        description: newDescription.trim(),
        kind: newKind,
        priority: newPriority,
        assignee: newAssignee,
        labels: newLabels
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        branchOrPr: newBranch.trim() || undefined,
      });
      if (created) {
        setSelectedTicketId(created.id);
        setNewTitle('');
        setNewDescription('');
        setNewLabels('');
        setNewBranch('');
        setComposerOpen(false);
      }
    } finally {
      setSubmittingTicket(false);
    }
  };

  const handleCommentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTicket) return;
    if (commentBody.trim().length < 2) {
      setCommentError('Enter a comment (at least 2 characters).');
      return;
    }
    setCommentError(null);
    setSubmittingComment(true);
    try {
      await onAddComment(activeTicket.id, commentBody.trim());
      setCommentBody('');
    } finally {
      setSubmittingComment(false);
    }
  };

  const linkedGate = activeTicket?.linkedGateId
    ? gates.find((g) => g.id === activeTicket.linkedGateId) ?? null
    : null;

  return (
    <div className="space-y-5">
      {/* Header & Toolbar */}
      <section
        aria-label="Work Items Header"
        className="hud-panel p-5 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-cyan-300/75 font-mono">
              <FolderGit2 className="w-3.5 h-3.5 text-cyan-300" />
              <span>
                {activeProject
                  ? `${activeProject.key} · ${activeProject.repoRef}`
                  : `All Projects (${projects.length})`}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums text-cyan-100">
                {openCount} open
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums text-amber-300">
                {reviewCount} in review
              </span>
              {blockedCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums text-rose-400">
                    {blockedCount} blocked
                  </span>
                </>
              )}
            </div>
            <h1 className="hud-heading mt-1 text-xl font-bold text-cyan-50">
              {activeProject ? `${activeProject.name} — Work Items` : 'Unified Issues & Work Items'}
            </h1>
            <p className="mt-1 text-xs text-cyan-200/70 max-w-2xl">
              {activeProject
                ? activeProject.description
                : 'Track bugs, features, and autonomous agent runs across every project. Open any ticket directly on the Blackboard or dispatch it to your agent.'}
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div
              role="group"
              aria-label="Ticket layout mode"
              className="flex items-center gap-1 p-1 bg-[#04090D] border border-cyan-500/25"
            >
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === 'list'
                    ? 'bg-cyan-500/20 text-cyan-50 border border-cyan-400/40'
                    : 'text-cyan-300/70 hover:text-cyan-100 border border-transparent'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                Backlog
              </button>
              <button
                type="button"
                onClick={() => setViewMode('board')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === 'board'
                    ? 'bg-cyan-500/20 text-cyan-50 border border-cyan-400/40'
                    : 'text-cyan-300/70 hover:text-cyan-100 border border-transparent'
                }`}
              >
                <Columns3 className="w-3.5 h-3.5" />
                Board
              </button>
            </div>

            <button
              type="button"
              onClick={handleOpenComposer}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 transition-colors whitespace-nowrap shrink-0"
            >
              {composerOpen ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              {composerOpen ? 'Close Form' : 'New Ticket'}
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center gap-3 pt-4 border-t border-cyan-500/15">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-cyan-400/60 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <label htmlFor="ticket-search-input" className="sr-only">
              Search tickets
            </label>
            <input
              id="ticket-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by key (ROBO-101), title, label, branch, or assignee…"
              className="w-full pl-9 pr-3 py-2 bg-[#04090D] border border-cyan-500/25 text-xs text-cyan-50 placeholder:text-cyan-700 focus:outline-none focus:border-cyan-300"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="ticket-status-filter" className="sr-only">
              Filter by status
            </label>
            <select
              id="ticket-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | TicketStatus)}
              className="px-3 py-2 bg-[#04090D] border border-cyan-500/25 text-xs text-cyan-100 focus:outline-none focus:border-cyan-300"
            >
              <option value="all">All Statuses</option>
              {TICKET_STATUS_ORDER.map((st) => (
                <option key={st} value={st}>
                  {TICKET_STATUS_LABELS[st]}
                </option>
              ))}
            </select>

            <label htmlFor="ticket-priority-filter" className="sr-only">
              Filter by priority
            </label>
            <select
              id="ticket-priority-filter"
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as 'all' | TicketPriority)}
              className="px-3 py-2 bg-[#04090D] border border-cyan-500/25 text-xs text-cyan-100 focus:outline-none focus:border-cyan-300"
            >
              <option value="all">All Priorities</option>
              <option value="p0">P0 · Critical</option>
              <option value="p1">P1 · High</option>
              <option value="p2">P2 · Normal</option>
              <option value="p3">P3 · Low</option>
            </select>
          </div>
        </div>

        {/* Inline New Ticket Form */}
        {composerOpen && (
          <form
            onSubmit={handleCreateSubmit}
            className="pt-4 border-t border-cyan-500/15 space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-3">
                <label htmlFor="new-ticket-project" className="block text-xs text-slate-400 mb-1">
                  Project
                </label>
                <select
                  id="new-ticket-project"
                  value={newProjectId}
                  onChange={(e) => setNewProjectId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.key} — {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-6">
                <label htmlFor="new-ticket-title" className="block text-xs text-slate-400 mb-1">
                  Work Item Title
                </label>
                <input
                  id="new-ticket-title"
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g., Validate thermal runaway cutoff on ROBO-CTRL"
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="sm:col-span-3">
                <label htmlFor="new-ticket-priority" className="block text-xs text-slate-400 mb-1">
                  Priority
                </label>
                <select
                  id="new-ticket-priority"
                  value={newPriority}
                  onChange={(e) => setNewPriority(e.target.value as TicketPriority)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                >
                  <option value="p0">P0 · Critical</option>
                  <option value="p1">P1 · High</option>
                  <option value="p2">P2 · Normal</option>
                  <option value="p3">P3 · Low</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-3">
                <label htmlFor="new-ticket-kind" className="block text-xs text-slate-400 mb-1">
                  Type
                </label>
                <select
                  id="new-ticket-kind"
                  value={newKind}
                  onChange={(e) => setNewKind(e.target.value as TicketKind)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                >
                  <option value="task">Task</option>
                  <option value="bug">Bug</option>
                  <option value="feature">Feature</option>
                  <option value="agent_run">Agent Run</option>
                </select>
              </div>
              <div className="sm:col-span-3">
                <label htmlFor="new-ticket-assignee" className="block text-xs text-slate-400 mb-1">
                  Assignee
                </label>
                <select
                  id="new-ticket-assignee"
                  value={newAssignee}
                  onChange={(e) => setNewAssignee(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                >
                  {assigneeOptions.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-3">
                <label htmlFor="new-ticket-labels" className="block text-xs text-slate-400 mb-1">
                  Labels (comma-separated)
                </label>
                <input
                  id="new-ticket-labels"
                  type="text"
                  value={newLabels}
                  onChange={(e) => setNewLabels(e.target.value)}
                  placeholder="firmware, thermal"
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="sm:col-span-3">
                <label htmlFor="new-ticket-branch" className="block text-xs text-slate-400 mb-1">
                  Branch or PR (optional)
                </label>
                <input
                  id="new-ticket-branch"
                  type="text"
                  value={newBranch}
                  onChange={(e) => setNewBranch(e.target.value)}
                  placeholder="PR #421 · fix/cutoff"
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            <div>
              <label htmlFor="new-ticket-desc" className="block text-xs text-slate-400 mb-1">
                Acceptance Criteria / Context
              </label>
              <textarea
                id="new-ticket-desc"
                rows={2}
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="Describe expected behavior, linked hardware spec, or agent instructions…"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>

            {composerError && (
              <p role="alert" className="text-xs text-red-400">
                {composerError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setComposerOpen(false)}
                className="px-3.5 py-2 text-xs text-cyan-300/80 hover:text-cyan-50 hover:bg-cyan-500/10"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingTicket}
                className="px-4 py-2 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 disabled:opacity-50"
              >
                {submittingTicket ? 'Creating...' : 'Create Ticket'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Main Content: Backlog List + Detail Split OR Kanban Board */}
      {viewMode === 'list' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left 7 Cols: High-density Backlog Table */}
          <section
            aria-label="Ticket Backlog List"
            className="lg:col-span-7 hud-panel overflow-hidden"
          >
            {filteredTickets.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-sm text-cyan-100 font-medium">
                  No tickets match the current project or filter.
                </p>
                <p className="text-xs text-cyan-300/70">
                  Create a new work item to start tracking issues, PRs, and agent runs in this project.
                </p>
                <button
                  type="button"
                  onClick={handleOpenComposer}
                  className="mt-2 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Create First Ticket
                </button>
              </div>
            ) : (
              <div className="divide-y divide-cyan-500/15">
                {filteredTickets.map((ticket) => {
                  const isSelected = activeTicket?.id === ticket.id;
                  const proj = projectMap.get(ticket.projectId);
                  return (
                    <div
                      key={ticket.id}
                      className={`px-4 py-3.5 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        isSelected ? 'bg-cyan-500/12' : 'hover:bg-cyan-500/6'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedTicketId(ticket.id)}
                        className="text-left min-w-0 flex-1 space-y-1 focus:outline-none"
                      >
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono tabular-nums font-semibold text-cyan-300">
                            {ticket.key}
                          </span>
                          <span className="text-cyan-800" aria-hidden="true">·</span>
                          <span className={priorityTextColor(ticket.priority)}>
                            {ticket.priority.toUpperCase()}
                          </span>
                          <span className="text-cyan-800" aria-hidden="true">·</span>
                          <span className="text-cyan-300/70">
                            {TICKET_KIND_LABELS[ticket.kind]}
                          </span>
                          {proj && selectedProjectId === 'all' && (
                            <>
                              <span className="text-cyan-800" aria-hidden="true">·</span>
                              <span className="text-cyan-300/70">{proj.name}</span>
                            </>
                          )}
                          {ticket.linkedGateId && (
                            <>
                              <span className="text-cyan-800" aria-hidden="true">·</span>
                              <span className="text-amber-300">Gate linked</span>
                            </>
                          )}
                        </div>
                        <div className="text-sm font-medium text-cyan-50 leading-snug">
                          {ticket.title}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-cyan-300/65">
                          <span>{ticket.assignee}</span>
                          {ticket.labels.length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-cyan-400/60">
                                {ticket.labels.join(' / ')}
                              </span>
                            </>
                          )}
                          {ticket.branchOrPr && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-cyan-300/75">
                                {ticket.branchOrPr}
                              </span>
                            </>
                          )}
                          {ticket.comments.length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                                <MessageSquare className="w-3 h-3" />
                                {ticket.comments.length}
                              </span>
                            </>
                          )}
                        </div>
                      </button>

                      <div className="shrink-0">
                        <label htmlFor={`row-status-${ticket.id}`} className="sr-only">
                          Status for {ticket.key}
                        </label>
                        <select
                          id={`row-status-${ticket.id}`}
                          value={ticket.status}
                          onChange={(e) =>
                            void onUpdateTicket(ticket.id, {
                              status: e.target.value as TicketStatus,
                            })
                          }
                          className={`px-2.5 py-1.5 bg-[#04090D] border border-cyan-500/25 text-xs font-medium focus:outline-none focus:border-cyan-300 ${statusTextColor(ticket.status)}`}
                        >
                          {TICKET_STATUS_ORDER.map((st) => (
                            <option key={st} value={st} className="text-cyan-100 bg-[#050A0E]">
                              {TICKET_STATUS_LABELS[st]}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Right 5 Cols: Ticket Detail & Activity Thread */}
          <section
            aria-label="Selected Ticket Details"
            className="lg:col-span-5 hud-panel p-5 space-y-4"
          >
            {!activeTicket ? (
              <p className="text-xs text-cyan-300/70 py-8 text-center">
                Select a ticket from the backlog to inspect details, comments, and actions.
              </p>
            ) : (
              <>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-mono tabular-nums font-semibold text-cyan-300">
                        {activeTicket.key}
                      </span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className={statusTextColor(activeTicket.status)}>
                        {TICKET_STATUS_LABELS[activeTicket.status]}
                      </span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className={priorityTextColor(activeTicket.priority)}>
                        {TICKET_PRIORITY_LABELS[activeTicket.priority]}
                      </span>
                    </div>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500">
                      {new Date(activeTicket.updatedAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <h2 className="text-base font-semibold text-slate-100 leading-snug">
                    {activeTicket.title}
                  </h2>
                  {activeTicket.branchOrPr && (
                    <div className="flex items-center gap-1.5 text-xs font-mono text-slate-400">
                      <GitBranch className="w-3.5 h-3.5 text-slate-500" />
                      <span>{activeTicket.branchOrPr}</span>
                    </div>
                  )}
                </div>

                <p className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap">
                  {activeTicket.description || 'No description provided yet.'}
                </p>

                {/* Inline Field Controls */}
                <div className="grid grid-cols-3 gap-2.5 pt-3 border-t border-slate-800/80 text-xs">
                  <div>
                    <label htmlFor="detail-status-select" className="block text-[11px] text-slate-400 mb-1">
                      Status
                    </label>
                    <select
                      id="detail-status-select"
                      value={activeTicket.status}
                      onChange={(e) =>
                        void onUpdateTicket(activeTicket.id, {
                          status: e.target.value as TicketStatus,
                        })
                      }
                      className="w-full px-2 py-1.5 rounded-md bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                    >
                      {TICKET_STATUS_ORDER.map((st) => (
                        <option key={st} value={st}>
                          {TICKET_STATUS_LABELS[st]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="detail-priority-select" className="block text-[11px] text-slate-400 mb-1">
                      Priority
                    </label>
                    <select
                      id="detail-priority-select"
                      value={activeTicket.priority}
                      onChange={(e) =>
                        void onUpdateTicket(activeTicket.id, {
                          priority: e.target.value as TicketPriority,
                        })
                      }
                      className="w-full px-2 py-1.5 rounded-md bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                    >
                      <option value="p0">P0 · Critical</option>
                      <option value="p1">P1 · High</option>
                      <option value="p2">P2 · Normal</option>
                      <option value="p3">P3 · Low</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="detail-assignee-select" className="block text-[11px] text-slate-400 mb-1">
                      Assignee
                    </label>
                    <select
                      id="detail-assignee-select"
                      value={activeTicket.assignee}
                      onChange={(e) =>
                        void onUpdateTicket(activeTicket.id, {
                          assignee: e.target.value,
                        })
                      }
                      className="w-full px-2 py-1.5 rounded-md bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                    >
                      {Array.from(new Set([...assigneeOptions, activeTicket.assignee])).map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Action Bridge into Blackboard, Agent, and Permission Gates */}
                <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-cyan-500/15">
                  <button
                    type="button"
                    onClick={() => onOpenTicketOnBoard(activeTicket)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-cyan-500/30 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20 transition-colors whitespace-nowrap shrink-0"
                  >
                    <PenTool className="w-3.5 h-3.5 text-cyan-300" />
                    Open on Blackboard
                  </button>
                  <button
                    type="button"
                    onClick={() => onDispatchTicketToAgent(activeTicket)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Dispatch to {agentName}
                  </button>
                  {linkedGate && (
                    <button
                      type="button"
                      onClick={() => onInspectGate(linkedGate.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-amber-500/15 border border-amber-400/40 text-amber-200 hover:bg-amber-500/25 transition-colors whitespace-nowrap shrink-0"
                    >
                      <ShieldAlert className="w-3.5 h-3.5 text-amber-300" />
                      Inspect Gate ({linkedGate.status})
                    </button>
                  )}
                </div>

                {/* Activity & Comments Thread */}
                <div className="space-y-3 pt-3 border-t border-slate-800/80">
                  <div className="text-xs font-medium text-slate-300">
                    Activity &amp; Comments ({activeTicket.comments.length})
                  </div>

                  {activeTicket.comments.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      No comments yet. Post an engineering update or agent handoff note below.
                    </p>
                  ) : (
                    <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
                      {activeTicket.comments.map((cmt) => (
                        <div
                          key={cmt.id}
                          className="rounded-lg bg-[#0B0F17] border border-slate-800 p-3 space-y-1 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span
                              className={
                                cmt.role === 'agent'
                                  ? 'font-medium text-blue-300'
                                  : 'font-medium text-slate-200'
                              }
                            >
                              {cmt.author}
                            </span>
                            <span className="font-mono tabular-nums text-slate-500">
                              {new Date(cmt.createdAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                          <p className="text-slate-300 leading-relaxed whitespace-pre-wrap">
                            {cmt.body}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}

                  <form onSubmit={handleCommentSubmit} className="space-y-2">
                    <label htmlFor="ticket-comment-input" className="sr-only">
                      Add comment to {activeTicket.key}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="ticket-comment-input"
                        type="text"
                        value={commentBody}
                        onChange={(e) => setCommentBody(e.target.value)}
                        placeholder={`Add update or note to ${activeTicket.key}…`}
                        className="flex-1 px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                      />
                      <button
                        type="submit"
                        disabled={submittingComment}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-slate-800 text-slate-100 hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <Send className="w-3.5 h-3.5" />
                        Comment
                      </button>
                    </div>
                    {commentError && (
                      <p role="alert" className="text-xs text-red-400">
                        {commentError}
                      </p>
                    )}
                  </form>
                </div>
              </>
            )}
          </section>
        </div>
      ) : (
        /* 5-Column Azure DevOps / GitHub Projects Kanban Board */
        <section
          aria-label="Kanban Board"
          className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-5 gap-4 items-start"
        >
          {TICKET_STATUS_ORDER.map((statusCol) => {
            const colTickets = filteredTickets.filter((t) => t.status === statusCol);
            return (
              <div
                key={statusCol}
                className="hud-panel p-3.5 space-y-3"
              >
                <div className="flex items-center justify-between text-xs pb-2 border-b border-cyan-500/20">
                  <span className={`hud-heading font-bold ${statusTextColor(statusCol)}`}>
                    {TICKET_STATUS_LABELS[statusCol]}
                  </span>
                  <span className="font-mono tabular-nums text-cyan-400/70">
                    {colTickets.length}
                  </span>
                </div>

                {colTickets.length === 0 ? (
                  <p className="text-[11px] font-mono text-cyan-400/50 py-4 text-center">No items</p>
                ) : (
                  <div className="space-y-2.5">
                    {colTickets.map((ticket) => (
                      <article
                        key={ticket.id}
                        className="hud-panel-sm p-3 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedTicketId(ticket.id);
                              setViewMode('list');
                            }}
                            className="font-mono tabular-nums font-semibold text-cyan-300 hover:underline"
                          >
                            {ticket.key}
                          </button>
                          <span className={priorityTextColor(ticket.priority)}>
                            {ticket.priority.toUpperCase()}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedTicketId(ticket.id);
                            setViewMode('list');
                          }}
                          className="block text-left text-xs font-medium text-cyan-50 hover:text-cyan-200 leading-snug"
                        >
                          {ticket.title}
                        </button>
                        <div className="text-[11px] text-cyan-300/70 truncate">
                          {ticket.assignee}
                        </div>
                        <div className="pt-1.5 border-t border-cyan-500/15 flex items-center justify-between gap-2">
                          <label htmlFor={`kanban-status-${ticket.id}`} className="sr-only">
                            Move {ticket.key}
                          </label>
                          <select
                            id={`kanban-status-${ticket.id}`}
                            value={ticket.status}
                            onChange={(e) =>
                              void onUpdateTicket(ticket.id, {
                                status: e.target.value as TicketStatus,
                              })
                            }
                            className="w-full px-2 py-1 bg-[#04090D] border border-cyan-500/25 text-[11px] text-cyan-100 focus:outline-none focus:border-cyan-300"
                          >
                            {TICKET_STATUS_ORDER.map((st) => (
                              <option key={st} value={st} className="bg-[#050A0E]">
                                {TICKET_STATUS_LABELS[st]}
                              </option>
                            ))}
                          </select>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {/* Unified Live Ticking Project & Agent Feed */}
      <section
        aria-label="Unified Project Activity Feed"
        className="hud-panel p-5 space-y-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="hud-heading text-sm font-bold text-cyan-100">
                Live Ticking Agent &amp; Project Feed (
                <span className="font-mono text-cyan-300 normal-case">/api/feed/stream</span>)
              </h2>
              <span
                className={`font-mono text-[10px] px-1.5 py-0.5 border ${
                  sseConnected && autoTickEnabled
                    ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                    : autoTickEnabled
                      ? 'border-cyan-400/35 bg-cyan-500/10 text-cyan-200'
                      : 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                }`}
              >
                {!autoTickEnabled
                  ? 'AUTO-TICK PAUSED'
                  : sseConnected
                    ? `LIVE SSE · ${Math.round(pollIntervalMs / 1000)}S POLL`
                    : `POLLING ${Math.round(pollIntervalMs / 1000)}S`}
              </span>
            </div>
            <p className="text-xs text-cyan-300/70 mt-0.5">
              Streams Cursor/cloud agent turns, bridge inbox messages, tickets, and signed permission gates live with zero manual refresh.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
            <div role="group" aria-label="Filter feed stream" className="flex items-center border border-cyan-500/25 bg-[#04090D]">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'agent_inbox', label: 'Agent Inbox' },
                  { id: 'tickets', label: 'Tickets' },
                  { id: 'gates', label: 'Gates' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFeedStreamFilter(tab.id)}
                  className={`px-2 py-1 transition-colors ${
                    feedStreamFilter === tab.id
                      ? 'bg-cyan-500/20 text-cyan-50'
                      : 'text-cyan-300/70 hover:text-cyan-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {onChangePollInterval && (
              <label className="inline-flex items-center gap-1 text-cyan-300/75">
                <span className="sr-only">Auto-tick poll cadence</span>
                <select
                  aria-label="Auto-tick poll cadence"
                  value={pollIntervalMs}
                  onChange={(e) => onChangePollInterval(Number(e.target.value))}
                  className="px-2 py-1 bg-[#04090D] border border-cyan-500/25 text-cyan-100 focus:outline-none focus:border-cyan-300"
                >
                  <option value={2000}>2s tick</option>
                  <option value={3000}>3s tick</option>
                  <option value={5000}>5s tick</option>
                  <option value={10000}>10s tick</option>
                </select>
              </label>
            )}

            {onToggleAutoTick && (
              <button
                type="button"
                onClick={onToggleAutoTick}
                className="px-2.5 py-1 border border-cyan-500/30 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20"
              >
                {autoTickEnabled ? 'Pause Feed' : 'Resume Feed'}
              </button>
            )}

            <span className="tabular-nums text-cyan-400/75">
              {scopedFeed.length} events · {feedTickCount} ticks
              {lastFeedTickAt
                ? ` · ${new Date(lastFeedTickAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}`
                : ''}
            </span>
          </div>
        </div>

        <div className="divide-y divide-cyan-500/15 border-t border-cyan-500/15">
          {scopedFeed.length === 0 ? (
            <p className="py-3 text-xs text-cyan-400/60">
              No feed events recorded in this stream yet.
            </p>
          ) : (
            scopedFeed.map((ev) => (
              <div
                key={ev.id}
                className="py-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span
                    className={`font-mono text-[10px] px-1.5 py-0.5 border shrink-0 ${
                      ev.source === 'demo'
                        ? 'border-cyan-500/20 bg-[#04090D] text-cyan-400/60'
                        : 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                    }`}
                  >
                    {ev.source === 'demo' ? 'DEMO' : 'LIVE'}
                  </span>
                  <span className="font-mono text-[11px] text-cyan-300">{ev.stream}</span>
                  <span className="text-cyan-800" aria-hidden="true">·</span>
                  {ev.ticketKey && (
                    <>
                      <span className="font-mono tabular-nums text-cyan-100">{ev.ticketKey}</span>
                      <span className="text-cyan-800" aria-hidden="true">·</span>
                    </>
                  )}
                  <span className="text-cyan-50/85">{ev.summary}</span>
                </div>
                <span className="font-mono tabular-nums text-[11px] text-cyan-400/70 shrink-0">
                  {ev.actor} ·{' '}
                  {new Date(ev.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
