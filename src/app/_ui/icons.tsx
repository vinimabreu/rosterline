import type { ReactNode } from "react";

/** Line icons on a 20 px grid, drawn for this app. They inherit the text colour. */
function Icon({ children, size = 18, label }: { children: ReactNode; size?: number; label?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={label ? undefined : true}
      role={label ? "img" : undefined}
      aria-label={label}
      className="icon-svg"
    >
      {children}
    </svg>
  );
}

export const CalendarIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <rect x="3" y="4.5" width="14" height="12.5" rx="2" />
    <path d="M3 8.5h14M7 2.5V6M13 2.5V6" />
  </Icon>
);
export const TeamIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <circle cx="8" cy="7" r="3" />
    <path d="M2.5 17c0-3 2.5-5 5.5-5s5.5 2 5.5 5" />
    <circle cx="14.5" cy="7.5" r="2.2" />
    <path d="M15.2 12.2c1.8.4 2.8 2 2.8 4.3" />
  </Icon>
);
export const ClockIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <circle cx="10" cy="10" r="7" />
    <path d="M10 6v4l2.5 2" />
  </Icon>
);
export const CardIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <rect x="2.5" y="5" width="15" height="10" rx="2" />
    <path d="M2.5 8.5h15M5.5 12.5h3" />
  </Icon>
);
export const DownloadIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="M10 3v9M6.5 8.5 10 12l3.5-3.5M4 15.5h12" />
  </Icon>
);
export const PlusIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="M10 4.5v11M4.5 10h11" />
  </Icon>
);
export const ChevronLeft = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="m12 5-5 5 5 5" />
  </Icon>
);
export const ChevronRight = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="m8 5 5 5-5 5" />
  </Icon>
);
export const CheckIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="m4.5 10.5 3.5 3.5 7.5-8" />
  </Icon>
);
export const CircleCheckIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <circle cx="10" cy="10" r="7" />
    <path d="m7 10.2 2 2 4-4.4" />
  </Icon>
);
export const CircleIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <circle cx="10" cy="10" r="7" />
  </Icon>
);
export const AlertIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="M10 3.2 17.5 16H2.5Z" />
    <path d="M10 8v3.6M10 13.8v.1" />
  </Icon>
);
export const MoonIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="M15.5 12.5A6 6 0 0 1 7.5 4.5a6 6 0 1 0 8 8Z" />
  </Icon>
);
export const GaugeIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="M3.5 14a6.5 6.5 0 1 1 13 0" />
    <path d="m10 14 3-4" />
  </Icon>
);
export const ShieldIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="M10 2.8 16 5v4.6c0 3.7-2.5 6.3-6 7.6-3.5-1.3-6-3.9-6-7.6V5Z" />
    <path d="m7.4 10 1.8 1.8 3.5-3.6" />
  </Icon>
);
export const SparkIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="M10 2.5c.6 3.6 1.9 4.9 5.5 5.5-3.6.6-4.9 1.9-5.5 5.5-.6-3.6-1.9-4.9-5.5-5.5 3.6-.6 4.9-1.9 5.5-5.5Z" />
    <path d="M15.5 13.5c.3 1.4.8 1.9 2 2-1.2.3-1.7.8-2 2-.3-1.2-.8-1.7-2-2 1.2-.1 1.7-.6 2-2Z" />
  </Icon>
);
export const SendIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="M3.5 10h12M11 5.5 15.5 10 11 14.5" />
  </Icon>
);
export const LogoutIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="M8 3.5H5a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 5 16.5h3" />
    <path d="M12.5 6.5 16 10l-3.5 3.5M16 10H8" />
  </Icon>
);
export const CloseIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="m5 5 10 10M15 5 5 15" />
  </Icon>
);
export const PinIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="M10 17s5-4.6 5-8.5a5 5 0 0 0-10 0C5 12.4 10 17 10 17Z" />
    <circle cx="10" cy="8.5" r="1.8" />
  </Icon>
);
export const LockIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <rect x="4" y="9" width="12" height="8" rx="2" />
    <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
  </Icon>
);
export const EyeIcon = (p: { size?: number }) => (
  <Icon {...p}>
    <path d="M2.5 10s2.7-5 7.5-5 7.5 5 7.5 5-2.7 5-7.5 5-7.5-5-7.5-5Z" />
    <circle cx="10" cy="10" r="2.2" />
  </Icon>
);

/** The product mark: a week of bars, one of them flagged. */
export function Mark({ size = 30 }: { size?: number }) {
  return (
    <span className="mark" style={{ width: size, height: size }} aria-hidden="true">
      <svg width={size * 0.6} height={size * 0.6} viewBox="0 0 20 20" fill="currentColor">
        <rect x="2" y="3" width="9" height="3.2" rx="1.6" />
        <rect x="6" y="8.4" width="12" height="3.2" rx="1.6" />
        <rect x="3.5" y="13.8" width="7" height="3.2" rx="1.6" opacity="0.55" />
      </svg>
    </span>
  );
}
