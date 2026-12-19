import { code128Bars, code128Modules, isCode128Text } from '@jantrik/shared';

/** Quiet zone each side, in modules (the standard asks for 10). */
const QUIET = 10;

/**
 * A Code 128 barcode as SVG (P2-4.4): one rect per bar, in module units, stretched to the box's
 * width; crisp at any print size. Nothing for text Code 128 cannot hold (an accession number
 * always can: the database's CHECK keeps it ASCII).
 */
export function Code128({ text, className }: { text: string; className?: string }) {
  if (!isCode128Text(text)) return null;
  const width = code128Modules(text) + QUIET * 2;
  return (
    <svg
      viewBox={`0 0 ${width} 40`}
      preserveAspectRatio="none"
      className={className}
      role="img"
      aria-label={text}
      shapeRendering="crispEdges"
    >
      <rect x={0} y={0} width={width} height={40} fill="#fff" />
      {code128Bars(text).map((b) => (
        <rect key={b.x} x={b.x + QUIET} y={0} width={b.width} height={40} fill="#000" />
      ))}
    </svg>
  );
}
