import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  OcctBrepAudit,
  OcctClientState,
  OcctTessellatedMesh,
} from '../engine/occtTypes';
import { apiFetchJson } from '../engine/safeFetch';
import { computeStructuralThermalFea } from '../engine/structuralDfm';
import type {
  AeroThermalReport,
  ExtractedBlueprintSpec,
  PipelineStage,
  ToleranceEnvelope,
} from '../engine/types';

export type EngineeringChatRole = 'CAD_CHIEF' | 'CAE_SPECIALIST' | 'GDT_FAST';

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  roleMode?: EngineeringChatRole;
  modelUsed?: string;
  suggestedCadEdit?: string;
  appliedEdit?: boolean;
}

interface EngineeringChatDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  spec: ExtractedBlueprintSpec;
  envelope: ToleranceEnvelope;
  activeStage: PipelineStage;
  occtState: OcctClientState;
  aeroReport: AeroThermalReport;
  onApplyConversationalEdit: (
    nextSpec: ExtractedBlueprintSpec,
    prebuiltOcct?: {
      audit: OcctBrepAudit;
      solidMesh: OcctTessellatedMesh;
      fluidMesh: OcctTessellatedMesh;
    } | null,
  ) => void;
}

const ROLE_META: Record<
  EngineeringChatRole,
  { label: string; model: string; tagline: string; quickPrompts: string[] }
> = {
  CAD_CHIEF: {
    label: 'CAD Chief',
    model: 'gemini-4-hydrogen',
    tagline: 'OpenCASCADE 8.0 B-Rep audit, feature tree & 1-click CAD edits',
    quickPrompts: [
      'Audit this part’s B-Rep topology, mass, and meshability',
      'Suggest a DFM fillet or bolt-pattern improvement for this part',
      'Explain how this part’s CadProgramIR feature tree is built',
    ],
  },
  CAE_SPECIALIST: {
    label: 'CAE / CFD',
    model: 'gemini-4-hydrogen',
    tagline: 'ANSYS / COMSOL / LS-DYNA solver setup, y+ & stress screening',
    quickPrompts: [
      'Recommend ANSYS Mechanical & Fluent mesh settings for this STEP',
      'Audit our 1D Von Mises stress, FoS, and thermal shift margins',
      'Check if our y+ first-cell height fits k-omega SST in OpenFOAM',
    ],
  },
  GDT_FAST: {
    label: 'GD&T Fast',
    model: 'gemini-3.1-flash-lite',
    tagline: 'Instant ASME Y14.5 / ISO 1101 tolerances, drill tables & LPBF rules',
    quickPrompts: [
      'Give ISO 2768-m & M5/M6 clearance drill specs for this flange',
      'Check LPBF 45° overhang and minimum wall thickness limits',
      'Explain Datum A/B/C runout & MMC bonus tolerance on this part',
    ],
  },
};

export function EngineeringChatDrawer({
  isOpen,
  onClose,
  spec,
  envelope,
  activeStage,
  occtState,
  aeroReport,
  onApplyConversationalEdit,
}: EngineeringChatDrawerProps) {
  const [roleMode, setRoleMode] = useState<EngineeringChatRole>('CAD_CHIEF');
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome-msg',
      role: 'model',
      roleMode: 'CAD_CHIEF',
      modelUsed: 'gemini-4-hydrogen',
      text: `HelixCAD Chief Engineer online. I have live telemetry on ${spec.partNumber} (${spec.material}). Ask me to audit the OpenCASCADE 8.0 B-Rep, plan an ANSYS/COMSOL solver setup, look up GD&T/DFM rules, or suggest a 3D geometry edit.`,
    },
  ]);
  const [inputText, setInputText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applyingEditId, setApplyingEditId] = useState<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const fea = useMemo(
    () => computeStructuralThermalFea(spec, envelope),
    [spec, envelope],
  );

  // Reset conversation thread whenever the active part changes so prior part telemetry never leaks
  const activePartIdRef = useRef<string>(spec.id);
  useEffect(() => {
    if (activePartIdRef.current !== spec.id) {
      activePartIdRef.current = spec.id;
      setError(null);
      setInputText('');
      setMessages([
        {
          id: 'welcome-msg',
          role: 'model',
          roleMode,
          modelUsed: ROLE_META[roleMode].model,
          text: `Switched active part to ${spec.partNumber} — ${spec.partName} (${spec.material}). Live OpenCASCADE 8.0 telemetry is synced; ask me to audit B-Rep topology, solver setup, or propose a 3D edit.`,
        },
      ]);
    }
  }, [spec.id, spec.partNumber, spec.partName, spec.material, roleMode]);

  useEffect(() => {
    if (isOpen) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, loading, isOpen]);

  const buildContextPayload = () => ({
    partNumber: spec.partNumber,
    partName: spec.partName,
    partFamily: spec.partFamily,
    material: spec.material,
    envelope,
    activeStage,
    occtAudit: occtState.audit
      ? {
          isValid: occtState.audit.isValid,
          faceCount: occtState.audit.faceCount,
          edgeCount: occtState.audit.edgeCount,
          volumeCm3: occtState.audit.volumeCm3,
          massGrams: occtState.audit.massGrams,
          fluidVolumeCm3: occtState.audit.fluidVolumeCm3,
          minEdgeLengthMm: occtState.audit.minEdgeLengthMm,
          sliverFaceCount: occtState.audit.sliverFaceCount,
          meshabilityGrade: occtState.audit.meshabilityGrade,
        }
      : null,
    operatingConditions: {
      fluidMedium: spec.operatingConditions.fluidMedium,
      inletTempK: spec.operatingConditions.inletTempK,
      designPressureBar: spec.operatingConditions.designPressureBar,
      massFlowKgS: spec.operatingConditions.massFlowKgS,
    },
    feaSummary: {
      vonMisesStressMpa: fea.vonMisesStressMpa,
      factorOfSafety: fea.factorOfSafety,
      shroudThermalShiftMm: fea.shroudThermalShiftMm,
    },
    aeroSummary: {
      pressureDropBar: aeroReport.nominal.pressureDropBar,
      swirlNumber: aeroReport.nominal.swirlNumber,
      firstCellHeightUm: aeroReport.nominal.firstCellHeightUm,
      reynoldsNumber: aeroReport.nominal.reynoldsNumber,
      meshCells: aeroReport.mesh.totalCells,
    },
    featureSummary: spec.features.map((f) => ({
      label: f.label,
      nominal: f.nominal,
      unit: f.unit,
      status: f.status,
    })),
    cadProgramSummary: spec.cadProgram?.summary,
  });

  async function sendChatMessage(promptOverride?: string) {
    const trimmed = (promptOverride ?? inputText).trim();
    if (!trimmed || loading) return;

    const userMsg: ChatMessage = {
      id: `usr-${Date.now()}`,
      role: 'user',
      text: trimmed,
      roleMode,
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    if (!promptOverride) setInputText('');
    setLoading(true);
    setError(null);

    try {
      const apiMessages = nextHistory
        .filter((m) => m.id !== 'welcome-msg')
        .map((m) => ({ role: m.role, text: m.text }));

      const data = await apiFetchJson<{
        reply: string;
        modelUsed?: string;
        suggestedCadEdit?: string;
      }>(
        '/api/engineering-chat',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: apiMessages,
            roleMode,
            context: buildContextPayload(),
          }),
        },
        { fallbackError: 'Engineering AI request failed.' },
      );

      const assistantMsg: ChatMessage = {
        id: `mod-${Date.now()}`,
        role: 'model',
        text: data.reply,
        roleMode,
        modelUsed: data.modelUsed,
        suggestedCadEdit: data.suggestedCadEdit,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to reach Gemini engineering service.',
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleApplySuggestedEdit(msgId: string, instruction: string) {
    if (applyingEditId) return;
    setApplyingEditId(msgId);
    setError(null);
    try {
      const data = await apiFetchJson<{
        spec: ExtractedBlueprintSpec;
        changeSummary?: string;
        occtAudit?: OcctBrepAudit;
        solidMesh?: OcctTessellatedMesh;
        fluidMesh?: OcctTessellatedMesh;
      }>(
        '/api/edit-cad',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ spec, instruction }),
        },
        { fallbackError: 'Failed to apply B-Rep edit.' },
      );
      const prebuilt =
        data.occtAudit && data.solidMesh && data.fluidMesh
          ? {
              audit: data.occtAudit,
              solidMesh: data.solidMesh,
              fluidMesh: data.fluidMesh,
            }
          : null;
      onApplyConversationalEdit(data.spec, prebuilt);
      setMessages((prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, appliedEdit: true } : m)),
      );
      setMessages((prev) => [
        ...prev,
        {
          id: `sys-${Date.now()}`,
          role: 'model',
          roleMode: 'CAD_CHIEF',
          modelUsed: 'OpenCASCADE 8.0',
          text: `Applied edit to 3D B-Rep: ${data.changeSummary} (Valid solid: ${data.occtAudit?.faceCount ?? '?'} faces, ${data.occtAudit?.volumeCm3 ?? '?'} cm³).`,
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CAD edit execution failed.');
    } finally {
      setApplyingEditId(null);
    }
  }

  function handleClearThread() {
    setError(null);
    setMessages([
      {
        id: 'welcome-msg',
        role: 'model',
        roleMode,
        modelUsed: ROLE_META[roleMode].model,
        text: `Thread reset. Ready to assist on ${spec.partNumber} (${spec.material}) in ${ROLE_META[roleMode].label} mode.`,
      },
    ]);
  }

  if (!isOpen) return null;

  const activeMeta = ROLE_META[roleMode];

  return (
    <aside
      role="dialog"
      aria-modal="false"
      aria-label="HelixCAD AI Engineering Assistant"
      data-testid="engineering-chat-drawer"
      className="fixed inset-y-0 right-0 z-40 w-full sm:w-[410px] bg-[#0E1420] border-l border-[#22304A] flex flex-col shadow-2xl"
    >
      {/* Header */}
      <div className="h-14 shrink-0 px-4 border-b border-[#1E2636] bg-[#0B101A] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded bg-cyan-500/15 border border-cyan-500/40 flex items-center justify-center shrink-0">
            <Bot className="w-4 h-4 text-cyan-400" />
          </div>
          <div className="min-w-0">
            <h2 className="text-xs font-bold text-[#E8EDF5] truncate">
              HelixCAD AI Chief Engineer
            </h2>
            <div className="text-[10px] font-mono text-cyan-400 truncate">
              {spec.partNumber} · {activeMeta.model}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            aria-label="Clear conversation history"
            title="Clear thread"
            onClick={handleClearThread}
            className="p-1.5 rounded text-[#8E9BB0] hover:text-[#E8EDF5] hover:bg-[#192336] transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Close AI Engineer chat"
            onClick={onClose}
            className="p-1.5 rounded text-[#8E9BB0] hover:text-[#E8EDF5] hover:bg-[#192336] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Role Persona Switcher */}
      <div className="p-3 border-b border-[#1E2636] bg-[#101624] space-y-2 shrink-0">
        <div
          className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[#090D16] border border-[#1E2636]"
          role="tablist"
          aria-label="AI engineering persona"
        >
          {(Object.keys(ROLE_META) as EngineeringChatRole[]).map((key) => {
            const isSelected = roleMode === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-testid={`chat-role-${key.toLowerCase()}`}
                onClick={() => setRoleMode(key)}
                className={`py-1.5 px-1.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
                  isSelected
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                    : 'text-[#8E9BB0] hover:text-[#E8EDF5]'
                }`}
              >
                {ROLE_META[key].label}
              </button>
            );
          })}
        </div>
        <div className="flex items-center justify-between gap-2 text-[10.5px] text-[#8E9BB0]">
          <span className="truncate">{activeMeta.tagline}</span>
        </div>
        {occtState.audit && (
          <div className="px-2 py-1 rounded bg-[#090D16] border border-[#1E2636] flex items-center justify-between text-[10px] font-mono text-[#94A3B8] tabular-nums">
            <span>
              OCCT: {occtState.audit.faceCount}F · {occtState.audit.massGrams.toFixed(1)} g
            </span>
            <span className="text-emerald-400">
              FoS {fea.factorOfSafety.toFixed(2)}x · {occtState.audit.meshabilityGrade}
            </span>
          </div>
        )}
      </div>

      {/* Scrollable Multi-Turn Thread */}
      <div
        data-testid="engineering-chat-thread"
        className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#0A0E17]"
      >
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          return (
            <div
              key={msg.id}
              data-testid={isUser ? 'chat-msg-user' : 'chat-msg-model'}
              className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[92%] rounded-lg px-3 py-2.5 text-xs leading-relaxed border ${
                  isUser
                    ? 'bg-cyan-500/15 border-cyan-500/35 text-[#E8EDF5]'
                    : 'bg-[#121928] border-[#22304A] text-[#D8E1EE]'
                }`}
              >
                {!isUser && (
                  <div className="flex items-center justify-between gap-3 mb-1 pb-1 border-b border-[#1E283D] text-[10px] font-mono">
                    <span className="text-cyan-400 font-semibold">
                      {msg.roleMode ? ROLE_META[msg.roleMode].label : 'Engineer AI'}
                    </span>
                    {msg.modelUsed && (
                      <span className="text-[#64748B]">{msg.modelUsed}</span>
                    )}
                  </div>
                )}
                <div className="whitespace-pre-wrap break-words">{msg.text}</div>

                {msg.suggestedCadEdit && (
                  <div className="mt-2.5 pt-2 border-t border-[#1E283D] space-y-1.5">
                    <div className="text-[10px] font-mono text-amber-300">
                      Recommended B-Rep Edit:
                    </div>
                    <p className="text-[11px] font-mono text-[#E8EDF5] bg-[#0A0E17] border border-[#1E2636] rounded px-2 py-1">
                      {msg.suggestedCadEdit}
                    </p>
                    <button
                      type="button"
                      disabled={Boolean(msg.appliedEdit) || applyingEditId === msg.id}
                      onClick={() =>
                        void handleApplySuggestedEdit(msg.id, msg.suggestedCadEdit!)
                      }
                      className="w-full py-1.5 px-2.5 rounded bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
                    >
                      {applyingEditId === msg.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Wrench className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {msg.appliedEdit
                          ? 'Applied in OpenCASCADE 8.0'
                          : 'Apply Edit in OpenCASCADE 8.0'}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {loading && (
          <div className="flex items-start">
            <div className="rounded-lg px-3 py-2.5 bg-[#121928] border border-[#22304A] inline-flex items-center gap-2 text-xs text-cyan-300 font-mono">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Querying {activeMeta.model}...</span>
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-md p-2.5 bg-rose-500/10 border border-rose-500/35 text-xs text-rose-300 space-y-2">
            <div className="font-mono text-[11px] break-words">{error}</div>
            <button
              type="button"
              onClick={() => {
                const lastUser = [...messages].reverse().find((m) => m.role === 'user');
                if (lastUser) void sendChatMessage(lastUser.text);
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-200 hover:text-white"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Retry</span>
            </button>
          </div>
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* Quick Prompts */}
      <div className="px-3 py-2 border-t border-[#1E2636] bg-[#0D1320] flex flex-wrap gap-1.5 shrink-0">
        {activeMeta.quickPrompts.map((qp) => (
          <button
            key={qp}
            type="button"
            disabled={loading}
            onClick={() => void sendChatMessage(qp)}
            className="text-left text-[10.5px] px-2 py-1 rounded bg-[#141D2F] hover:bg-[#1B2740] border border-[#24324D] text-[#CBD5E1] hover:text-cyan-300 transition-colors inline-flex items-center gap-1 disabled:opacity-50"
          >
            <Sparkles className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
            <span className="truncate max-w-[330px]">{qp}</span>
          </button>
        ))}
      </div>

      {/* Multi-turn Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendChatMessage();
        }}
        className="p-3 border-t border-[#1E2636] bg-[#0B101A] flex items-end gap-2 shrink-0"
      >
        <label htmlFor="engineering-chat-input" className="sr-only">
          Ask HelixCAD AI Chief Engineer
        </label>
        <textarea
          id="engineering-chat-input"
          data-testid="engineering-chat-input"
          rows={2}
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void sendChatMessage();
            }
          }}
          placeholder={`Ask ${activeMeta.label} about ${spec.partNumber}...`}
          className="flex-1 min-w-0 bg-[#090D16] border border-[#24324D] rounded-md px-3 py-2 text-xs text-[#E8EDF5] placeholder:text-[#64748B] focus:outline-none focus:border-cyan-500 resize-none"
        />
        <button
          type="submit"
          data-testid="btn-send-chat"
          disabled={loading || !inputText.trim()}
          aria-label="Send message"
          className="h-10 px-3 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] font-semibold inline-flex items-center justify-center transition-colors disabled:opacity-50 shrink-0"
        >
          {loading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Send className="w-4 h-4" />
          )}
        </button>
      </form>
    </aside>
  );
}
