import React, { useState } from 'react';
import { FileCode2, FileText, Plus, X } from 'lucide-react';
import type { SharedDocument } from '../types/blackboard';

interface SharedDocsPanelProps {
  agentName: string;
  documents: SharedDocument[];
  authorName: string;
  onUpsertDoc: (doc: SharedDocument) => void;
}

export const SharedDocsPanel: React.FC<SharedDocsPanelProps> = ({
  agentName,
  documents,
  authorName,
  onUpsertDoc,
}) => {
  const [kindFilter, setKindFilter] = useState<'all' | SharedDocument['kind']>('all');
  const [selectedId, setSelectedId] = useState<string | null>(documents[0]?.id ?? null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<SharedDocument['kind']>('note');
  const [content, setContent] = useState('');
  const [error, setError] = useState<string | null>(null);

  const visibleDocs =
    kindFilter === 'all' ? documents : documents.filter((d) => d.kind === kindFilter);
  const activeDoc =
    visibleDocs.find((d) => d.id === selectedId) ?? visibleDocs[0] ?? null;

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (title.trim().length < 2) {
      setError('Enter a document title (at least 2 characters).');
      return;
    }
    if (content.trim().length < 4) {
      setError('Enter document notes or spec content.');
      return;
    }
    setError(null);
    const newDoc: SharedDocument = {
      id: `doc-${Date.now()}`,
      title: title.trim(),
      kind,
      content: content.trim(),
      authorName,
      updatedAt: Date.now(),
      tags: [kind === 'code' ? 'Firmware' : 'Shared'],
    };
    onUpsertDoc(newDoc);
    setSelectedId(newDoc.id);
    setTitle('');
    setContent('');
    setComposerOpen(false);
  };

  return (
    <section
      aria-label="Shared Workspace Documents"
      className="hud-panel p-5 flex flex-col gap-4"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="hud-heading text-base font-bold text-cyan-50">Shared Documents</h2>
          <p className="text-xs text-cyan-300/70 mt-0.5">
            Synced live across peers and indexed by {agentName} automatically.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setComposerOpen((v) => !v);
            setError(null);
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-cyan-500/35 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20 transition-colors whitespace-nowrap shrink-0"
        >
          {composerOpen ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          {composerOpen ? 'Close' : 'Add Note'}
        </button>
      </div>

      {/* Filter Segmented Control */}
      <div className="flex items-center gap-1 p-1 bg-[#04090D] border border-cyan-500/25 w-fit">
        {(
          [
            { id: 'all', label: 'All' },
            { id: 'spec', label: 'Specs' },
            { id: 'note', label: 'Notes' },
            { id: 'code', label: 'Code' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setKindFilter(tab.id)}
            className={`px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              kindFilter === tab.id
                ? 'bg-cyan-500/20 text-cyan-50 border border-cyan-400/40'
                : 'text-cyan-300/70 hover:text-cyan-100 border border-transparent'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Add Document Form */}
      {composerOpen && (
        <form onSubmit={handleCreate} className="space-y-3 pt-2 border-t border-slate-800/80">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="doc-title-input" className="block text-xs text-slate-400 mb-1">
                Document Title
              </label>
              <input
                id="doc-title-input"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Power Rail Thermal Budget"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label htmlFor="doc-kind-select" className="block text-xs text-slate-400 mb-1">
                Type
              </label>
              <select
                id="doc-kind-select"
                value={kind}
                onChange={(e) => setKind(e.target.value as SharedDocument['kind'])}
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
              >
                <option value="note">Session Note</option>
                <option value="spec">Hardware Spec</option>
                <option value="code">Code Snippet</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="doc-content-input" className="block text-xs text-slate-400 mb-1">
              Content
            </label>
            <textarea
              id="doc-content-input"
              rows={3}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={`Write specs, meeting notes, or code blocks to share with collaborators and ${agentName}...`}
              className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>

          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              className="px-4 py-2 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 transition-colors"
            >
              Share to Board
            </button>
          </div>
        </form>
      )}

      {/* Document List */}
      <div className="divide-y divide-slate-800/80 border-t border-slate-800/80">
        {visibleDocs.map((doc) => {
          const isSelected = activeDoc?.id === doc.id;
          return (
            <button
              key={doc.id}
              type="button"
              onClick={() => setSelectedId(doc.id)}
              className={`w-full text-left py-3 px-2 rounded-md transition-colors ${
                isSelected ? 'bg-slate-800/60' : 'hover:bg-slate-800/30'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-slate-100 flex items-center gap-2 truncate">
                  {doc.kind === 'code' ? (
                    <FileCode2 className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                  <span className="truncate">{doc.title}</span>
                </span>
                <span className="text-xs text-slate-400 whitespace-nowrap shrink-0">
                  {doc.authorName}
                </span>
              </div>
              <div className="mt-1 text-xs text-slate-400 line-clamp-1">
                {doc.kind} · {doc.tags.join(' / ')}
              </div>
            </button>
          );
        })}
      </div>

      {/* Active Document Reader */}
      {activeDoc && (
        <div className="pt-3 border-t border-slate-800/80">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
            <span>{activeDoc.title}</span>
            <span className="font-mono tabular-nums">
              Updated {new Date(activeDoc.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          </div>
          {activeDoc.kind === 'code' ? (
            <pre className="p-3 rounded-lg bg-[#0B0F17] border border-slate-800/80 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
              {activeDoc.content}
            </pre>
          ) : (
            <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">
              {activeDoc.content}
            </p>
          )}
        </div>
      )}
    </section>
  );
};
