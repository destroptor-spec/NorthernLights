import React from 'react';
import qrcode from 'qrcode-generator';

/** A QR code as one drawing, black on white in both themes so every camera reads it. */
export const QrCode: React.FC<{ text: string; label: string; className?: string }> = ({ text, label, className }) => {
  const { size, path } = React.useMemo(() => {
    const code = qrcode(0, 'M');
    code.addData(text);
    code.make();
    const count = code.getModuleCount();
    let d = '';
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) if (code.isDark(row, col)) d += `M${col + 4} ${row + 4}h1v1h-1z`;
    }
    return { size: count + 8, path: d }; // four empty squares around it, as the standard asks
  }, [text]);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges" className={className}>
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
};
