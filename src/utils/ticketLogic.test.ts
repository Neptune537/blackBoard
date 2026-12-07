import test from 'node:test';
import assert from 'node:assert/strict';
import type { Project, WorkItem } from '../types/blackboard';
import {
  appendTicketComment,
  computeProjectCounts,
  filterTickets,
  nextTicketKeyForProject,
  normalizeProjectKey,
  upsertTicket,
} from './ticketLogic';

const SAMPLE_PROJECTS: Project[] = [
  {
    id: 'proj-robo',
    key: 'ROBO',
    name: 'Actuator Control',
    description: 'Motor firmware',
    repoRef: 'carousel/actuator-firmware',
    defaultBranch: 'main',
    leadName: 'Maya Chen',
    createdAt: 1000,
  },
  {
    id: 'proj-offc',
    key: 'OFFC',
    name: 'Office Live Bridge',
    description: 'Rust bridge',
    repoRef: 'carousel/studio-agent-bridge',
    defaultBranch: 'main',
    leadName: 'Liam Patel',
    createdAt: 1000,
  },
];

const SAMPLE_TICKETS: WorkItem[] = [
  {
    id: 'tkt-1',
    number: 101,
    key: 'ROBO-101',
    projectId: 'proj-robo',
    title: 'Clamp PID output duty cycle',
    description: 'Protect servo headers',
    kind: 'bug',
    status: 'in_progress',
    priority: 'p0',
    assignee: 'Maya Chen',
    labels: ['firmware', 'thermal'],
    comments: [],
    createdAt: 1000,
    updatedAt: 2000,
  },
  {
    id: 'tkt-2',
    number: 102,
    key: 'ROBO-102',
    projectId: 'proj-robo',
    title: 'Done CAD clearance check',
    description: 'Flange verified',
    kind: 'task',
    status: 'done',
    priority: 'p1',
    assignee: 'Your Agent',
    labels: ['cad'],
    comments: [],
    createdAt: 1000,
    updatedAt: 3000,
  },
  {
    id: 'tkt-3',
    number: 101,
    key: 'OFFC-101',
    projectId: 'proj-offc',
    title: 'Bridge CORS origin allowlist',
    description: 'Allow hosted preview origin',
    kind: 'feature',
    status: 'blocked',
    priority: 'p1',
    assignee: 'Liam Patel',
    labels: ['bridge', 'oauth'],
    comments: [],
    createdAt: 1000,
    updatedAt: 2500,
  },
];

test('normalizeProjectKey and nextTicketKeyForProject produce clean sequential issue keys', () => {
  assert.equal(normalizeProjectKey('drone-v2!'), 'DRONEV');
  assert.equal(normalizeProjectKey('a'), 'PROJ');
  const next = nextTicketKeyForProject(SAMPLE_PROJECTS[0], SAMPLE_TICKETS);
  assert.equal(next.number, 103);
  assert.equal(next.key, 'ROBO-103');
});

test('filterTickets scopes by project, status, priority, and search query with done tickets last', () => {
  const roboAll = filterTickets(SAMPLE_TICKETS, {
    projectId: 'proj-robo',
    status: 'all',
    priority: 'all',
    query: '',
  });
  assert.deepEqual(
    roboAll.map((t) => t.key),
    ['ROBO-101', 'ROBO-102'],
  );

  const searchBridge = filterTickets(SAMPLE_TICKETS, {
    projectId: 'all',
    status: 'all',
    priority: 'all',
    query: 'cors',
  });
  assert.deepEqual(
    searchBridge.map((t) => t.key),
    ['OFFC-101'],
  );
});

test('upsertTicket, appendTicketComment, and computeProjectCounts stay deterministic', () => {
  const commented = appendTicketComment(SAMPLE_TICKETS, 'tkt-1', {
    id: 'c-1',
    author: 'Operator',
    role: 'human',
    body: 'Verified at 85C',
    createdAt: 4000,
  });
  const deduped = appendTicketComment(commented, 'tkt-1', {
    id: 'c-1',
    author: 'Operator',
    role: 'human',
    body: 'Verified at 85C',
    createdAt: 4000,
  });
  assert.equal(deduped[0].comments.length, 1);
  assert.equal(deduped[0].updatedAt, 4000);

  const updated = upsertTicket(deduped, { ...deduped[0], status: 'in_review' });
  assert.equal(updated[0].status, 'in_review');

  const counts = computeProjectCounts(SAMPLE_PROJECTS, updated);
  assert.deepEqual(counts['proj-robo'], { total: 2, open: 1, blocked: 0 });
  assert.deepEqual(counts['proj-offc'], { total: 1, open: 1, blocked: 1 });
});
