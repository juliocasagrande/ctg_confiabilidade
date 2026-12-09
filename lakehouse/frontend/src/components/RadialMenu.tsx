import React, { useEffect, useMemo, useState } from 'react';
import { LucideIcon } from 'lucide-react';

export interface RadialMenuItem {
  id: string;
  label: string;
  shortLabel?: string;
  icon: LucideIcon;
  tone?: 'default' | 'primary' | 'danger' | 'success';
  onSelect: () => void;
}

export interface RadialMenuState {
  x: number;
  y: number;
  contextTitle: string;
  contextSubtitle?: string;
  items: RadialMenuItem[];
}

interface RadialMenuProps {
  menu: RadialMenuState | null;
  onClose: () => void;
}

const WHEEL_SIZE = 320;
const CENTER = WHEEL_SIZE / 2;
const OUTER_R = 150;
const INNER_R = 60;
const ICON_R = 105;
const DEADZONE_R = 30;

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function createSlicePath(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  startDeg: number,
  endDeg: number
) {
  const p1 = polarToCartesian(cx, cy, outerR, startDeg);
  const p2 = polarToCartesian(cx, cy, outerR, endDeg);
  const p3 = polarToCartesian(cx, cy, innerR, endDeg);
  const p4 = polarToCartesian(cx, cy, innerR, startDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;

  return [
    `M ${p1.x} ${p1.y}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${p2.x} ${p2.y}`,
    `L ${p3.x} ${p3.y}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${p4.x} ${p4.y}`,
    'Z',
  ].join(' ');
}

export const RadialMenu: React.FC<RadialMenuProps> = ({ menu, onClose }) => {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const clampedPos = useMemo(() => {
    if (!menu) return { x: 0, y: 0 };
    const pad = WHEEL_SIZE / 2 + 12;
    const x = Math.max(pad, Math.min(window.innerWidth - pad, menu.x));
    const y = Math.max(pad, Math.min(window.innerHeight - pad, menu.y));
    return { x, y };
  }, [menu]);

  useEffect(() => {
    if (!menu) {
      setActiveIndex(null);
      return;
    }

    const computeIndex = (clientX: number, clientY: number): number | null => {
      const dx = clientX - clampedPos.x;
      const dy = clientY - clampedPos.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= DEADZONE_R || menu.items.length === 0) return null;

      // Angle starting at -90 deg (12 o'clock), going clockwise [0, 360)
      let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
      if (deg < 0) deg += 360;

      const sliceAngle = 360 / menu.items.length;
      const shifted = (deg + sliceAngle / 2) % 360;
      return Math.floor(shifted / sliceAngle) % menu.items.length;
    };

    const handleMouseMove = (e: MouseEvent) => {
      setActiveIndex(computeIndex(e.clientX, e.clientY));
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (e.button === 2) {
        const idx = computeIndex(e.clientX, e.clientY);
        if (idx !== null && menu.items[idx]) {
          const action = menu.items[idx].onSelect;
          onClose();
          action();
        }
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menu, clampedPos.x, clampedPos.y, onClose]);

  if (!menu || menu.items.length === 0) return null;

  const count = menu.items.length;
  const sliceAngle = 360 / count;
  const activeItem = activeIndex !== null ? menu.items[activeIndex] : null;

  return (
    <div
      className="fixed inset-0 z-[100] select-none"
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => {
        if (e.button === 0) {
          onClose();
        }
      }}
    >
      <div
        className="fixed"
        style={{
          left: clampedPos.x - CENTER,
          top: clampedPos.y - CENTER,
          width: WHEEL_SIZE,
          height: WHEEL_SIZE,
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <svg
          width={WHEEL_SIZE}
          height={WHEEL_SIZE}
          viewBox={`0 0 ${WHEEL_SIZE} ${WHEEL_SIZE}`}
          className="drop-shadow-[0_18px_45px_rgba(2,6,23,0.65)]"
        >
          <circle
            cx={CENTER}
            cy={CENTER}
            r={OUTER_R}
            fill="rgba(15, 23, 42, 0.78)"
            stroke="rgba(255, 255, 255, 0.22)"
            strokeWidth="1.5"
          />

          {menu.items.map((item, idx) => {
            const startDeg = -90 - sliceAngle / 2 + idx * sliceAngle;
            const endDeg = startDeg + sliceAngle;
            const isActive = activeIndex === idx;

            let fill = 'rgba(30, 41, 59, 0.55)';
            if (isActive) {
              if (item.tone === 'danger') fill = 'rgba(239, 68, 68, 0.55)';
              else if (item.tone === 'success') fill = 'rgba(16, 185, 129, 0.45)';
              else fill = 'rgba(56, 189, 248, 0.42)';
            }

            return (
              <path
                key={item.id}
                d={createSlicePath(CENTER, CENTER, INNER_R, OUTER_R, startDeg, endDeg)}
                fill={fill}
                stroke="rgba(255, 255, 255, 0.22)"
                strokeWidth="1.5"
                className="cursor-pointer transition-colors duration-75"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                  item.onSelect();
                }}
              />
            );
          })}

          <circle
            cx={CENTER}
            cy={CENTER}
            r={INNER_R - 2}
            fill="rgba(2, 6, 23, 0.88)"
            stroke="rgba(255, 255, 255, 0.22)"
            strokeWidth="1.5"
            className="cursor-pointer"
            onClick={onClose}
          />
        </svg>

        {/* Ícones e rótulos das fatias */}
        {menu.items.map((item, idx) => {
          const midDeg = -90 + idx * sliceAngle;
          const pos = polarToCartesian(CENTER, CENTER, ICON_R, midDeg);
          const Icon = item.icon;
          const isActive = activeIndex === idx;

          return (
            <button
              key={item.id}
              type="button"
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={(e) => {
                e.stopPropagation();
                onClose();
                item.onSelect();
              }}
              style={{
                left: pos.x,
                top: pos.y,
                transform: 'translate(-50%, -50%)',
              }}
              className={`absolute flex flex-col items-center justify-center gap-0.5 pointer-events-auto transition-transform duration-75 ${
                isActive ? 'scale-110 text-white' : 'text-slate-200/90'
              }`}
            >
              <Icon
                className={`w-5 h-5 ${
                  isActive && item.tone === 'danger'
                    ? 'text-red-300'
                    : isActive
                    ? 'text-sky-300'
                    : 'text-slate-200'
                }`}
              />
              <span className="text-[10px] font-semibold tracking-tight leading-none whitespace-nowrap drop-shadow">
                {item.shortLabel || item.label}
              </span>
            </button>
          );
        })}

        {/* Hub central estilo roda de ações */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="w-[106px] text-center px-2">
            {activeItem ? (
              <>
                <p className="text-[11px] font-bold text-white leading-tight line-clamp-2">
                  {activeItem.label}
                </p>
                <p className="text-[9px] text-sky-300 mt-0.5 font-medium">
                  Solte ou clique
                </p>
              </>
            ) : (
              <>
                <p className="text-[11px] font-bold text-slate-100 leading-tight line-clamp-2">
                  {menu.contextTitle}
                </p>
                {menu.contextSubtitle && (
                  <p className="text-[9px] text-slate-400 mt-0.5 truncate">
                    {menu.contextSubtitle}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
