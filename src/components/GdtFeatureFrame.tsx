import type { GdtFrame, GdtSymbol } from '../engine/types';

const GDT_GLYPHS: Record<GdtSymbol, { glyph: string; name: string }> = {
  position: { glyph: '⌖', name: 'True Position' },
  cylindricity: { glyph: '⌭', name: 'Cylindricity' },
  concentricity: { glyph: '◎', name: 'Concentricity' },
  flatness: { glyph: '⏥', name: 'Flatness' },
  perpendicularity: { glyph: '⊥', name: 'Perpendicularity' },
  runout: { glyph: '↗', name: 'Circular Runout' },
  profile_surface: { glyph: '⌓', name: 'Profile of a Surface' },
};

interface GdtFeatureFrameProps {
  frame: GdtFrame;
}

export function GdtFeatureFrame({ frame }: GdtFeatureFrameProps) {
  const meta = GDT_GLYPHS[frame.symbol];
  return (
    <div
      className="inline-flex items-stretch border border-cyan-500/50 bg-[#0B111C] font-mono text-xs text-[#E8EDF5] tabular-nums"
      title={`GD&T ${meta.name}`}
    >
      <span className="px-2 py-1 border-r border-cyan-500/40 text-cyan-400 font-semibold flex items-center">
        {meta.glyph}
      </span>
      <span className="px-2 py-1 border-r border-cyan-500/40 flex items-center gap-1">
        {frame.diameterPrefix ? '⌀' : ''}
        {frame.toleranceZone.toFixed(3)}
        {frame.materialModifier && (
          <span className="inline-flex items-center justify-center w-4 h-4 rounded-full border border-[#8E9BB0] text-[10px] leading-none">
            {frame.materialModifier}
          </span>
        )}
      </span>
      {frame.datums.map((d, idx) => (
        <span
          key={`${d}-${idx}`}
          className={`px-2 py-1 font-semibold text-amber-300 flex items-center ${
            idx < frame.datums.length - 1 ? 'border-r border-cyan-500/40' : ''
          }`}
        >
          {d}
        </span>
      ))}
    </div>
  );
}
