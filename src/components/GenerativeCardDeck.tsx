import React, { useState } from 'react';
import { Box, Check, Code2, Cpu, GitCompare, MessageSquare, Network } from 'lucide-react';
import type {
  GenerativeAgentMessageCard,
  GenerativeCadCard,
  GenerativeCard,
  GenerativeDiffCard,
  GenerativeSummaryCard,
  GenerativeTelemetryCard,
} from '../types/blackboard';

interface GenerativeCardDeckProps {
  agentName: string;
  cards: GenerativeCard[];
  onInspectCadIn3D: (card: GenerativeCadCard) => void;
  onSaveDiffAsDoc: (card: GenerativeDiffCard) => void;
}

function formatShortTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const MemoryGraphSvg: React.FC<{ card: GenerativeSummaryCard }> = ({ card }) => {
  const nodes = card.memoryNodes.slice(0, 6);
  if (nodes.length === 0) return null;

  const width = 460;
  const height = 164;
  const cx = width / 2;
  const cy = height / 2;
  const rx = 168;
  const ry = 54;

  const positions = new Map<string, { x: number; y: number }>();
  nodes.forEach((n, i) => {
    const angle = (i / nodes.length) * Math.PI * 2 - Math.PI / 2;
    positions.set(n.id, {
      x: cx + Math.cos(angle) * rx,
      y: cy + Math.sin(angle) * ry,
    });
  });

  const colorByCategory: Record<string, string> = {
    component: '#60A5FA',
    decision: '#34D399',
    concept: '#A78BFA',
    action: '#F59E0B',
  };

  return (
    <div className="mt-4 pt-4 border-t border-slate-800/80">
      <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
        <span>Session Memory Graph</span>
        <span className="font-mono tabular-nums">
          {nodes.length} nodes · {card.memoryEdges.length} links
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-40 rounded-lg bg-[#0B0F17] border border-slate-800/70"
        role="img"
        aria-label="Session memory graph"
      >
        {card.memoryEdges.map((edge, idx) => {
          const from = positions.get(edge.from);
          const to = positions.get(edge.to);
          if (!from || !to) return null;
          const midX = (from.x + to.x) / 2;
          const midY = (from.y + to.y) / 2;
          return (
            <g key={`${edge.from}-${edge.to}-${idx}`}>
              <line
                x1={from.x}
                y1={from.y}
                x2={to.x}
                y2={to.y}
                stroke="#334155"
                strokeWidth={1.25}
              />
              <text
                x={midX}
                y={midY - 3}
                textAnchor="middle"
                fill="#64748B"
                fontSize="8.5"
                fontFamily="JetBrains Mono, monospace"
              >
                {edge.relation}
              </text>
            </g>
          );
        })}

        {nodes.map((node) => {
          const pos = positions.get(node.id)!;
          const accent = colorByCategory[node.category] || '#94A3B8';
          return (
            <g key={node.id} transform={`translate(${pos.x}, ${pos.y})`}>
              <rect
                x={-62}
                y={-13}
                width={124}
                height={26}
                rx={6}
                fill="#141B29"
                stroke={accent}
                strokeOpacity={0.75}
                strokeWidth={1}
              />
              <text
                x={0}
                y={3.5}
                textAnchor="middle"
                fill="#E2E8F0"
                fontSize="9.5"
                fontFamily="DM Sans, sans-serif"
              >
                {node.label.length > 20 ? `${node.label.slice(0, 19)}…` : node.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

const DiffCardView: React.FC<{
  card: GenerativeDiffCard;
  onSaveDiffAsDoc: (card: GenerativeDiffCard) => void;
}> = ({ card, onSaveDiffAsDoc }) => {
  const [saved, setSaved] = useState(false);

  return (
    <article className="bg-[#141B29] border border-slate-800/90 rounded-xl p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <GitCompare className="w-3.5 h-3.5 text-blue-400" />
            <span>Code Diff</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-slate-300">{card.filePath}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{formatShortTime(card.createdAt)}</span>
          </div>
          <h3 className="mt-1.5 text-base font-semibold text-slate-100">{card.title}</h3>
          <p className="mt-1 text-sm text-slate-400 leading-relaxed">{card.summary}</p>
        </div>

        <button
          type="button"
          onClick={() => {
            onSaveDiffAsDoc(card);
            setSaved(true);
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-slate-200 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
        >
          {saved ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Code2 className="w-3.5 h-3.5" />}
          {saved ? 'Saved to Docs' : 'Save Patch'}
        </button>
      </div>

      <div className="mt-4 rounded-lg bg-[#0B0F17] border border-slate-800/80 overflow-x-auto">
        <pre className="p-3 text-xs font-mono leading-relaxed">
          {card.hunks.map((hunk, i) => {
            const prefix = hunk.type === 'add' ? '+ ' : hunk.type === 'remove' ? '- ' : '  ';
            const cls =
              hunk.type === 'add'
                ? 'bg-emerald-500/10 text-emerald-300'
                : hunk.type === 'remove'
                  ? 'bg-red-500/10 text-red-300'
                  : 'text-slate-400';
            return (
              <div key={i} className={`px-2 py-0.5 ${cls}`}>
                {prefix}
                {hunk.line}
              </div>
            );
          })}
        </pre>
      </div>
    </article>
  );
};

const CadCardView: React.FC<{
  card: GenerativeCadCard;
  onInspectCadIn3D: (card: GenerativeCadCard) => void;
}> = ({ card, onInspectCadIn3D }) => {
  return (
    <article className="bg-[#141B29] border border-slate-800/90 rounded-xl p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Box className="w-3.5 h-3.5 text-blue-400" />
            <span>3D CAD Preview</span>
            <span aria-hidden="true">·</span>
            <span>{card.material}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{formatShortTime(card.createdAt)}</span>
          </div>
          <h3 className="mt-1.5 text-base font-semibold text-slate-100">{card.title}</h3>
          <p className="mt-1 text-sm text-slate-400 leading-relaxed">{card.summary}</p>
        </div>

        <button
          type="button"
          onClick={() => onInspectCadIn3D(card)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
        >
          <Box className="w-3.5 h-3.5" />
          Open in 3D Viewfinder
        </button>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-4 py-3 border-y border-slate-800/80 text-xs">
        <div>
          <div className="text-slate-400">Envelope (L × W × H)</div>
          <div className="mt-1 font-mono tabular-nums text-slate-100 font-medium">
            {card.dimensionsMm.x} × {card.dimensionsMm.y} × {card.dimensionsMm.z} mm
          </div>
        </div>
        <div>
          <div className="text-slate-400">Estimated Mass</div>
          <div className="mt-1 font-mono tabular-nums text-slate-100 font-medium">
            {card.massGrams} g
          </div>
        </div>
        <div>
          <div className="text-slate-400">Geometry Profile</div>
          <div className="mt-1 text-slate-100 font-medium capitalize">
            {card.shape.replace('_', ' ')}
          </div>
        </div>
      </div>

      {card.notes.length > 0 && (
        <ul className="mt-3 space-y-1.5 text-xs text-slate-300">
          {card.notes.map((note, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <span className="text-slate-500 select-none">—</span>
              <span>{note}</span>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
};

const TelemetryCardView: React.FC<{ card: GenerativeTelemetryCard }> = ({ card }) => {
  const maxVal = Math.max(100, ...card.series);
  const points = card.series
    .map((val, i) => {
      const x = (i / Math.max(1, card.series.length - 1)) * 420;
      const y = 66 - (val / maxVal) * 56;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <article className="bg-[#141B29] border border-slate-800/90 rounded-xl p-5">
      <div className="flex items-center gap-2 text-xs text-slate-400">
        <Cpu className="w-3.5 h-3.5 text-blue-400" />
        <span>Resource Analysis</span>
        <span aria-hidden="true">·</span>
        <span className="font-mono tabular-nums">{formatShortTime(card.createdAt)}</span>
      </div>
      <h3 className="mt-1.5 text-base font-semibold text-slate-100">{card.title}</h3>
      <p className="mt-1 text-sm text-slate-400">{card.summary}</p>

      <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
        {card.metrics.map((m, idx) => (
          <div key={idx} className="py-2 border-t border-slate-800">
            <div className="text-xs text-slate-400">{m.label}</div>
            <div className="mt-1 text-sm font-mono tabular-nums font-semibold text-slate-100">
              {m.value}
            </div>
            <div
              className={`mt-0.5 text-xs font-mono tabular-nums ${
                m.status === 'critical'
                  ? 'text-red-400'
                  : m.status === 'caution'
                    ? 'text-amber-400'
                    : 'text-emerald-400'
              }`}
            >
              {m.delta} · {m.status}
            </div>
          </div>
        ))}
      </div>

      {card.series.length > 1 && (
        <svg viewBox="0 0 420 72" className="mt-3 w-full h-18 bg-[#0B0F17] rounded-lg border border-slate-800/70">
          <polyline
            fill="none"
            stroke="#60A5FA"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            points={points}
          />
        </svg>
      )}
    </article>
  );
};

const AgentMessageCardView: React.FC<{ card: GenerativeAgentMessageCard }> = ({ card }) => {
  const roleLabel =
    card.role === 'user' ? 'Operator' : card.role === 'system' ? 'System' : card.agentName || 'Agent';
  const sourceLabel =
    card.source === 'bridge' ? 'Office Live bridge' : card.source === 'api' ? 'Agent API' : 'WebSocket';

  return (
    <article className="bg-[#141B29] border border-slate-800/90 rounded-xl p-5">
      <div className="flex items-center gap-2 text-xs text-slate-400">
        <MessageSquare className="w-3.5 h-3.5 text-blue-400" />
        <span>Agent Turn</span>
        <span aria-hidden="true">·</span>
        <span className="text-slate-300">{roleLabel}</span>
        <span aria-hidden="true">·</span>
        <span className="font-mono text-slate-500">{sourceLabel}</span>
        <span aria-hidden="true">·</span>
        <span className="font-mono tabular-nums">{formatShortTime(card.createdAt)}</span>
      </div>
      <h3 className="mt-1.5 text-base font-semibold text-slate-100">{card.title}</h3>
      <p className="mt-2 text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">{card.content}</p>
    </article>
  );
};

export const GenerativeCardDeck: React.FC<GenerativeCardDeckProps> = ({
  agentName,
  cards,
  onInspectCadIn3D,
  onSaveDiffAsDoc,
}) => {
  const [filter, setFilter] = useState<
    'all' | 'summary' | 'diff' | 'cad' | 'telemetry' | 'agent'
  >('all');

  const filtered = filter === 'all' ? cards : cards.filter((c) => c.type === filter);

  return (
    <section aria-label={`${agentName} Generative UI Cards`} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-100">{agentName} Interactive Feed</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Structured diffs, 3D CAD previews, live agent turns, and session memory graphs synthesized from the board.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#141B29] border border-slate-800 rounded-lg">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'agent', label: 'Agent' },
              { id: 'summary', label: 'Summaries' },
              { id: 'diff', label: 'Diffs' },
              { id: 'cad', label: '3D CAD' },
              { id: 'telemetry', label: 'Charts' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                filter === tab.id
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-[#141B29] border border-slate-800 rounded-xl p-8 text-center">
          <p className="text-sm text-slate-300">No cards in this view yet.</p>
          <p className="mt-1 text-xs text-slate-400">
            Circle a component on the Blackboard, connect the Office Live bridge for a ticking inbox, or ask {agentName} to generate a diff, CAD model, or summary.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((card) => {
            if (card.type === 'diff') {
              return <DiffCardView key={card.id} card={card} onSaveDiffAsDoc={onSaveDiffAsDoc} />;
            }
            if (card.type === 'cad') {
              return <CadCardView key={card.id} card={card} onInspectCadIn3D={onInspectCadIn3D} />;
            }
            if (card.type === 'telemetry') {
              return <TelemetryCardView key={card.id} card={card} />;
            }
            if (card.type === 'agent') {
              return <AgentMessageCardView key={card.id} card={card} />;
            }
            return (
              <article
                key={card.id}
                className="bg-[#141B29] border border-slate-800/90 rounded-xl p-5"
              >
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <Network className="w-3.5 h-3.5 text-blue-400" />
                  <span>Session Summary</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{formatShortTime(card.createdAt)}</span>
                </div>
                <h3 className="mt-1.5 text-base font-semibold text-slate-100">{card.title}</h3>
                <p className="mt-1.5 text-sm text-slate-300 leading-relaxed">{card.overview}</p>

                {card.keyDecisions.length > 0 && (
                  <div className="mt-4 pt-3 border-t border-slate-800/80">
                    <div className="text-xs font-medium text-slate-400 mb-2">Key Decisions</div>
                    <ul className="space-y-1.5 text-xs text-slate-200">
                      {card.keyDecisions.map((dec, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <span className="font-mono text-slate-500 tabular-nums">
                            {String(i + 1).padStart(2, '0')}.
                          </span>
                          <span>{dec}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {card.actionItems.length > 0 && (
                  <div className="mt-4 pt-3 border-t border-slate-800/80">
                    <div className="text-xs font-medium text-slate-400 mb-2">Action Items</div>
                    <div className="space-y-2">
                      {card.actionItems.map((item, i) => (
                        <div
                          key={i}
                          className="flex items-baseline justify-between gap-3 text-xs"
                        >
                          <span className="text-slate-200">{item.task}</span>
                          <span className="text-slate-400 whitespace-nowrap shrink-0">
                            {item.owner} ·{' '}
                            <span
                              className={
                                item.priority === 'high' ? 'text-amber-400' : 'text-slate-400'
                              }
                            >
                              {item.priority}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <MemoryGraphSvg card={card} />
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
