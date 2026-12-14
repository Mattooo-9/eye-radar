import React from "react";
import { getTacticalIconMeta, type TacticalIconKey } from "../lib/tacticalSvgIcons";

interface TacticalIconProps {
  iconKey: TacticalIconKey;
  size?: number;
  className?: string;
  title?: string;
}

export const TacticalIcon: React.FC<TacticalIconProps> = React.memo(
  ({ iconKey, size = 18, className = "", title }) => {
    const spec = getTacticalIconMeta(iconKey);
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={`tactical-svg-icon ${className}`.trim()}
        aria-label={title || spec.labelUk}
        role="img"
      >
        {title ? <title>{title}</title> : null}
        {spec.paths.map((p, idx) => (
          <path
            key={idx}
            d={p.d}
            fill={p.fill || "none"}
            stroke={p.stroke}
            strokeWidth={p.strokeWidth}
            strokeOpacity={p.opacity}
            fillOpacity={p.opacity}
            strokeDasharray={p.strokeDasharray}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
        {spec.circles?.map((c, idx) => (
          <circle
            key={`c-${idx}`}
            cx={c.cx}
            cy={c.cy}
            r={c.r}
            fill={c.fill || "none"}
            stroke={c.stroke}
            strokeWidth={c.strokeWidth}
            fillOpacity={c.opacity}
          />
        ))}
      </svg>
    );
  }
);
