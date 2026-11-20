import { Bot, Lock } from 'lucide-react';
import type { PipelineStage } from '../engine/types';

interface TopPipelineBarProps {
  activeStage: PipelineStage;
  onSelectStage: (stage: PipelineStage) => void;
  canUnlockCad: boolean;
  unresolvedCount: number;
  metrologyPassed: boolean;
  isChatOpen: boolean;
  onToggleChat: () => void;
  onQuickExport: () => void;
}

const STAGES: { id: PipelineStage; label: string; requiresUnlock: boolean }[] = [
  { id: 'blueprint', label: '1. Blueprint', requiresUnlock: false },
  { id: 'cad', label: '2. 3D CAD', requiresUnlock: true },
  { id: 'metrology', label: '3. Metrology', requiresUnlock: true },
  { id: 'fluid', label: '4. CAE Prep', requiresUnlock: true },
  { id: 'export', label: '5. Export', requiresUnlock: true },
];

export function TopPipelineBar({
  activeStage,
  onSelectStage,
  canUnlockCad,
  unresolvedCount,
  metrologyPassed,
  isChatOpen,
  onToggleChat,
  onQuickExport,
}: TopPipelineBarProps) {
  return (
    <header className="h-14 shrink-0 bg-[#0D111A] border-b border-[#1E2636] px-6 flex items-center justify-between gap-6">
      {/* Zone 1: Single-element brand wordmark */}
      <button
        type="button"
        onClick={() => onSelectStage('blueprint')}
        className="text-base font-bold tracking-tight text-[#E8EDF5] hover:text-cyan-400 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 rounded"
      >
        HelixCAD Aero
      </button>

      {/* Zone 2: 5 single-line pipeline stage navigation links */}
      <nav
        aria-label="Engineering pipeline stages"
        className="flex items-center gap-6 overflow-x-auto"
      >
        {STAGES.map((stage) => {
          const isLocked = stage.requiresUnlock && !canUnlockCad;
          const isActive = activeStage === stage.id;
          return (
            <button
              key={stage.id}
              type="button"
              disabled={isLocked}
              aria-current={isActive ? 'step' : undefined}
              aria-label={
                isLocked
                  ? `${stage.label} (Locked until ambiguities are resolved)`
                  : stage.label
              }
              onClick={() => !isLocked && onSelectStage(stage.id)}
              className={`relative h-14 px-1 inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
                isActive
                  ? 'text-cyan-400'
                  : isLocked
                    ? 'text-[#4B566B] cursor-not-allowed'
                    : 'text-[#94A3B8] hover:text-[#E8EDF5]'
              }`}
            >
              <span>{stage.label}</span>
              {isLocked && <Lock className="w-3.5 h-3.5 text-amber-500/80" aria-hidden="true" />}
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-0 left-0 right-0 h-0.5 bg-cyan-400"
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: AI Engineer Chat + Primary Action */}
      <div className="shrink-0 flex items-center gap-2">
        <button
          type="button"
          data-testid="toggle-ai-chat"
          aria-expanded={isChatOpen}
          onClick={onToggleChat}
          className={`px-3 py-2 text-xs font-semibold rounded-md inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
            isChatOpen
              ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50'
              : 'bg-[#141C2B] text-[#CBD5E1] border-[#26334D] hover:bg-[#1B263B] hover:text-cyan-300'
          }`}
        >
          <Bot className="w-3.5 h-3.5 text-cyan-400 shrink-0" aria-hidden="true" />
          <span>AI Engineer</span>
        </button>

        {!canUnlockCad ? (
          <button
            type="button"
            onClick={() => onSelectStage('blueprint')}
            className="px-4 py-2 text-xs font-semibold rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/40 hover:bg-amber-500/25 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            Resolve Gate ({unresolvedCount})
          </button>
        ) : (
          <button
            type="button"
            onClick={onQuickExport}
            className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
              metrologyPassed
                ? 'bg-cyan-500 text-[#070B12] hover:bg-cyan-400'
                : 'bg-[#1A2233] text-[#E8EDF5] border border-[#2C3850] hover:bg-[#232E45]'
            }`}
          >
            Export Package
          </button>
        )}
      </div>
    </header>
  );
}
